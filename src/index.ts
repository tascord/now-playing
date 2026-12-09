import getPlayerResponse, { getTrackLyrics, getAlbumArt, getImage } from "./player";
import term from "./term";
import { center, Direction, section, wrapText, sqs } from "./layout";
import fig, { Font } from "./figlet";
import { getLyricAt, type Lyrics } from "./lyrics";
import { AnimatedValue, easeInOutCubic } from "./animation";
import { AudioVisualizer } from "./visualizer";
import { foregroundAnsi, resetAnsi, type RGB } from "./colour";

type ThemeMode = "dark" | "light";

const parseTheme = (value: string | undefined): ThemeMode | null => {
    const normalized = value?.trim().toLowerCase();
    if (normalized === "dark" || normalized === "light") return normalized;
    return null;
};

const detectTerminalTheme = (): ThemeMode => {
    const explicitTheme = parseTheme(process.env.NOW_PLAYING_THEME);
    if (explicitTheme) return explicitTheme;

    const argTheme = parseTheme(process.argv.find(argument => argument === "--dark" || argument === "--light")
        ?.slice(2));
    if (argTheme) return argTheme;

    const vscodeTheme = process.env.VSCODE_THEME_KIND?.toLowerCase();
    if (vscodeTheme?.includes("light")) return "light";
    if (vscodeTheme?.includes("dark")) return "dark";

    const colorFgBg = process.env.COLORFGBG;
    if (colorFgBg) {
        const background = Number.parseInt(colorFgBg.split(";").at(-1) ?? "", 10);
        if (Number.isFinite(background)) {
            const ansiPalette = [0, 128, 0, 128, 0, 128, 128, 192, 128, 255, 0, 255, 0, 255, 255, 255];
            const index = Math.max(0, Math.min(15, background));
            if (index < 8) {
                const channels = [index & 1 ? ansiPalette[index] : 0, index & 2 ? ansiPalette[index] : 0, index & 4 ? ansiPalette[index] : 0];
                const luminance = channels[0] * 0.299 + channels[1] * 0.587 + channels[2] * 0.114;
                return luminance < 128 ? "dark" : "light";
            }
        }
    }

    return "dark";
};

const rgbFromHexPair = (value: string): number => {
    const parsed = Number.parseInt(value, 16);
    return parsed > 255 ? Math.round(parsed * 255 / 65535) : parsed;
};

const parseOscBackground = (input: string): ThemeMode | null => {
    const match = input.match(/(?:\x1b\]|\x9d)11;rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})(?:\x07|\x1b\\|\x9c)/i);
    if (!match) return null;

    const red = rgbFromHexPair(match[1]);
    const green = rgbFromHexPair(match[2]);
    const blue = rgbFromHexPair(match[3]);
    const luminance = red * 0.299 + green * 0.587 + blue * 0.114;
    return luminance < 128 ? "dark" : "light";
};

const niceOverflow = (s: string, mw: number = 22): string => {
    if(s.length < mw) return s;

    for(let i = 0; i <= mw; i++) {
        if(/[-(/{\[:;\\]/.test(s[i])) return s.slice(0, i);
    }

    return s.slice(0, mw - 3) + '...';
}

async function main() {
    let lastTrack = "";
    let lyrics: Lyrics | null = null;

    let artwork = section(term, {
        x: "6%",
        y: "20%",
        width: "31%",
        height: "60%",
    });

    let details = section(term, {
        x: "40%",
        y: "20%",
        width: "54%",
        height: "60%",
    });

    let artworkBox = center(Direction.Both, artwork);
    let detailBox = center(Direction.Vertical, details);

    const argTheme = parseTheme(process.argv.find(argument => argument === "--dark" || argument === "--light")
        ?.slice(2));
    const explicitTheme = parseTheme(process.env.NOW_PLAYING_THEME) ?? argTheme;
    let themeMode = detectTerminalTheme();

    let initialRed = themeMode === "dark" ? 205 : 45;
    let initialGreen = initialRed;
    let initialBlue = initialRed;
    const red = new AnimatedValue(initialRed);
    const green = new AnimatedValue(initialGreen);
    const blue = new AnimatedValue(initialBlue);

    let titleText = "";
    let metadataText = "";
    let currentLyric = "";
    let nextLyric = "";
    let songPosition = 0;
    let songDuration = 0;

    let currentMetadata = { artist: "", album: "", title: "" };
    let currentLyricText = "";
    let nextLyricText = "";
    let visualizer: AudioVisualizer | null = null;

    const lineCount = (text: string) => text ? text.replace(/\r/g, "").split("\n").length : 0;

    const mixTowardsNeutral = (colour: RGB, saturation: number): RGB => {
        if (saturation >= 1) return colour;

        const neutral = themeMode === "dark" ? 205 : 55;
        const tintAmount = Math.max(0, Math.min(1, 1 - saturation)) * 0.75;
        return [
            Math.round(neutral * tintAmount + colour[0] * (1 - tintAmount)),
            Math.round(neutral * tintAmount + colour[1] * (1 - tintAmount)),
            Math.round(neutral * tintAmount + colour[2] * (1 - tintAmount)),
        ];
    };

    const gradientTitle = (text: string, colour: RGB): string => {
        const progress = songDuration > 0
            ? Math.max(0, Math.min(1, songPosition / songDuration))
            : 0;
        const lines = text.replace(/\r/g, "").split("\n");

        return lines.map(line => {
            const characters = [...line];
            const fadeCharacters = Math.min(6, Math.max(1, characters.length * 0.12));
            const fadeWidth = characters.length > 0 ? fadeCharacters / characters.length : 0;

            return characters.map((character, column) => {
                const horizontalRatio = characters.length <= 1
                    ? 1
                    : column / Math.max(1, characters.length - 1);

                let saturation = 0;
                if (horizontalRatio <= progress - fadeWidth) {
                    saturation = 1;
                } else if (horizontalRatio < progress) {
                    const fadeProgress = Math.max(0, Math.min(1,
                        (progress - horizontalRatio) / fadeWidth
                    ));
                    saturation = easeInOutCubic(fadeProgress);
                }

                return `${foregroundAnsi(mixTowardsNeutral(colour, saturation))}${character}`;
            }).join("") + resetAnsi;
        }).join("\n");
    };

    const applyPalette = () => {
        const textColour: RGB = [
            Math.round(red.value),
            Math.round(green.value),
            Math.round(blue.value),
        ];

        detailBox.clear();

        const titleLines = lineCount(titleText);
        const metadataLines = lineCount(metadataText);
        const lyricLines = Math.max(lineCount(currentLyric), lineCount(nextLyric));
        const blockHeight = titleLines + metadataLines + lyricLines + 1;
        const blockStart = -Math.floor(blockHeight / 2);

        if (titleText) detailBox.draw(0, blockStart, gradientTitle(titleText, textColour));

        const metadataY = blockStart + Math.max(0, titleLines - 1);
        if (metadataText) detailBox.draw(0, metadataY, metadataText, textColour);

        const lyricY = metadataY + metadataLines;
        if (currentLyric) detailBox.draw(0, lyricY, currentLyric, textColour);
        if (nextLyric) detailBox.draw(0, lyricY + lineCount(currentLyric), nextLyric, themeMode === "dark" ? [138, 138, 138] : [85, 85, 85]);
    };

    setInterval(applyPalette, 1000 / 60);

    process.stdin.setEncoding("utf8");
    if (typeof process.stdin.setRawMode === "function") {
        process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.on("data", input => {
        const inputText = input.toString();
        const detectedTheme = parseOscBackground(inputText);

        if (detectedTheme && explicitTheme === null) {
            themeMode = detectedTheme;
            applyPalette();
            sqs.repaint();
            return;
        }

        if (inputText === "l" || inputText === "L") {
            themeMode = "light";
            applyPalette();
            sqs.repaint();
        } else if (inputText === "d" || inputText === "D") {
            themeMode = "dark";
            applyPalette();
            sqs.repaint();
        } else if (inputText === "q" || inputText === "Q" || inputText === "\u0003") {
            if (typeof process.stdin.setRawMode === "function") {
                process.stdin.setRawMode(false);
            }
            process.exit(0);
        }
    });

    if (process.stdin.isTTY && explicitTheme === null) {
        process.stdout.write("\x1b]11;?\x07");
    }

    const update = async () => {
        const player = getPlayerResponse();
        songPosition = player.position;
        songDuration = player.duration;
        const trackKey = `${player.metadata.artist}\u0000${player.metadata.title}\u0000${player.metadata.album}`;

        if (trackKey !== lastTrack) {
            lastTrack = trackKey;
            currentMetadata = {
                artist: player.metadata.artist,
                album: player.metadata.album,
                title: player.metadata.title,
            };
            lyrics = null;
            currentLyric = "";
            nextLyric = "";
            currentLyricText = "";
            nextLyricText = "";

            const artworkImage = getImage(artwork.width);
            if (artworkImage) {
                artwork.clear();
                artwork.draw(0, 0, artworkImage);
            }

            const renderedLines = fig(Font.PhmBeyondneoMono, niceOverflow(player.metadata.title))
                .replace(/\r/g, "")
                .split("\n");
            const firstTitleLine = renderedLines.findIndex(line => line.trim().length > 0);
            const lastTitleLine = renderedLines.findLastIndex(line => line.trim().length > 0);
            const renderedTitle = firstTitleLine >= 0
                ? renderedLines.slice(firstTitleLine, lastTitleLine + 1).join("\n")
                : player.metadata.title;
            titleText = wrapText(renderedTitle, details.width);
            metadataText = '\x1b[1m' + niceOverflow(`${player.metadata.artist} - ${player.metadata.album}`, 40) + '\x1b[22m';

            applyPalette();

            void getTrackLyrics(player.metadata)
                .then(result => { lyrics = result; })
                .catch(() => { lyrics = null; });

            void getAlbumArt(artwork.width)
                .then(albumArt => {
                    if (!albumArt) return;

                    artwork.clear();
                    artwork.draw(0, 0, albumArt.image);
                    visualizer?.setPalette(albumArt.palette);
                    red.animateTo(albumArt.colour[0], 900, easeInOutCubic);
                    green.animateTo(albumArt.colour[1], 900, easeInOutCubic);
                    blue.animateTo(albumArt.colour[2], 900, easeInOutCubic);
                });
        }

        if (lyrics) {
            if (lyrics.synced.length > 0) {
                const { current, next } = getLyricAt(lyrics, player.position);
                currentLyricText = current?.text ?? "";
                nextLyricText = next?.text ?? "";
                currentLyric = wrapText(currentLyricText, details.width);
                nextLyric = wrapText(nextLyricText, details.width);
            } else if (lyrics.plain.length > 0) {
                currentLyricText = lyrics.plain[0];
                nextLyricText = lyrics.plain[1] ?? "";
                currentLyric = wrapText(currentLyricText, details.width);
                nextLyric = wrapText(nextLyricText, details.width);
            }

            applyPalette();
        }

        // Poll every track update without awaiting network requests.
        setTimeout(update, 1000);
    };

    let resizeTimer: NodeJS.Timeout | null = null;

    const reflowLayout = () => {
        const terminalWidth = term.width;
        const terminalHeight = term.height;

        artwork.resize(
            Math.floor(terminalWidth * 0.06),
            Math.floor(terminalHeight * 0.20),
            Math.floor(terminalWidth * 0.31),
            Math.floor(terminalHeight * 0.60),
        );
        details.resize(
            Math.floor(terminalWidth * 0.40),
            Math.floor(terminalHeight * 0.20),
            Math.floor(terminalWidth * 0.54),
            Math.floor(terminalHeight * 0.60),
        );

        artworkBox = center(Direction.Both, artwork);
        detailBox = center(Direction.Vertical, details);

        if (currentMetadata.title) {
            const renderedLines = fig(Font.PhmBeyondneoMono, niceOverflow(currentMetadata.title))
                .replace(/\r/g, "")
                .split("\n");
            const firstTitleLine = renderedLines.findIndex(line => line.trim().length > 0);
            const lastTitleLine = renderedLines.findLastIndex(line => line.trim().length > 0);
            const renderedTitle = firstTitleLine >= 0
                ? renderedLines.slice(firstTitleLine, lastTitleLine + 1).join("\n")
                : currentMetadata.title;
            titleText = wrapText(renderedTitle, details.width);
            metadataText = '\x1b[1m' + niceOverflow(`${currentMetadata.artist} - ${currentMetadata.album}`, 40) + '\x1b[22m';
        }

        currentLyric = wrapText(currentLyricText, details.width);
        nextLyric = wrapText(nextLyricText, details.width);

        artwork.clear();
        const artworkImage = getImage(artwork.width);
        if (artworkImage) artwork.draw(0, 0, artworkImage);

        const visualizerContainer = section(term, {
            x: "0%",
            y: "50%",
            width: "100%",
            height: "50%",
        });
        visualizer?.resize(visualizerContainer);

        applyPalette();
        sqs.repaint();

        if (currentMetadata.title) {
            void getAlbumArt(artwork.width).then(albumArt => {
                if (!albumArt) return;
                artwork.clear();
                artwork.draw(0, 0, albumArt.image);
                visualizer?.setPalette(albumArt.palette);
                red.animateTo(albumArt.colour[0], 900, easeInOutCubic);
                green.animateTo(albumArt.colour[1], 900, easeInOutCubic);
                blue.animateTo(albumArt.colour[2], 900, easeInOutCubic);
            });
        }
    };

    process.stdout.on("resize", () => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(reflowLayout, 50);
    });

    const visualizerContainer = section(term, {
        x: "0%",
        y: "50%",
        width: "100%",
        height: "50%",
    });

    visualizer = new AudioVisualizer(visualizerContainer);
    visualizer.start();

    await update();
}

void main();