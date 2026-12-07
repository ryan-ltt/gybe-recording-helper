// Canonical songs, albums and setlist normalization. songs.json is the single
// source of truth, read by the site, by sync-predictions.ts and by pipeline/.
import data from '../songs.json' with { type: 'json' };

export type Album = { name: string; year: number; songs: readonly string[] };

export const SONGS: readonly string[] = data.canonical;
export const ALBUMS: readonly Album[] = data.albums;
// a sub-song also matches shows with its parent: searching "piss crowns" finds behemoth
export const PART_OF: Readonly<Partial<Record<string, string>>> = data.partOf;
const ALIASES: Readonly<Partial<Record<string, readonly string[]>>> = data.aliases;

const LOOKUP = new Map<string, string>();
for (const song of SONGS) {
    LOOKUP.set(song.toLowerCase(), song);
    for (const alias of ALIASES[song] ?? []) LOOKUP.set(alias, song);
}

/** Everything a song is also called, for the song filter (includes its parts). */
export function searchTerms(song: string): string[] {
    const parts = Object.entries(PART_OF).filter(([, parent]) => parent === song).map(([sub]) => sub);
    return [song.toLowerCase(), ...(ALIASES[song] ?? []), ...parts];
}

/** The canonical song a raw setlist entry names, or null for anything unrecognised. */
export function normalizeSong(raw: string): string | null {
    const s = raw.toLowerCase()
        .replace(/\s+thanks to\b.*/g, '')
        .replace(/\s+\[.*/g, '')
        .replace(/\s+note\s*:.*/g, '')
        .replace(/\s+(order not confirmed|only the confirmed|unconfirmed).*/g, '')
        .replace(/\s+".*/g, '')
        .replace(/\(soundcheck\)|\(tape\)/g, '')
        .replace(/\s*\(w\/[^)]+\)/g, '')
        .replace(/\s*\(aborted\)/g, '')
        .replace(/\s*\(\?\)/g, '')
        .replace(/motherfucking/g, 'motherfucker')
        .replace(/motherfucker=redeemer/, 'motherfucker = redeemer')
        .trim();
    return LOOKUP.get(s) ?? null;
}

/** Whole seconds as m:ss or h:mm:ss; '' for 0 or missing. */
export function formatDuration(sec: number | null | undefined): string {
    if (sec === null || sec === undefined || sec === 0) return '';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    const ss = String(sec % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
