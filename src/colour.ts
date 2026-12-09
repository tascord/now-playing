export type RGB = readonly [red: number, green: number, blue: number];

export type ColourLevel = "truecolour" | "256" | "16" | "none";

export function detectColourLevel(): ColourLevel {
    if (!process.stdout.isTTY) return "none";

    const term = process.env.TERM?.toLowerCase() ?? "";
    const colorterm = process.env.COLORTERM?.toLowerCase() ?? "";

    if (colorterm.includes("truecolor") || colorterm.includes("24bit")) return "truecolour";
    if (term.includes("truecolor") || term.includes("24bit") || term.includes("direct")) return "truecolour";
    if (term.includes("256") || term.includes("256color")) return "256";
    if (term === "dumb") return "none";
    return "16";
}

export function parseHexColour(colour: string): RGB {
    let hex = colour.trim().replace(/^#/, "");

    if (/^[0-9a-f]{3}$/i.test(hex)) {
        hex = [...hex].map(character => character + character).join("");
    }

    if (!/^[0-9a-f]{6}$/i.test(hex)) {
        throw new Error(`Invalid hex colour: ${colour}`);
    }

    return [
        Number.parseInt(hex.slice(0, 2), 16),
        Number.parseInt(hex.slice(2, 4), 16),
        Number.parseInt(hex.slice(4, 6), 16),
    ];
}

export function parseColour(colour: RGB | string): RGB {
    return typeof colour === "string" ? parseHexColour(colour) : colour;
}

function clamp(value: number): number {
    return Math.max(0, Math.min(255, Math.round(value)));
}

function distance(a: RGB, b: readonly [number, number, number]): number {
    const red = a[0] - b[0];
    const green = a[1] - b[1];
    const blue = a[2] - b[2];
    return red * red + green * green + blue * blue;
}

const ansi16: readonly (readonly [number, number, number])[] = [
    [0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0],
    [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
    [128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0],
    [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];

function nearest16(colour: RGB): number {
    let nearest = 0;
    let nearestDistance = Infinity;

    ansi16.forEach((candidate, index) => {
        const candidateDistance = distance(colour, candidate);
        if (candidateDistance < nearestDistance) {
            nearest = index;
            nearestDistance = candidateDistance;
        }
    });

    return nearest;
}

function cubeIndex(value: number): number {
    if (value < 48) return 0;
    if (value < 115) return 1;
    return Math.round((value - 35) / 40);
}

function nearest256(colour: RGB): number {
    const cubeIndices = colour.map(cubeIndex);
    const cubeIndexCode = 16 + 36 * cubeIndices[0] + 6 * cubeIndices[1] + cubeIndices[2];

    const gray = Math.round(colour[0] * 0.299 + colour[1] * 0.587 + colour[2] * 0.114);
    const grayIndex = Math.max(0, Math.min(23, Math.round((gray - 8) / 10)));
    const grayCode = 232 + grayIndex;
    const grayValue = 8 + grayIndex * 10;

    const cubeValue = (index: number) => index === 0 ? 0 : 55 + index * 40;
    const cubeColour: RGB = [cubeValue(cubeIndices[0]), cubeValue(cubeIndices[1]), cubeValue(cubeIndices[2])];

    return distance(colour, cubeColour) <= distance(colour, [grayValue, grayValue, grayValue])
        ? cubeIndexCode
        : grayCode;
}

export function backgroundAnsi(colour: RGB | string): string {
    const rgb: RGB = parseColour(colour).map(clamp) as unknown as RGB;

    switch (detectColourLevel()) {
        case "truecolour":
            return `\x1b[48;2;${rgb[0]};${rgb[1]};${rgb[2]}m`;
        case "256":
            return `\x1b[48;5;${nearest256(rgb)}m`;
        case "16": {
            const index = nearest16(rgb);
            return `\x1b[${index < 8 ? 40 + index : 100 + index - 8}m`;
        }
        default:
            return "";
    }
}

export function foregroundAnsi(colour: RGB | string): string {
    const rgb: RGB = parseColour(colour).map(clamp) as unknown as RGB;

    switch (detectColourLevel()) {
        case "truecolour":
            return `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`;
        case "256":
            return `\x1b[38;5;${nearest256(rgb)}m`;
        case "16": {
            const index = nearest16(rgb);
            return `\x1b[${index < 8 ? 30 + index : 90 + index - 8}m`;
        }
        default:
            return "";
    }
}

export const resetAnsi = "\x1b[0m";