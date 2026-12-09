import { ReactiveScreenSegment, type Container, type ScreenCell } from "./layout";
import type { RGB } from "./colour";
import { spawn, spawnSync, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

// ── Analysis ────────────────────────────────────────────────────────────────
const SAMPLE_RATE = 48000;
const FFT_SIZE = 2048;            // ~23 Hz bins: enough resolution for separate bass bars
const HOP_SIZE = 512;             // 75% overlap → ~94 analyses/sec, steadier targets
const MIN_FREQ = 35;
const MAX_FREQ = 19000;

// ── Shaping ─────────────────────────────────────────────────────────────────
const TILT_DB_PER_OCTAVE = 3;     // offsets music's natural treble roll-off (pivot 1 kHz)
const PEAK_EMPHASIS = 0.9;        // how strongly a band's lead over its neighbours is amplified
const NEIGHBOUR_RADIUS = 2;       // bars either side used as the "local average"
const DYNAMIC_RANGE_DB = 28;      // visible span below the ceiling; anything lower is 0
const CEILING_MIN_DB = -50;       // stops quiet passages being auto-gained to full height
const CEILING_PERCENTILE = 0.95;  // top ~5% of bands are allowed to hit the top
const RESPONSE_CURVE = 1.35;      // >1 pushes quiet bands down, keeps loud ones tall

// ── Motion ──────────────────────────────────────────────────────────────────
const BAND_ATTACK = 0.55;         // per-analysis smoothing in dB (removes FFT jitter)
const BAND_RELEASE = 0.2;
const RENDER_ATTACK = 0.3;        // per-frame bar easing at 60 fps
const RENDER_RELEASE = 0.085;

export class AudioVisualizer {
    private readonly segment: ReactiveScreenSegment;
    private timer: NodeJS.Timeout | null = null;
    private capture: ChildProcessByStdio<null, Readable, null> | null = null;
    private loopback: ChildProcessByStdio<null, Readable, null> | null = null;
    private captureRetry: NodeJS.Timeout | null = null;
    private fft: any = null;

    private readonly ring = new Float32Array(FFT_SIZE);
    private readonly window = new Float32Array(FFT_SIZE);
    private readonly windowScale: number;
    private readonly fftInput = new Float32Array(FFT_SIZE);
    private readonly fftOutput = new Float32Array(FFT_SIZE * 2);
    private writeIndex = 0;
    private filled = 0;
    private sinceAnalysis = 0;
    private pending: Buffer = Buffer.alloc(0);

    private bandDb: number[] = [];
    private ceilingDb = CEILING_MIN_DB;
    private levels: number[] = [];
    private targetLevels: number[] = [];
    private palette: RGB[] = [[24, 35, 58], [80, 45, 150]];

    constructor(container: Container) {
        this.segment = new ReactiveScreenSegment(container.x, container.y, container.width, container.height, 0);

        // Hann window: cuts spectral leakage so a tone shows as a peak, not a smear.
        let sum = 0;
        for (let i = 0; i < FFT_SIZE; i++) {
            this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));
            sum += this.window[i];
        }
        // Scales magnitudes so a full-scale sine reads ~0 dBFS.
        this.windowScale = 2 / sum;
    }

    start(): void {
        this.startCapture();
        this.timer = setInterval(() => this.render(), 1000 / 60);
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        if (this.captureRetry) clearTimeout(this.captureRetry);
        this.captureRetry = null;
        this.capture?.kill("SIGTERM");
        this.capture = null;
        this.loopback?.kill("SIGTERM");
        this.loopback = null;
    }

    private startCapture(): void {
        try {
            const FFT = require("fft.js") as any;
            this.fft = new FFT(FFT_SIZE);

            const inspected = spawnSync("wpctl", ["inspect", "@DEFAULT_AUDIO_SINK@"], { encoding: "utf8" }).stdout;
            const serial = inspected.match(/object\.serial\s*=\s*"([^"]+)"/)?.[1]
                ?? inspected.match(/\bid (\d+),/)?.[1];

            this.loopback = spawn("pw-loopback", [
                "-n", "now-playing-monitor",
                "-C", serial ?? "@DEFAULT_AUDIO_SINK@",
                "-o", "media.class=Audio/Source,media.name=Now Playing Monitor,node.description=Now Playing Monitor,node.name=now_playing_monitor,audio.position=[ FL FR ]",
            ], { stdio: ["ignore", "pipe", "ignore"] });

            this.loopback.on("error", () => { this.loopback = null; });
            this.loopback.on("exit", () => { this.loopback = null; });
            this.startMonitorCapture();
        } catch {
            this.capture = null;
            this.loopback = null;
        }
    }

    private startMonitorCapture(): void {
        this.capture = spawn("pw-record", [
            "--target", "now_playing_monitor",
            "--rate", String(SAMPLE_RATE),
            "--channels", "2",
            "--format", "s16",
            "--raw",
            "-",
        ], { stdio: ["ignore", "pipe", "ignore"] });

        this.pending = Buffer.alloc(0);
        this.capture.stdout.on("data", (buffer: Buffer) => this.consumePcm(buffer));
        this.capture.on("error", () => {
            this.capture = null;
            this.scheduleCaptureRetry();
        });
        this.capture.on("exit", () => {
            this.capture = null;
            this.scheduleCaptureRetry();
        });
    }

    private scheduleCaptureRetry(): void {
        if (this.captureRetry) return;
        this.captureRetry = setTimeout(() => {
            this.captureRetry = null;
            if (!this.capture) this.startMonitorCapture();
        }, 250);
    }

    private consumePcm(chunk: Buffer): void {
        // Carry partial frames across chunks so L/R never drift out of alignment.
        const buffer = this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk;
        const usable = buffer.length - (buffer.length % 4);

        for (let offset = 0; offset < usable; offset += 4) {
            const left = buffer.readInt16LE(offset);
            const right = buffer.readInt16LE(offset + 2);
            this.ring[this.writeIndex] = ((left + right) * 0.5) / 32768;
            this.writeIndex = (this.writeIndex + 1) % FFT_SIZE;
            if (this.filled < FFT_SIZE) this.filled++;

            if (this.filled === FFT_SIZE && ++this.sinceAnalysis >= HOP_SIZE) {
                this.sinceAnalysis = 0;
                this.analyse();
            }
        }

        this.pending = Buffer.from(buffer.subarray(usable));
    }

    private magnitude(bin: number): number {
        const real = this.fftOutput[bin * 2] ?? 0;
        const imaginary = this.fftOutput[bin * 2 + 1] ?? 0;
        return Math.sqrt(real * real + imaginary * imaginary) * this.windowScale;
    }

    private analyse(): void {
        const count = this.segment.width;
        if (!this.fft || count <= 0) return;

        // Oldest sample first (writeIndex points at it), windowed.
        for (let i = 0; i < FFT_SIZE; i++) {
            this.fftInput[i] = this.ring[(this.writeIndex + i) % FFT_SIZE] * this.window[i];
        }
        this.fft.realTransform(this.fftOutput, this.fftInput);

        const binHz = SAMPLE_RATE / FFT_SIZE;
        const lastBin = FFT_SIZE / 2 - 1;
        const ratio = MAX_FREQ / MIN_FREQ;

        // 1. Log-spaced bands, peak magnitude per band, tilt-compensated dB.
        const raw = new Array<number>(count);
        for (let bar = 0; bar < count; bar++) {
            const lo = MIN_FREQ * ratio ** (bar / count);
            const hi = MIN_FREQ * ratio ** ((bar + 1) / count);
            const centre = Math.sqrt(lo * hi);
            const loBin = lo / binHz;
            const hiBin = hi / binHz;
            let amplitude = 0;

            if (hiBin - loBin < 1) {
                // Band narrower than a bin: interpolate so neighbouring bars differ.
                const position = Math.min(lastBin, centre / binHz);
                const index = Math.floor(position);
                const t = position - index;
                amplitude = this.magnitude(index) * (1 - t) + this.magnitude(Math.min(lastBin, index + 1)) * t;
            } else {
                const start = Math.max(1, Math.floor(loBin));
                const end = Math.min(lastBin, Math.max(start, Math.ceil(hiBin) - 1));
                for (let bin = start; bin <= end; bin++) {
                    amplitude = Math.max(amplitude, this.magnitude(bin));
                }
            }

            raw[bar] = 20 * Math.log10(amplitude + 1e-9) + TILT_DB_PER_OCTAVE * Math.log2(centre / 1000);
        }

        // 2. Accentuate peaks: push each band away from its local average.
        const emphasised = raw.map((db, bar) => {
            const from = Math.max(0, bar - NEIGHBOUR_RADIUS);
            const to = Math.min(count - 1, bar + NEIGHBOUR_RADIUS);
            let sum = 0;
            for (let i = from; i <= to; i++) sum += raw[i];
            const localMean = sum / (to - from + 1);
            return db + PEAK_EMPHASIS * (db - localMean);
        });

        // 3. Per-band smoothing in dB: fast rise, slower fall.
        if (this.bandDb.length !== count) {
            this.bandDb = emphasised;
        } else {
            for (let bar = 0; bar < count; bar++) {
                const delta = emphasised[bar] - this.bandDb[bar];
                this.bandDb[bar] += delta * (delta > 0 ? BAND_ATTACK : BAND_RELEASE);
            }
        }

        // 4. Adaptive ceiling with an absolute minimum; floor sits a fixed range below it.
        const sorted = [...this.bandDb].sort((a, b) => a - b);
        const frameCeiling = Math.max(CEILING_MIN_DB, sorted[Math.floor(CEILING_PERCENTILE * (count - 1))]);
        this.ceilingDb += (frameCeiling - this.ceilingDb) * (frameCeiling > this.ceilingDb ? 0.25 : 0.015);
        const floorDb = this.ceilingDb - DYNAMIC_RANGE_DB;

        this.targetLevels = this.bandDb.map(db => {
            const normalised = Math.max(0, Math.min(1, (db - floorDb) / DYNAMIC_RANGE_DB));
            return Math.pow(normalised, RESPONSE_CURVE) * 100;
        });
    }

    setPalette(palette: readonly (readonly [number, number, number])[]): void {
        this.palette = palette.length > 0
            ? palette.map(colour => [colour[0], colour[1], colour[2]] as RGB)
            : [[24, 35, 58]];
    }

    private samplePalette(progress: number): RGB {
        if (this.palette.length === 1) return this.palette[0];

        const scaled = Math.max(0, Math.min(0.9999, progress)) * (this.palette.length - 1);
        const index = Math.floor(scaled);
        const blend = scaled - index;
        const from = this.palette[index];
        const to = this.palette[index + 1];

        return [
            Math.round(from[0] + (to[0] - from[0]) * blend),
            Math.round(from[1] + (to[1] - from[1]) * blend),
            Math.round(from[2] + (to[2] - from[2]) * blend),
        ];
    }

    private render(): void {
        if (this.targetLevels.length > 0) {
            if (this.levels.length !== this.targetLevels.length) {
                this.levels = [...this.targetLevels];
            } else {
                for (let index = 0; index < this.levels.length; index++) {
                    const target = this.targetLevels[index];
                    const smoothing = target > this.levels[index] ? RENDER_ATTACK : RENDER_RELEASE;
                    this.levels[index] += (target - this.levels[index]) * smoothing;
                }
            }
        }

        const cells: ScreenCell[][] = Array.from({ length: this.segment.height }, () =>
            Array.from({ length: this.segment.width }, () => ({ char: " " }))
        );

        if (this.levels.length === 0) {
            this.segment.replace(cells);
            return;
        }

        const bars = Math.min(this.segment.width, this.levels.length);
        const visualHeight = Math.max(4, Math.floor(this.segment.height * 0.50));
        const top = this.segment.height - visualHeight;
        const lowerBlocks = ["", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

        for (let bar = 0; bar < bars; bar++) {
            const level = this.levels[Math.floor(bar * this.levels.length / bars)] ?? 0;
            const exactHeight = Math.max(0, Math.min(1, level / 100)) * visualHeight;
            const fullHeight = Math.floor(exactHeight);
            const fractional = exactHeight - fullHeight;

            for (let row = 0; row < visualHeight; row++) {
                const rowFromBottom = visualHeight - row;
                let character = "";

                if (rowFromBottom <= fullHeight) {
                    character = "░";
                } else if (rowFromBottom === fullHeight + 1 && fractional > 0.01) {
                    character = lowerBlocks[Math.max(1, Math.min(8, Math.round(fractional * 8)))];
                }

                if (!character) continue;

                const hue = row / Math.max(1, visualHeight);
                const paletteProgress = (bar / Math.max(1, bars - 1)) * 0.75 + hue * 0.25;
                cells[top + row][bar] = {
                    char: character,
                    foreground: this.samplePalette(paletteProgress),
                };
            }
        }

        this.segment.replace(cells);
    }

    resize(container: Container): void {
        this.segment.resize(container.x, container.y, container.width, container.height);
        this.levels = [];
        this.targetLevels = [];
        this.bandDb = [];
        this.render();
    }
}