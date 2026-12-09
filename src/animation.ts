export type EasingFunction = (progress: number) => number;

export const easeInOutCubic: EasingFunction = progress =>
    progress < 0.5
        ? 4 * progress * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 3) / 2;

export default function animate(
    from: number,
    to: number,
    ms: number,
    easing: EasingFunction = easeInOutCubic,
): Promise<number> {
    if (ms <= 0 || from === to) return Promise.resolve(to);

    return new Promise(resolve => {
        const started = performance.now();
        const timer = setInterval(() => {
            const progress = Math.min(1, (performance.now() - started) / ms);
            if (progress >= 1) {
                clearInterval(timer);
                resolve(to);
            }
        }, 16);
    });
}

export class AnimatedValue {
    private _v: number;
    private timer: NodeJS.Timeout | null = null;

    get value(): number {
        return this._v;
    }

    constructor(from: number, to: number = from, ms: number = 0, easing: EasingFunction = easeInOutCubic) {
        this._v = from;
        if (to !== from) this.animateTo(to, ms, easing);
    }

    animateTo(to: number, ms: number, easing: EasingFunction = easeInOutCubic): void {
        if (this.timer) clearInterval(this.timer);

        const from = this._v;
        if (ms <= 0 || from === to) {
            this._v = to;
            return;
        }

        const started = performance.now();
        this.timer = setInterval(() => {
            const progress = Math.min(1, (performance.now() - started) / ms);
            this._v = from + (to - from) * easing(progress);

            if (progress >= 1) {
                this._v = to;
                if (this.timer) clearInterval(this.timer);
                this.timer = null;
            }
        }, 16);
    }

    set value(value: number) {
        this._v = value;
    }
}