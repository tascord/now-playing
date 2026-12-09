import { backgroundAnsi, foregroundAnsi, resetAnsi, parseColour, RGB } from "./colour";

type DrawInstruction = {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    zIndex: number;
    cells: ScreenCell[][];
};

export interface Container {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export enum Direction {
    Horizontal,
    Vertical,
    Both,
}

export enum Split {
    Even,
}

export type Percentage = number | `${number}%`;

export type PercentageRect = {
    x: Percentage;
    y: Percentage;
    width: Percentage;
    height: Percentage;
};

function resolvePercentage(value: Percentage, total: number): number {
    const percent = typeof value === "number"
        ? value
        : Number.parseFloat(value);

    if (!Number.isFinite(percent)) {
        throw new Error(`Invalid percentage: ${value}`);
    }

    return Math.floor(total * Math.max(0, Math.min(100, percent)) / 100);
}

export function section(container: Container, rect: PercentageRect): ReactiveScreenSegment {
    const x = container.x + resolvePercentage(rect.x, container.width);
    const y = container.y + resolvePercentage(rect.y, container.height);
    const width = resolvePercentage(rect.width, container.width);
    const height = resolvePercentage(rect.height, container.height);

    return new ReactiveScreenSegment(x, y, width, height);
}

export function split(
    direction: Direction,
    container: Container,
    splitMode: Split | Percentage = Split.Even,
): [ReactiveScreenSegment, ReactiveScreenSegment] {
    const percent = splitMode === Split.Even
        ? 50
        : resolvePercentage(splitMode, direction === Direction.Horizontal ? container.width : container.height);

    if (direction === Direction.Horizontal) {
        const leftWidth = Math.min(container.width, Math.max(0, percent));
        const rightWidth = container.width - leftWidth;

        return [
            new ReactiveScreenSegment(container.x, container.y, leftWidth, container.height),
            new ReactiveScreenSegment(container.x + leftWidth, container.y, rightWidth, container.height),
        ];
    }

    const topHeight = splitMode === Split.Even
        ? Math.floor(container.height / 2)
        : resolvePercentage(splitMode, container.height);
    const bottomHeight = container.height - topHeight;

    return [
        new ReactiveScreenSegment(container.x, container.y, container.width, topHeight),
        new ReactiveScreenSegment(container.x, container.y + topHeight, container.width, bottomHeight),
    ];
}

export class ScreenQueueSingleton {
    private _queue = new Map<string, DrawInstruction>();
    private _layers = new Map<string, DrawInstruction>();
    private _rendered: ScreenCell[][] = [];

    constructor() {
        process.stdout.write("\x1b[2J\x1b[H\x1b[?25l");

        const restoreCursor = () => process.stdout.write("\x1b[?25h\x1b[0m");
        process.once("exit", restoreCursor);
        process.once("SIGINT", () => {
            restoreCursor();
            process.exit(0);
        });
        process.once("SIGTERM", () => {
            restoreCursor();
            process.exit(0);
        });

        this.schedule();
    }

    public enqueue(instruction: DrawInstruction) {
        this._queue.set(instruction.id, instruction);
    }

    public clear() {
        this._queue.clear();
    }

    public remove(id: string) {
        this._layers.delete(id);
        this._queue.delete(id);
    }

    private schedule() {
        setTimeout(this.register, 16);
    }

    private sameCell(a: ScreenCell | undefined, b: ScreenCell | undefined): boolean {
        if (!a && !b) return true;
        if (!a || !b) return false;
        return a.transparent === b.transparent
            && a.char === b.char
            && a.foreground?.[0] === b.foreground?.[0]
            && a.foreground?.[1] === b.foreground?.[1]
            && a.foreground?.[2] === b.foreground?.[2]
            && a.background?.[0] === b.background?.[0]
            && a.background?.[1] === b.background?.[1]
            && a.background?.[2] === b.background?.[2]
            && a.bold === b.bold;
    }

    private cellKey(cell: ScreenCell | undefined): ScreenCell {
        return cell ? { ...cell } : { char: " " };
    }

    public register = () => {
        if (this._queue.size > 0) {
            for (const [id, instruction] of this._queue) {
                this._layers.set(id, instruction);
            }
            this._queue.clear();

            const width = process.stdout.columns ?? 80;
            const height = process.stdout.rows ?? 24;
            const canvas: ScreenCell[][] = Array.from({ length: height }, () =>
                Array.from({ length: width }, () => ({ char: " " }))
            );

            const ordered = [...this._layers.values()].sort((a, b) => a.zIndex - b.zIndex);
            for (const instruction of ordered) {
                for (let y = 0; y < instruction.h; y++) {
                    const targetY = instruction.y + y;
                    if (targetY < 0 || targetY >= height) continue;
                    for (let x = 0; x < instruction.w; x++) {
                        const targetX = instruction.x + x;
                        if (targetX < 0 || targetX >= width) continue;
                        const cell = instruction.cells[y]?.[x];
                        if (cell?.transparent) continue;
                        canvas[targetY][targetX] = this.cellKey(cell);
                    }
                }
            }

            process.stdout.write("\x1b[?25l");
            for (let y = 0; y < height; y++) {
                let x = 0;
                while (x < width) {
                    while (x < width && this.sameCell(this._rendered[y]?.[x], canvas[y][x])) x++;
                    if (x >= width) break;

                    const start = x;
                    let line = "";
                    let activeForeground: string | undefined;
                    let activeBackground: string | undefined;
                    let activeBold = false;

                    while (x < width && !this.sameCell(this._rendered[y]?.[x], canvas[y][x])) {
                        const cell = canvas[y][x];
                        const foreground = cell.foreground ? foregroundAnsi(cell.foreground) : undefined;
                        const background = cell.background ? backgroundAnsi(cell.background) : undefined;
                        const bold = cell.bold === true;

                        if (foreground !== activeForeground || background !== activeBackground || bold !== activeBold) {
                            line += resetAnsi;
                            if (foreground) line += foreground;
                            if (background) line += background;
                            if (bold) line += "\x1b[1m";
                            activeForeground = foreground;
                            activeBackground = background;
                            activeBold = bold;
                        }
                        line += cell.char;
                        x++;
                    }

                    line += resetAnsi;
                    process.stdout.cursorTo(start, y);
                    process.stdout.write(line);
                }
            }

            this._rendered = canvas;
        }

        this.schedule();
    };

    public repaint() {
        process.stdout.write("\x1b[2J\x1b[H\x1b[?25l");
        this._rendered = [];
        for (const [id, instruction] of this._layers) {
            this._queue.set(id, instruction);
        }
    }
}

export const sqs = new ScreenQueueSingleton();

export type ScreenCell = {
    char: string;
    foreground?: RGB;
    background?: RGB;
    bold?: boolean;
    transparent?: boolean;
};

export class ReactiveScreenSegment implements Container {
    x: number;
    y: number;
    w: number;
    h: number;
    readonly zIndex: number;
    public _cells: ScreenCell[][] = [];

    public get chars(): Array<Array<string>> {
        return this._cells.map(row => row.map(cell => cell.char));
    }

    public set chars(chars: Array<Array<string>>) {
        this._cells = Array.from({ length: this.h }, (_, y) => {
            const row = chars[y] ?? [];
            return Array.from({ length: this.w }, (_, x) => {
                const existing = this._cells[y]?.[x];
                const char = row[x] ?? " ";
                const hasStyle = Boolean(existing?.foreground || existing?.background || existing?.bold);
                return {
                    char,
                    foreground: existing?.foreground,
                    background: existing?.background,
                    transparent: char === " " && !hasStyle,
                };
            });
        });

        this.enqueueRender();
    }

    public get width(): number {
        return this.w;
    }

    public get height(): number {
        return this.h;
    }

    constructor(x: number, y: number, w: number, h: number, zIndex: number = 1) {
        this.x = x;
        this.y = y;
        this.w = w;
        this.h = h;
        this.zIndex = zIndex;
        this._cells = Array.from({ length: h }, () =>
            Array.from({ length: w }, () => ({ char: " ", transparent: true }))
        );
    }

    public padding(horizontal: number, vertical: number = horizontal): PaddedScreenSegment {
        return new PaddedScreenSegment(this, horizontal, vertical);
    }

    public pad(horizontal: number, vertical: number = horizontal): PaddedScreenSegment {
        return this.padding(horizontal, vertical);
    }

    public fill(colour: RGB | string): void {
        const background = parseColour(colour);

        for (const row of this._cells) {
            for (const cell of row) {
                cell.background = background;
                cell.transparent = false;
            }
        }

        this.enqueueRender();
    }

    public draw(x: number, y: number, content: string, foreground?: RGB | string): void {
        if (x < 0 || y < 0) return;

        let column = x;
        let row = y;
        let foregroundColour = foreground === undefined ? undefined : parseColour(foreground);
        let backgroundColour: RGB | undefined;
        let bold = false;

        const ansi256ToRgb = (index: number): RGB => {
            if (index < 16) {
                const ansi16: readonly RGB[] = [
                    [0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0],
                    [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
                    [128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0],
                    [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
                ];
                return ansi16[index];
            }

            if (index >= 232) {
                const value = 8 + (index - 232) * 10;
                return [value, value, value];
            }

            const offset = index - 16;
            const cube = [0, 95, 135, 175, 215, 255];
            return [cube[Math.floor(offset / 36)], cube[Math.floor((offset % 36) / 6)], cube[offset % 6]];
        };

        const applyAnsi = (parameters: string) => {
            const values = parameters === "" ? [0] : parameters.split(";").map(Number);

            for (let i = 0; i < values.length; i++) {
                const value = values[i];

                if (value === 0) {
                    foregroundColour = foreground === undefined ? undefined : parseColour(foreground);
                    backgroundColour = undefined;
                    bold = false;
                } else if (value === 39) {
                    foregroundColour = foreground === undefined ? undefined : parseColour(foreground);
                } else if (value === 49) {
                    backgroundColour = undefined;
                } else if (value >= 30 && value <= 37) {
                    foregroundColour = ansi256ToRgb(value - 30);
                } else if (value >= 90 && value <= 97) {
                    foregroundColour = ansi256ToRgb(value - 90 + 8);
                } else if (value >= 40 && value <= 47) {
                    backgroundColour = ansi256ToRgb(value - 40);
                } else if (value >= 100 && value <= 107) {
                    backgroundColour = ansi256ToRgb(value - 100 + 8);
                } else if ((value === 38 || value === 48) && values[i + 1] === 2) {
                    const red = values[i + 2] ?? 0;
                    const green = values[i + 3] ?? 0;
                    const blue = values[i + 4] ?? 0;
                    const rgb: RGB = [red, green, blue];
                    if (value === 38) foregroundColour = rgb;
                    else backgroundColour = rgb;
                    i += 4;
                } else if ((value === 38 || value === 48) && values[i + 1] === 5) {
                    const rgb = ansi256ToRgb(values[i + 2] ?? 0);
                    if (value === 38) foregroundColour = rgb;
                    else backgroundColour = rgb;
                    i += 2;
                } else if (value === 1) {
                    // Bold
                    if (foreground !== undefined) {
                        foregroundColour = typeof foreground === "string" ? parseColour(foreground) : foreground;
                    }
                    bold = true;
                } else if (value === 22) {
                    // Reset bold
                    if (foreground !== undefined) {
                        foregroundColour = typeof foreground === "string" ? parseColour(foreground) : foreground;
                    }
                    bold = false;
                }
            }
        };

        const ansiPattern = /\x1b\[([0-9;]*)m/g;
        let visibleContent = 0;

        for (let index = 0; index < content.length;) {
            if (content[index] === '\r') {
                index++;
                continue;
            }

            if (content[index] === '\n') {
                row++;
                column = x;
                index++;
                visibleContent = 0;
                continue;
            }

            if (content[index] === '\x1b' && content[index + 1] === '[') {
                ansiPattern.lastIndex = index;
                const match = ansiPattern.exec(content);
                if (match) {
                    applyAnsi(match[1]);
                    index = ansiPattern.lastIndex;
                    continue;
                }

                let controlEnd = index + 2;
                while (controlEnd < content.length) {
                    const code = content.charCodeAt(controlEnd);
                    if (code >= 0x40 && code <= 0x7e) {
                        controlEnd++;
                        break;
                    }
                    controlEnd++;
                }
                index = controlEnd;
                continue;
            }

            if (row < 0 || row >= this.h || column < 0 || column >= this.w) {
                index++;
                visibleContent++;
                if (column >= this.w) continue;
                continue;
            }

            const character = [...content.slice(index)][0];
            const codePointLength = character.length;
            this._cells[row][column].char = character;
            if (foregroundColour) this._cells[row][column].foreground = foregroundColour;
            if (backgroundColour) this._cells[row][column].background = backgroundColour;
            if (bold) this._cells[row][column].bold = true;
            this._cells[row][column].transparent = character === " "
                && !foregroundColour
                && !backgroundColour
                && !bold;

            column++;
            visibleContent++;
            index += codePointLength;
        }

        this.enqueueRender();
    }

    public drawText(x: number, y: number, text: string, foreground?: RGB | string): void {
        this.draw(x, y, text, foreground);
    }

    public copyFrom(source: ReactiveScreenSegment): void {
        this._cells = Array.from({ length: this.h }, (_, y) =>
            Array.from({ length: this.w }, (_, x) => {
                const sourceCell = source._cells[y]?.[x];
                return sourceCell ? { ...sourceCell } : { char: " ", transparent: true };
            })
        );
        this.enqueueRender();
    }

    public replace(cells: ScreenCell[][]): void {
        this._cells = Array.from({ length: this.h }, (_, y) =>
            Array.from({ length: this.w }, (_, x) => {
                const cell = cells[y]?.[x];
                return cell ? { ...cell } : { char: " ", transparent: true };
            })
        );
        this.enqueueRender();
    }

    protected enqueueRender(): void {
        sqs.enqueue({
            id: `${this.x}:${this.y}:${this.w}:${this.h}:${this.zIndex}`,
            x: this.x,
            y: this.y,
            w: this.w,
            h: this.h,
            zIndex: this.zIndex,
            cells: this._cells.map(row => row.map(cell => ({ ...cell }))),
        });
    }

    public clear(): void {
        this._cells = Array.from({ length: this.h }, () =>
            Array.from({ length: this.w }, () => ({ char: " ", transparent: true }))
        );
        this.enqueueRender();
    }

    public resize(x: number, y: number, width: number, height: number): void {
        const oldId = `${this.x}:${this.y}:${this.w}:${this.h}:${this.zIndex}`;
        sqs.remove(oldId);

        this.x = Math.max(0, Math.floor(x));
        this.y = Math.max(0, Math.floor(y));
        this.w = Math.max(0, Math.floor(width));
        this.h = Math.max(0, Math.floor(height));
        this._cells = Array.from({ length: this.h }, () =>
            Array.from({ length: this.w }, () => ({ char: " ", transparent: true }))
        );
        this.enqueueRender();
    }
}

export class CenteredScreenSegment extends ReactiveScreenSegment {
    constructor(container: Container, private readonly direction: Direction) {
        super(container.x, container.y, container.width, container.height);

        if (container instanceof ReactiveScreenSegment) {
            this.copyFrom(container);
        }
    }

    public drawText(x: number, y: number, text: string, foreground?: RGB | string): void {
        this.draw(x, y, text, foreground);
    }

    public draw(x: number, y: number, content: string, foreground?: RGB | string): void {
        this.drawCentered(x, y, content, foreground);
    }

    private drawCentered(x: number, y: number, content: string, foreground?: RGB | string): void {
        if (this.direction === Direction.Vertical) {
            const lines = content.replace(/\r/g, "").split("\n").length;
            super.draw(x, y + Math.floor((this.h - lines) / 2), content, foreground);
            return;
        }

        if (this.direction === Direction.Both) {
            const lines = content.replace(/\r/g, "").split("\n");
            const stripControlSequences = (line: string) => line
                .replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, "")
                .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
                .replace(/\x1b[@-_]/g, "");

            const visibleLines = lines
                .map(stripControlSequences)
                .filter(line => line.length > 0);
            const widest = visibleLines.reduce((width, line) =>
                Math.max(width, [...line].length), 0);

            super.draw(
                x + Math.floor((this.w - widest) / 2),
                y + Math.floor((this.h - visibleLines.length) / 2),
                content,
                foreground,
            );
            return;
        }

        const lines = content.replace(/\r/g, "").split("\n");
        const widest = lines.reduce((width, line) => {
            const plainLine = line
                .replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, "")
                .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
                .replace(/\x1b[@-_]/g, "");
            return Math.max(width, [...plainLine].length);
        }, 0);

        super.draw(x + Math.floor((this.w - widest) / 2), y, content, foreground);
    }
}

export function center(direction: Direction, container: Container): CenteredScreenSegment {
    return new CenteredScreenSegment(container, direction);
}

export class PaddedScreenSegment extends ReactiveScreenSegment {
    constructor(source: ReactiveScreenSegment, horizontal: number, vertical: number) {
        const xPadding = Math.max(0, Math.floor(horizontal));
        const yPadding = Math.max(0, Math.floor(vertical));
        const paddedWidth = Math.max(0, source.width - xPadding * 2);
        const paddedHeight = Math.max(0, source.height - yPadding * 2);

        super(source.x + xPadding, source.y + yPadding, paddedWidth, paddedHeight);

        this._cells = Array.from({ length: this.h }, (_, y) =>
            Array.from({ length: this.w }, (_, x) => {
                const sourceCell = source._cells[y + yPadding]?.[x + xPadding];
                return sourceCell ? { ...sourceCell } : { char: " ", transparent: true };
            })
        );
        this.enqueueRender();
    }
}

export function wrapText(text: string, width: number): string {
    if (width <= 0) return "";

    return text
        .replace(/\r/g, "")
        .split("\n")
        .flatMap(line => {
            if ([...line].length <= width) return [line];

            const wrapped: string[] = [];
            let remaining = line;
            while ([...remaining].length > width) {
                wrapped.push([...remaining].slice(0, width).join(""));
                remaining = [...remaining].slice(width).join("");
            }
            wrapped.push(remaining);
            return wrapped;
        })
        .join("\n");
}