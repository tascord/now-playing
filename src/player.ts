import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp, { type Metadata } from "sharp";
import { getLyrics, type Lyrics } from "./lyrics";
import { getPalette } from "colorlip/sharp";

export type PlayerResponse = {
    position: number;
    duration: number;
    metadata: {
        artUrl: string;
        album: string;
        artist: string;
        title: string;
    };
};

export function spawn(...commands: string[]): string {
    return spawnSync(commands[0], commands.slice(1)).stdout.toString();
}

export default function getPlayerResponse(): PlayerResponse {
    const position = Number.parseFloat(spawn("playerctl", "position")) || 0;
    const entries = spawn("playerctl", "metadata").split("\n").filter(Boolean);

    const metadata = Object.fromEntries(entries.map(line => {
        const trimmed = line.trim();
        if (!trimmed) return ["", ""] as const;

        const prefixedMatch = trimmed.match(/^\S+\s+(\S+:\S+)\s+(.*)$/);
        const directMatch = trimmed.match(/^([^\s]+:\S+)\s+(.*)$/);
        const match = prefixedMatch ?? directMatch;
        if (!match) return ["", ""] as const;

        const qualifiedKey = match[1];
        const key = qualifiedKey.includes(":")
            ? qualifiedKey.split(":").pop()!
            : qualifiedKey;

        return [key, match[2].trim()] as const;
    }).filter(([key]) => key.length > 0));

    const lengthMicroseconds = Number(metadata["length"] ?? metadata["mpris:length"] ?? 0);

    return {
        position,
        duration: lengthMicroseconds > 0 ? lengthMicroseconds / 1_000_000 : 0,
        metadata: {
            artUrl: metadata["artUrl"] ?? metadata["mpris:artUrl"] ?? "",
            album: metadata["album"] ?? metadata["xesam:album"] ?? "",
            artist: metadata["artist"] ?? metadata["xesam:artist"] ?? "",
            title: metadata["title"] ?? metadata["xesam:title"] ?? "",
        },
    };
}

export async function getTrackLyrics(track = getPlayerResponse().metadata): Promise<Lyrics | null> {
    const player = getPlayerResponse();
    return getLyrics(track.artist, track.title, track.album, player.duration);
}

export type AlbumArt = {
    image: string;
    colour: readonly [number, number, number];
    palette: readonly (readonly [number, number, number])[];
};

export async function getAlbumArt(width: number): Promise<AlbumArt | null> {
    const artUrl = getPlayerResponse().metadata.artUrl;
    if (!artUrl) return null;

    const hash = createHash("md5").update(artUrl).digest("hex");
    const dir = join(process.env.XDG_CACHE_HOME ?? join(tmpdir(), "now-playing"), hash);
    const sourceFile = join(dir, "source");

    try {
        await mkdir(dir, { recursive: true });

        let source: Buffer;
        try {
            source = await readFile(sourceFile);
        } catch {
            if (artUrl.startsWith("file:")) {
                source = await readFile(resolve(new URL(artUrl).pathname));
            } else {
                const response = await fetch(artUrl, { signal: AbortSignal.timeout(8_000) });
                if (!response.ok) throw new Error(`Album art HTTP ${response.status}`);
                source = Buffer.from(await response.arrayBuffer());
            }
            await writeFile(sourceFile, source);
        }

        const outputWidth = width;
        const resized = await sharp(source)
            .resize(outputWidth, undefined, { fit: "inside", withoutEnlargement: false })
            .jpeg()
            .toBuffer();

        const resizedFile = join(dir, `art-${outputWidth}.jpg`);
        await writeFile(resizedFile, resized);

        const pixel = await sharp(source)
            .resize(1, 1, { fit: "cover" })
            .removeAlpha()
            .raw()
            .toBuffer();

        const extracted = await getPalette(source, { numColors: 5 });
        const swatches = [extracted.dominant, extracted.accent, ...extracted.swatches]
            .filter((colour, index, colours) => colour && colours.findIndex(candidate => candidate?.hex === colour.hex) === index)
            .map(colour => [colour!.r, colour!.g, colour!.b] as const);

        const palette = swatches.length > 0
            ? swatches
            : [[pixel[0], pixel[1], pixel[2]] as const];
        const colour = palette.reduce((mostVibrant, candidate) => {
            const candidateMax = Math.max(...candidate);
            const candidateMin = Math.min(...candidate);
            const candidateSaturation = candidateMax === 0
                ? 0
                : (candidateMax - candidateMin) / candidateMax;

            const mostVibrantMax = Math.max(...mostVibrant);
            const mostVibrantMin = Math.min(...mostVibrant);
            const mostVibrantSaturation = mostVibrantMax === 0
                ? 0
                : (mostVibrantMax - mostVibrantMin) / mostVibrantMax;

            return candidateSaturation > mostVibrantSaturation
                || (candidateSaturation === mostVibrantSaturation && candidateMax > mostVibrantMax)
                ? candidate
                : mostVibrant;
        });

        const image = spawnSync(
            "catimg",
            ["-w", outputWidth.toString(), "-r", "1", resizedFile],
            { encoding: "utf8" },
        ).stdout;

        return { image, colour, palette };
    } catch {
        return null;
    }
}

export function getImage(width: number): string {
    const artUrl = getPlayerResponse().metadata.artUrl;
    if (!artUrl) return "";

    try {
        const path = artUrl.startsWith("file:") ? resolve(new URL(artUrl).pathname) : artUrl;
        const image = spawnSync("catimg", ["-w", width.toString(), "-r", "2", path], { encoding: "utf8" }).stdout;
        return image;
    } catch {
        return "";
    }
}