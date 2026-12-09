export type LyricLine = {
    time: number;
    text: string;
};

export type Lyrics = {
    id: number;
    trackName: string;
    artistName: string;
    albumName: string;
    duration: number;
    instrumental: boolean;
    synced: LyricLine[];
    plain: string[];
};

type LRCLibResponse = {
    id: number;
    trackName: string;
    artistName: string;
    albumName: string;
    duration: number;
    instrumental: boolean;
    syncedLyrics: string | null;
    plainLyrics: string | null;
};

function parseSyncedLyrics(synced: string | null): LyricLine[] {
    if (!synced) return [];

    return synced
        .split("\n")
        .map(line => {
            const match = line.match(/^\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/);
            if (!match) return null;

            const minutes = Number(match[1]);
            const seconds = Number(match[2]);
            const fraction = Number((match[3] ?? "0").padEnd(3, "0")) / 1000;

            return {
                time: minutes * 60 + seconds + fraction,
                text: match[4].trim(),
            };
        })
        .filter((line): line is LyricLine => line !== null);
}

async function readResponse(url: string): Promise<LRCLibResponse | null> {
    try {
        const response = await fetch(url, {
            headers: { "User-Agent": "now-playing/1.0" },
            signal: AbortSignal.timeout(5_000),
        });

        if (!response.ok) return null;
        return await response.json() as LRCLibResponse;
    } catch {
        return null;
    }
}

export async function getLyrics(
    artist: string,
    title: string,
    album = "",
    duration = 0,
): Promise<Lyrics | null> {
    const artistName = artist.trim();
    const trackName = title.trim();
    if (!artistName || !trackName) return null;

    const parameters = new URLSearchParams({
        artist_name: artistName,
        track_name: trackName,
        ...(album ? { album_name: album } : {}),
        ...(duration > 0 ? { duration: duration.toFixed(2) } : {}),
    });

    let result = await readResponse(`https://lrclib.net/api/get?${parameters}`);

    if (!result) {
        const searchParameters = new URLSearchParams({
            artist_name: artistName,
            track_name: trackName,
        });
        try {
            const searchResponse = await fetch(
                `https://lrclib.net/api/search?${searchParameters}`,
                {
                    headers: { "User-Agent": "now-playing/1.0" },
                    signal: AbortSignal.timeout(5_000),
                },
            );

            if (searchResponse.ok) {
                const matches = await searchResponse.json() as LRCLibResponse[];
                result = matches.find(match =>
                    match.syncedLyrics || match.plainLyrics
                ) ?? null;
            }
        } catch {}
    }

    if (!result) return null;

    return {
        id: result.id,
        trackName: result.trackName,
        artistName: result.artistName,
        albumName: result.albumName,
        duration: result.duration,
        instrumental: result.instrumental,
        synced: parseSyncedLyrics(result.syncedLyrics),
        plain: result.plainLyrics
            ? result.plainLyrics.split("\n").map(line => line.trim()).filter(Boolean)
            : [],
    };
}

export function getLyricAt(lyrics: Lyrics, position: number): {
    index: number;
    current: LyricLine | null;
    next: LyricLine | null;
} {
    if (lyrics.synced.length === 0) {
        return { index: -1, current: null, next: null };
    }

    let index = 0;
    for (let i = 0; i < lyrics.synced.length; i++) {
        if (lyrics.synced[i].time > position) break;
        index = i;
    }

    const current = lyrics.synced[index] ?? null;
    const next = lyrics.synced[index + 1] ?? null;

    return { index, current, next };
}
