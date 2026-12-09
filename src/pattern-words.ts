// A query in plain English: "searching for shows that have cliff, two songs in
// between, then glacier, AND also have storm played third."
import { html, join, type Html } from './dom.ts';
import { body, isSong, negated, type SongTile, type Tile } from './pattern.ts';

const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const ORD = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const num = (n: number): string => NUM[n] ?? String(n);
const songs = (n: number): string => `${num(n)} song${n === 1 ? '' : 's'}`;
function ord(n: number): string {
    const word = ORD[n - 1];
    if (word !== undefined) return word;
    const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
    return `${n}${suffix}`;
}

/** "storm", "storm or moya", "storm, moya or cliff" */
const name = (t: SongTile): Html => {
    const names = t.songs.map(s => html`<b>${s}</b>`);
    return names.length < 2 ? join(names, '') : html`${join(names.slice(0, -1), ', ')} or ${names.at(-1)}`;
};

/** What sits between (and around) a part's songs: `gaps` ● tiles, then up to `cap` more (… with a limit), or any number more (`any`). */
type Run = { gaps: number; cap: number; any: boolean; start: boolean; end: boolean };
const run = (): Run => ({ gaps: 0, cap: 0, any: false, start: false, end: false });
function split(clause: readonly Tile[]): { songs: SongTile[]; runs: Run[] } {
    const songs: SongTile[] = [], runs: Run[] = [run()];
    for (const t of clause) {
        const r = runs.at(-1);
        if (!r) continue;
        if (isSong(t)) { songs.push(t); runs.push(run()); }
        else if (t.kind === 'gap') r.gaps++;
        else if (t.kind === 'any') { if (t.max === undefined) r.any = true; else r.cap += t.max; }
        else if (t.kind === 'start') r.start = true;
        else if (t.kind === 'end') r.end = true;
    }
    return { songs, runs };
}
const fixed = (r: Run): boolean => !r.any && r.cap === 0;
const bounded = (r: Run): boolean => !r.any && r.cap > 0;

/** "two songs", "at most two songs", "one to three songs", "at least two songs" */
function count(r: Run): string {
    if (fixed(r)) return songs(r.gaps);
    if (bounded(r)) return r.gaps === 0 ? `at most ${songs(r.cap)}` : `${num(r.gaps)} to ${songs(r.gaps + r.cap)}`;
    return r.gaps === 0 ? 'any number of songs' : `at least ${songs(r.gaps)}`;
}

function lengthPhrase(r: Run): Html {
    if (r.start && r.end) return html`have ${fixed(r) ? 'exactly ' : ''}${count(r)}`;
    return r.gaps > 0 ? html`have at least ${songs(r.gaps)}` : html`have any setlist`;
}

function leadPhrase(r: Run, s: Html): Html {
    if (!r.start) return r.gaps > 0 ? html`have ${s} with at least ${songs(r.gaps)} before it` : html`have ${s}`;
    if (fixed(r)) return r.gaps === 0 ? html`open with ${s}` : html`have ${s} played ${ord(r.gaps + 1)}`;
    if (bounded(r)) return r.gaps === 0 ? html`have ${s} in the first ${num(r.cap + 1)} songs` : html`have ${s} played ${ord(r.gaps + 1)} to ${ord(r.gaps + r.cap + 1)}`;
    return r.gaps > 0 ? html`have ${s} played ${ord(r.gaps + 1)} or later` : html`have ${s}`;
}

function betweenPhrase(r: Run): string {
    if (fixed(r) && r.gaps === 0) return ', directly followed by ';
    if (r.any && r.gaps === 0) return ', then later ';
    return `, ${count(r)} in between, then `;
}

function trailPhrase(r: Run): string {
    if (r.end && fixed(r)) return r.gaps === 0 ? ', closing the set' : `, followed by exactly ${songs(r.gaps)} to end the set`;
    if (r.end && bounded(r)) return `, followed by ${count(r)} to end the set`;
    return r.gaps > 0 ? `, followed by at least ${songs(r.gaps)}` : '';
}

/** One song pinned to the end only: "close with storm", "have storm in the last three songs". */
function closerPhrase(r: Run, s: Html): Html | null {
    if (fixed(r)) return r.gaps === 0 ? html`close with ${s}` : html`have ${s} played ${ord(r.gaps + 1)}-to-last`;
    if (!bounded(r)) return null;
    return r.gaps === 0 ? html`have ${s} in the last ${num(r.cap + 1)} songs`
        : html`have ${s} played between ${ord(r.gaps + 1)}- and ${ord(r.gaps + r.cap + 1)}-to-last`;
}

function clausePhrase(clause: readonly Tile[]): Html {
    const { songs: ss, runs } = split(clause);
    const lead = runs[0] ?? run(), trail = runs.at(-1) ?? run(), [first] = ss;
    if (!first) return lengthPhrase(lead);
    const closer = ss.length === 1 && !lead.start && lead.gaps === 0 && trail.end ? closerPhrase(trail, name(first)) : null;
    if (closer) return closer;
    const rest = ss.slice(1).map((s, k) => html`${betweenPhrase(runs[k + 1] ?? lead)}${name(s)}`);
    return html`${leadPhrase(lead, name(first))}${rest}${trailPhrase(trail)}`;
}

/** `cs`: the query's parts, as clauses() splits them. A NOT part reads "do not …". */
export function describe(cs: readonly (readonly Tile[])[]): Html {
    const parts = cs.map(c => negated(c) ? html`do <span class="q-not-word">not</span> ${clausePhrase(body(c))}` : clausePhrase(c));
    return html`searching for shows that ${join(parts, html`, <span class="q-and-word">AND</span> also `)}.`;
}
