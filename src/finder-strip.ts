// The song finder's search bar: a row of tiles (see pattern.ts) built by tapping
// or dragging. Tapping a song adds it with AND before it, so picking songs works
// as it always has; dragging puts a tile exactly where it's dropped, and dropping
// a song onto a song in the bar makes one tile that matches either.
import { $, html, on, setHtml, type Html } from './dom.ts';
import { dragTiles } from './drag.ts';
import { isSong, removeAt, stray, tidy, type Op, type Query, type SongTile, type Tile } from './pattern.ts';

let query: Tile[] = [];
const undoStack: Tile[][] = [];
let menuFor: number | null = null;
let changed = (): void => undefined;

export const current = (): Query => query;
export const canUndo = (): boolean => undoStack.length > 0;

/** Replace the query; `record: false` for changes undo shouldn't step back through (typing, page load). */
export function setTiles(next: Query, record = true): void {
    const tidied = tidy(next);
    if (JSON.stringify(tidied) === JSON.stringify(query)) return;
    if (record) { undoStack.push(query); if (undoStack.length > 100) undoStack.shift(); }
    query = tidied;
    menuFor = null;
    changed();
}
export function undo(): void {
    const prev = undoStack.pop();
    if (prev === undefined) return;
    query = prev; menuFor = null;
    changed();
}

/** Tap to place: at the end, with AND first where the tile would otherwise join the part before. */
function appended(q: readonly Tile[], tile: Tile): Tile[] {
    const last = q.at(-1);
    const and = last !== undefined && last.kind !== 'and' && last.kind !== 'not'
        && (tile.kind === 'start' || tile.kind === 'not' || (isSong(tile) && (isSong(last) || last.kind === 'end')));
    return [...q, ...(and ? [{ kind: 'and' } as const] : []), tile];
}
/** Tap to place, as one step for undo however many tiles (a whole album, say). */
export function append(...tiles: Tile[]): void { setTiles(tiles.reduce(appended, query)); }
/** Take a song out wherever it is (a tile holding it and others keeps the others). */
export function removeSong(song: string): void {
    const only = query.flatMap((t, i) => isSong(t) && t.songs.length === 1 && t.songs[0] === song ? [i] : []);
    setTiles(removeAt(query, only).map(t => isSong(t) ? { kind: 'song', songs: t.songs.filter(s => s !== song) } : t));
}
/** Take out every tile that holds only songs from `songs` (a whole album, say). */
export function removeSongs(songs: readonly string[]): void {
    setTiles(removeAt(query, query.flatMap((t, i) => isSong(t) && t.songs.every(s => songs.includes(s)) ? [i] : [])));
}

// ─── Rendering ────────────────────────────────────────────────────────────
const OP_LABEL: Record<Op, string> = { gap: '●', any: '…', start: 'start', end: 'end', and: 'AND', not: 'NOT' };
export const OP_TITLE: Record<Op, string> = {
    gap: 'exactly one song, any song', any: 'any number of songs, or none (▾ to set a limit)', start: 'the start of the set',
    end: 'the end of the set', and: 'both sides must match, anywhere in the show', not: 'what follows, up to the next AND, must not be in the show',
};
const LIMITS = [1, 2, 3, 4, 5];

/** Tiles that can't do their job yet: a lonely AND, a NOT that isn't first in its part or has nothing after it. */
function lost(q: Query): Set<number> {
    const out = new Set(stray(q));
    q.forEach((t, i) => {
        if (t.kind !== 'not') return;
        const before = q[i - 1], after = q[i + 1];
        if ((before !== undefined && before.kind !== 'and') || after === undefined || after.kind === 'and') out.add(i);
    });
    return out;
}
/** Tiles in a part that starts with NOT: struck through, to show how far the NOT reaches. */
function ruledOut(q: Query): Set<number> {
    const out = new Set<number>();
    let on = false;
    q.forEach((t, i) => {
        if (t.kind === 'and') on = false;
        else if (t.kind === 'not' && (i === 0 || q[i - 1]?.kind === 'and')) on = true;
        else if (on) out.add(i);
    });
    return out;
}

type Look = { lost: boolean; ruledOut: boolean };
const cls = (look: Look, open: boolean): string => `${look.lost ? ' q-stray' : ''}${look.ruledOut ? ' q-ruled-out' : ''}${open ? ' menu-open' : ''}`;
const menu = (rows: readonly Html[]): Html => html`<span class="q-menu">${rows}</span>`;
const more = (i: number, title: string): Html => html`<button class="q-more" ${on('click', 'finderTileMenu', i)} title="${title}" aria-label="${title}">▾</button>`;

function opTile(t: Exclude<Tile, SongTile>, i: number, look: Look): Html {
    const max = t.kind === 'any' ? t.max : undefined, open = t.kind === 'any' && menuFor === i;
    const title = look.lost ? (t.kind === 'not' ? 'goes first in a part, before what it rules out' : 'needs a song on each side')
        : max === undefined ? OP_TITLE[t.kind] : `at most ${max} song${max === 1 ? '' : 's'}, or none`;
    return html`<span class="q-tile q-op q-${t.kind}${cls(look, open)}" data-qi="${i}"><button class="q-main"
        ${on('click', 'finderTile', i)} title="${title} (tap to remove)">${OP_LABEL[t.kind]}${max !== undefined && html`<span class="q-max">≤${max}</span>`}</button>${
        t.kind === 'any' && more(i, 'how many songs at most')}${
        open && menu([undefined, ...LIMITS].map(n => html`<button class="q-menu-row${n === max ? ' active' : ''}" ${on('click', 'finderAnyMax', `${i}:${n ?? ''}`)}>${
            n === undefined ? 'any number of songs' : `at most ${n} song${n === 1 ? '' : 's'}`}</button>`))}</span>`;
}

function songTile(t: SongTile, i: number, look: Look): Html {
    const many = t.songs.length > 1, open = many && menuFor === i;
    return html`<span class="q-tile q-song${cls(look, open)}" data-qi="${i}"><button class="q-main" ${on('click', 'finderTile', i)}
        title="${many ? 'any of these songs' : t.songs[0] ?? ''} (tap to remove)">${t.songs.map((s, k) => html`${k > 0 && html`<span class="q-or">or</span>`}${s}`)}</button>${
        many && more(i, 'change which songs')}${
        open && menu(t.songs.map(s => html`<button class="q-menu-row" ${on('click', 'finderAlt', `${i}:${s}`)}
            title="stop matching ${s}">${s}<span class="q-menu-x">×</span></button>`))}</span>`;
}

function tilesHtml(): Html[] {
    const bad = lost(query), out = ruledOut(query);
    return query.map((t, i) => { const look = { lost: bad.has(i), ruledOut: out.has(i) }; return isSong(t) ? songTile(t, i, look) : opTile(t, i, look); });
}

export function renderStrip(): void {
    setHtml('finderQuery', html`${query.length === 0 ? html`<span class="q-hint">tap or drag songs here</span>` : tilesHtml()}<span class="q-caret" id="finderCaret" hidden></span>`);
}

export const paletteHtml = (): Html => html`${(['gap', 'any', 'start', 'end', 'and', 'not'] as const).map(op =>
    html`<button class="q-tile q-op q-${op}" data-op="${op}" ${on('click', 'finderAdd', op)} title="${OP_TITLE[op]}"><span class="q-main">${OP_LABEL[op]}</span></button>`)}`;

export function toggleMenu(i: number): void { menuFor = menuFor === i ? null : i; renderStrip(); }
export function removeAlt(i: number, song: string): void {
    const t = query[i];
    if (isSong(t)) setTiles(query.map((x, k) => k === i ? { kind: 'song', songs: t.songs.filter(s => s !== song) } : x));
}
/** Set or lift the limit on the … at `i`. */
export function setAnyMax(i: number, max: number | undefined): void {
    setTiles(query.map((t, k) => k === i && t.kind === 'any' ? (max === undefined ? { kind: 'any' } : { kind: 'any', max }) : t));
}
export function removeTile(i: number): void { setTiles(removeAt(query, [i])); }

// ─── Drag and drop ────────────────────────────────────────────────────────
type Target = { kind: 'insert'; at: number; x: number; y: number; h: number } | { kind: 'or'; at: number } | { kind: 'remove' } | { kind: 'none' };
type Payload = { tile: Tile; from: number | null };

/** What an element being dragged carries: a pool song, a palette tile, or a tile already in the bar. */
function payload(el: HTMLElement): Payload | null {
    const { song, op, qi } = el.dataset;
    if (song !== undefined) return { tile: { kind: 'song', songs: [song] }, from: null };
    if (op !== undefined) return { tile: { kind: op as Op }, from: null };
    const t = qi === undefined ? undefined : query[Number(qi)];
    return t ? { tile: t, from: Number(qi) } : null;
}

/** The insertion point nearest the pointer: before some tile, or after the last one on a row. */
function slot(tiles: readonly HTMLElement[], x: number, y: number): { at: number; x: number; y: number; h: number } {
    const rects = tiles.map(t => t.getBoundingClientRect());
    let best = { at: 0, x: 0, y: 0, h: 0, d: Infinity };
    for (let at = 0; at <= rects.length; at++) {
        const before = rects[at], after = rects[at - 1];
        const points = [before && { x: before.left - 4, r: before }, after && { x: after.right + 4, r: after }];
        for (const p of points) {
            if (!p) continue;
            const d = Math.abs(p.x - x) + 3 * Math.abs(p.r.top + p.r.height / 2 - y);
            if (d < best.d) best = { at, x: p.x, y: p.r.top, h: p.r.height, d };
        }
    }
    return best;
}

/** A song dropped on the middle of another song tile joins it ("either"); near its edges, it goes beside it. */
function orTarget(x: number, y: number, p: Payload): number | null {
    const onto = document.elementFromPoint(x, y)?.closest<HTMLElement>('#finderQuery .q-song[data-qi]');
    if (!onto || !isSong(p.tile)) return null;
    const at = Number(onto.dataset['qi']), r = onto.getBoundingClientRect();
    return at !== p.from && x > r.left + r.width * 0.2 && x < r.right - r.width * 0.2 ? at : null;
}

function targetAt(x: number, y: number, p: Payload): Target {
    const strip = $('finderQuery'), r = strip.getBoundingClientRect();
    const inside = x > r.left - 16 && x < r.right + 16 && y > r.top - 16 && y < r.bottom + 16;
    if (!inside) return p.from === null ? { kind: 'none' } : { kind: 'remove' };
    const or = orTarget(x, y, p);
    if (or !== null) return { kind: 'or', at: or };
    const tiles = [...strip.querySelectorAll<HTMLElement>('.q-tile[data-qi]')];
    if (tiles.length === 0) return { kind: 'insert', at: 0, x: r.left + 12, y: r.top + 8, h: r.height - 16 };
    return { kind: 'insert', ...slot(tiles, x, y) };
}

function apply(t: Target, p: Payload): void {
    const without = p.from === null ? [...query] : query.filter((_, k) => k !== p.from);
    const shift = (at: number): number => p.from !== null && at > p.from ? at - 1 : at;
    if (t.kind === 'remove' && p.from !== null) setTiles(removeAt(query, [p.from]));
    if (t.kind === 'insert') setTiles([...without.slice(0, shift(t.at)), p.tile, ...without.slice(shift(t.at))]);
    if (t.kind === 'or') {
        const at = shift(t.at), into = without[at];
        if (isSong(into) && isSong(p.tile)) without[at] = { kind: 'song', songs: [...new Set([...into.songs, ...p.tile.songs])] };
        setTiles(without);
    }
}

function mark(t: Target, ghost: HTMLElement): void {
    const strip = $('finderQuery'), caret = $('finderCaret'), sr = strip.getBoundingClientRect();
    strip.classList.toggle('drop-active', t.kind === 'insert' || t.kind === 'or');
    strip.querySelectorAll('.or-target').forEach(el => { el.classList.remove('or-target'); });
    if (t.kind === 'or') strip.querySelector(`.q-tile[data-qi="${t.at}"]`)?.classList.add('or-target');
    ghost.classList.toggle('removing', t.kind === 'remove');
    caret.hidden = t.kind !== 'insert';
    if (t.kind === 'insert') Object.assign(caret.style, { left: `${t.x - sr.left - 1}px`, top: `${t.y - sr.top}px`, height: `${t.h}px` });
}

export function wireStrip(root: HTMLElement, onChange: () => void): void {
    changed = onChange;
    let carried: Payload | null = null, target: Target = { kind: 'none' };
    dragTiles(root, {
        pick: el => {
            if (el.closest('.q-more, .q-menu')) return null;
            const tile = el.closest<HTMLElement>('.song-tag[data-song], .q-palette [data-op], #finderQuery .q-tile[data-qi]');
            carried = tile ? payload(tile) : null;
            return carried && tile;
        },
        over: (x, y, ghost) => { if (carried) { target = targetAt(x, y, carried); mark(target, ghost); } },
        drop: () => { if (carried) apply(target, carried); },
        end: () => {
            carried = null; target = { kind: 'none' };
            document.getElementById('finderCaret')?.setAttribute('hidden', '');
            $('finderQuery').classList.remove('drop-active');
            document.querySelectorAll('.or-target').forEach(el => { el.classList.remove('or-target'); });
        },
    });
    // a tap anywhere else closes an open ▾ menu
    document.addEventListener('pointerdown', e => {
        if (menuFor === null || (e.target instanceof Element && e.target.closest('.q-menu, .q-more'))) return;
        menuFor = null;
        document.querySelector('#finderQuery .q-menu')?.remove();
    });
}
