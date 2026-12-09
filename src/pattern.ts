// Song finder queries: a row of tiles read like a regular expression over a setlist.
// Song tiles side by side were played back-to-back; ● is exactly one song, … any
// number of songs (or at most `max`), start / end pin the ends of the set, and AND
// joins parts that must each match somewhere in the show. A part that starts with
// NOT must match nowhere. A song tile can hold several songs: any of them.
import { compare } from './dom.ts';
import { PART_OF, SONGS, searchTerms } from './songs.ts';

export type Op = 'gap' | 'any' | 'start' | 'end' | 'and' | 'not';
export type SongTile = { kind: 'song'; songs: readonly string[] };
/** `max`: at most this many songs; no `max`, any number. */
export type AnyTile = { kind: 'any'; max?: number };
export type Tile = SongTile | AnyTile | { kind: Exclude<Op, 'any'> };
export type Query = readonly Tile[];
type Setlist = readonly (string | null)[];

export const isSong = (t: Tile | undefined): t is SongTile => t?.kind === 'song';
export const songsOf = (q: Query): string[] => [...new Set(q.flatMap(t => isSong(t) ? t.songs : []))];

/** A part that starts with NOT, and the part without it. */
export const negated = (clause: readonly Tile[]): boolean => clause[0]?.kind === 'not';
export const body = (clause: readonly Tile[]): readonly Tile[] => negated(clause) ? clause.slice(1) : clause;

/** The parts AND separates, without empty ones. */
export function clauses(q: Query): Tile[][] {
    const out: Tile[][] = [[]];
    for (const t of q) if (t.kind === 'and') out.push([]); else out.at(-1)?.push(t);
    return out.filter(c => c.length > 0);
}

/** Tidy after an edit: no empty song tiles. An unfinished query ("storm AND") is left alone: see `stray`. */
export const tidy = (q: Query): Tile[] => q.filter(t => !isSong(t) || t.songs.length > 0);

/** ANDs with nothing on one side: at either end, or next to another AND. */
export function stray(q: Query): number[] {
    return q.flatMap((t, i) => t.kind === 'and' && (i === 0 || i === q.length - 1 || q[i - 1]?.kind === 'and') ? [i] : []);
}

/** What's left to finish in a query, if anything. */
export function unfinished(q: Query): string | null {
    const s = stray(q);
    if (s.length === 0) return null;
    if (s.includes(q.length - 1)) return 'add a song after AND to finish your search.';
    if (s.includes(0)) return 'add a song before AND to finish your search.';
    return 'two ANDs in a row: add a song between them to finish your search.';
}

/** Take out the tiles at `drop`, and a NOT or AND left with nothing to go with where each was. */
export function removeAt(q: Query, drop: readonly number[]): Tile[] {
    const out = [...q];
    for (const i of [...new Set(drop)].sort((a, b) => b - a)) { out.splice(i, 1); mend(out, i); }
    return tidy(out);
}
/** After a tile came out of `out` at `at`: drop a NOT now ruling out nothing, then an AND now joining nothing. */
function mend(out: Tile[], at: number): void {
    const ends = (t: Tile | undefined): boolean => t === undefined || t.kind === 'and';
    if (out[at - 1]?.kind === 'not' && ends(out[at])) out.splice(--at, 1);
    const before = out[at - 1], after = out[at];
    if (after?.kind === 'and' && ends(before)) out.splice(at, 1);
    else if (before?.kind === 'and' && after === undefined) out.splice(at - 1, 1);
}

/** Why a part can't be searched for, if it can't: NOT goes first, start and end at its edges. */
export function problem(clause: readonly Tile[]): string | null {
    if (clause.some((t, i) => t.kind === 'not' && i > 0)) return '"NOT" only works at the start of a part: first in the search, or right after AND.';
    const b = body(clause);
    if (b.length === 0) return 'add a song after NOT to finish your search.';
    const content = b.flatMap((t, i) => t.kind === 'any' || t.kind === 'start' || t.kind === 'end' ? [] : [i]);
    const first = content[0] ?? Infinity, last = content.at(-1) ?? -Infinity;
    const bad = b.some((t, i) => (t.kind === 'start' && i > first) || (t.kind === 'end' && i < last));
    return bad ? '"start" only works before the songs it goes with, and "end" only after them.' : null;
}

// ─── Matching ─────────────────────────────────────────────────────────────
// a sub-song also matches shows with its parent: searching "piss crowns" finds behemoth
const lookup = (song: string): string[] => { const p = PART_OF[song]; return p === undefined ? [song] : [song, p]; };
const hits = (c: string | null | undefined, songs: readonly string[]): boolean =>
    c !== null && c !== undefined && songs.some(s => lookup(s).includes(c));

/** Side by side, two … are one: any number if either is, else their limits added. */
function merged(clause: readonly Tile[]): Tile[] {
    const p: Tile[] = [], open: AnyTile = { kind: 'any' };
    for (const t of [open, ...clause, open]) {
        const last = p.at(-1);
        if (t.kind !== 'any' || last?.kind !== 'any') { p.push(t); continue; }
        p[p.length - 1] = last.max === undefined || t.max === undefined ? { kind: 'any' } : { kind: 'any', max: last.max + t.max };
    }
    return p;
}

/** Where `clause` (a part's body, without NOT) first matches in `set`: the positions its song tiles matched, or null. */
export function matchClause(clause: readonly Tile[], set: Setlist): number[] | null {
    const p = merged(clause);
    const at: number[] = [];
    const song = (t: SongTile, ti: number, si: number): boolean => {
        if (!hits(set[si], t.songs)) return false;
        at.push(si);
        if (step(ti + 1, si + 1)) return true;
        at.pop();
        return false;
    };
    const any = (t: AnyTile, ti: number, si: number): boolean => {
        const top = Math.min(set.length, si + (t.max ?? set.length));
        for (let k = si; k <= top; k++) if (step(ti + 1, k)) return true;
        return false;
    };
    function step(ti: number, si: number): boolean {
        const t = p[ti];
        if (t === undefined) return si === set.length;
        switch (t.kind) {
            case 'any': return any(t, ti, si);
            case 'gap': return si < set.length && step(ti + 1, si + 1);
            case 'start': return si === 0 && step(ti + 1, si);
            case 'end': return si === set.length && step(ti + 1, si);
            case 'and': case 'not': return step(ti + 1, si);
            case 'song': return song(t, ti, si);
        }
    }
    return step(0, 0) ? at : null;
}

/** How well a show fits: `score` 1 is exact; `at` are setlist positions to highlight. */
export type Fit = { exact: boolean; score: number; at: Set<number>; label: string };
type Part = { score: number; at: number[]; how: 'exact' | 'reversed' | 'loose' | 'some'; found: number; songs: number };

/** The same part read backwards: "cliff ● ● glacier" becomes "glacier ● ● cliff". */
const reversed = (clause: readonly Tile[]): Tile[] =>
    [...clause].reverse().map(t => t.kind === 'start' ? { kind: 'end' } : t.kind === 'end' ? { kind: 'start' } : t);

/** One part's fit: exact; then backwards; then its songs in order with any spacing; then any of its songs anywhere. */
function partFit(clause: readonly Tile[], set: Setlist): Part {
    const songs = clause.filter(isSong);
    const exact = matchClause(clause, set);
    if (exact) return { score: 1, at: exact, how: 'exact', found: songs.length, songs: songs.length };
    if (songs.length === 0) return { score: 0, at: [], how: 'some', found: 0, songs: 0 };
    const back = songs.length > 1 ? matchClause(reversed(clause), set) : null;
    if (back) return { score: 0.8, at: back, how: 'reversed', found: songs.length, songs: songs.length };
    const loose = matchClause(songs.flatMap(t => [t, { kind: 'any' } as const]), set);
    if (loose) return { score: 0.6, at: loose, how: 'loose', found: songs.length, songs: songs.length };
    const present = songs.filter(t => set.some(c => hits(c, t.songs)));
    const at = set.flatMap((c, i) => present.some(t => hits(c, t.songs)) ? [i] : []);
    return { score: 0.5 * present.length / songs.length, at, how: 'some', found: present.length, songs: songs.length };
}

/** A query whose every part is one plain song: the classic "these songs, any order" search. */
export const isBag = (cs: readonly (readonly Tile[])[]): boolean => cs.length > 0 && cs.every(c => c.length === 1 && isSong(c[0]));

const MISS: Fit = { exact: false, score: 0, at: new Set(), label: '' };

/** NOT parts are strict, even for the closest shows: a show with what they rule out never fits. */
export function fit(cs: readonly (readonly Tile[])[], set: Setlist): Fit {
    if (cs.some(c => negated(c) && matchClause(body(c), set) !== null)) return MISS;
    const want = cs.filter(c => !negated(c));
    if (want.length === 0) return { exact: true, score: 1, at: new Set(), label: 'fits' };
    const parts = want.map(c => partFit(c, set));
    const full = parts.filter(p => p.how === 'exact').length, exact = full === parts.length;
    const score = parts.reduce((a, p) => a + p.score, 0) / parts.length;
    const at = new Set(parts.flatMap(p => p.at));
    return { exact, score, at, label: fitLabel(want, parts, full) };
}

function fitLabel(cs: readonly (readonly Tile[])[], parts: readonly Part[], full: number): string {
    if (isBag(cs)) return full === parts.length ? (full === 1 ? 'match' : `all ${full} songs`) : `${full} / ${parts.length} songs`;
    if (full === parts.length) return 'exact match';
    const [only] = parts;
    if (parts.length > 1 || !only) {
        const near = parts.filter(p => p.how === 'reversed' || p.how === 'loose').length;
        return `${full} / ${parts.length} parts fit${near > 0 ? `, ${near} nearly` : ''}`;
    }
    if (only.how === 'reversed') return 'same spacing, other way round';
    if (only.how === 'loose') return only.songs > 1 ? 'songs in order, different spacing' : 'played, different spot';
    return only.found === only.songs ? 'all songs, different order' : `${only.found} / ${only.songs} songs`;
}

// ─── Text ─────────────────────────────────────────────────────────────────
// cliff _ _ glacier & ! ^ _ _ storm | moya: _ is ●, ... is … (...2 at most two songs),
// ^ start, $ end, & AND, ! NOT, | or.
const OP_TEXT: Record<Op, string> = { gap: '_', any: '...', start: '^', end: '$', and: '&', not: '!' };
const OP_WORDS: Readonly<Partial<Record<string, Op | 'or'>>> = {
    '_': 'gap', '●': 'gap', '.': 'gap', '...': 'any', '…': 'any', '*': 'any', '^': 'start', start: 'start', '$': 'end', end: 'end',
    '&': 'and', and: 'and', '+': 'and', '!': 'not', not: 'not', '-': 'not', '|': 'or', '/': 'or', or: 'or',
};
const norm = (s: string): string => s.toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
const EXACT = new Map<string, string>();
for (const s of SONGS) EXACT.set(norm(s), s);
for (const s of SONGS) for (const t of searchTerms(s)) if (!EXACT.has(norm(t))) EXACT.set(norm(t), s);

const tileText = (t: Tile): string =>
    isSong(t) ? t.songs.join(' | ') : t.kind === 'any' && t.max !== undefined ? `...${t.max}` : OP_TEXT[t.kind];
export const serialize = (q: Query): string => q.map(tileText).join(' ');

/** A token's tiles: "__" is two gaps, "...2" (or "…≤2") at most two songs. */
function opsOf(tok: string): (Tile | 'or')[] | null {
    const one = OP_WORDS[tok];
    if (one !== undefined) return [one === 'or' ? 'or' : { kind: one }];
    if (/^[_●]+$/.test(tok)) return Array.from({ length: tok.length }, () => ({ kind: 'gap' }));
    const max = /^(?:\.\.\.|…|\*)(?:<=|≤)?(\d+)$/.exec(tok)?.[1];
    return max === undefined ? null : [{ kind: 'any', max: Number(max) }];
}

/** A song named by some typed words (whole name or alias, else part of one), preferring names that start with them. */
function fuzzy(text: string): string | undefined {
    if (text.length < 3) return undefined;
    const found = SONGS.flatMap(s => {
        const terms = searchTerms(s).map(norm);
        return terms.some(t => t.includes(text)) ? [{ s, starts: terms.some(t => t.startsWith(text)) }] : [];
    });
    found.sort((a, b) => compare(Number(b.starts) - Number(a.starts), a.s.length - b.s.length));
    return found[0]?.s;
}

/** The longest run of words from `i` that names a song. */
function songAt(tokens: readonly string[], i: number): { song: string; next: number } | null {
    const top = Math.min(tokens.length, i + 12);
    const ends = Array.from({ length: top - i }, (_, k) => top - k);
    for (const j of ends) { const s = EXACT.get(tokens.slice(i, j).join(' ')); if (s !== undefined) return { song: s, next: j }; }
    for (const j of ends) {
        const run = tokens.slice(i, j);
        if (run.some(t => opsOf(t) !== null)) continue;
        const s = fuzzy(run.join(' '));
        if (s !== undefined) return { song: s, next: j };
    }
    return null;
}

export type Parsed = { ok: true; query: Tile[] } | { ok: false; error: string };

/** A typed song: its own tile, or after "|" one more choice in the tile before. */
function addSong(out: Tile[], song: string, or: boolean): void {
    const last = out.at(-1);
    if (or && isSong(last)) out[out.length - 1] = { kind: 'song', songs: [...new Set([...last.songs, song])] };
    else out.push({ kind: 'song', songs: [song] });
}

const OR_ERROR = '"|" (or) needs a song on each side';

export function parse(text: string): Parsed {
    const tokens = norm(text).split(' ').filter(Boolean);
    const out: Tile[] = [];
    let or = false;
    for (let i = 0; i < tokens.length;) {
        const hit = songAt(tokens, i), last = out.at(-1);
        if (hit) { addSong(out, hit.song, or); or = false; i = hit.next; continue; }
        const tok = tokens[i] ?? '', ops = opsOf(tok);
        if (!ops) return { ok: false, error: `no song called "${tok}"` };
        if (or || (ops.includes('or') && !isSong(last))) return { ok: false, error: OR_ERROR };
        or = ops.includes('or');
        for (const op of ops) if (op !== 'or') out.push(op);
        i++;
    }
    return or ? { ok: false, error: OR_ERROR } : { ok: true, query: tidy(out) };
}
