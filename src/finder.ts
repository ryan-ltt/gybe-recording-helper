// Song finder: build a search from song tiles (finder-strip.ts, read as in pattern.ts),
// see the shows that fit it. Every change re-runs the search (it's cheap) and is
// written to the hash so a search can be shared. When no show fits exactly, the
// closest ones are listed instead.
import { $, $input, compare, defineActions, html, join, on, setHtml, touch, val, type Html } from './dom.ts';
import { defineView, refresh, setQuery } from './router.ts';
import { moreButton, PAGE, showCard } from './render.ts';
import { ALBUMS, SONGS, searchTerms } from './songs.ts';
import { auth, canon, shows, tracking, type Show } from './state.ts';
import { clauses, fit, isBag, parse, problem, serialize, songsOf, unfinished, type Fit, type Tile } from './pattern.ts';
import { describe } from './pattern-words.ts';
import {
    append, canUndo, current, paletteHtml, removeAlt, removeSong, removeSongs, removeTile, renderStrip, setTiles, setAnyMax, toggleMenu, undo, wireStrip,
} from './finder-strip.ts';

// ─── Song list order, shared with best versions ───────────────────────────
export type SongSort = 'alpha' | 'album';
export let songSort: SongSort = localStorage.getItem('songSortMode') === 'album' ? 'album' : 'alpha';
export function toggleSongSort(): void {
    songSort = songSort === 'album' ? 'alpha' : 'album';
    localStorage.setItem('songSortMode', songSort);
    document.querySelectorAll<HTMLInputElement>('.song-sort').forEach(c => { c.checked = songSort === 'album'; });
}
/** Songs grouped as the reader chose: one group, or one per album plus "other / live only". */
export function songGroups(): { album: number | null; name: string; year: number | null; songs: string[] }[] {
    if (songSort === 'alpha') return [{ album: null, name: '', year: null, songs: [...SONGS] }];
    const onAlbums = new Set(ALBUMS.flatMap(a => a.songs));
    return [
        ...ALBUMS.map((a, i) => ({ album: i, name: a.name, year: a.year, songs: a.songs.filter(s => SONGS.includes(s)) })),
        { album: null, name: 'other / live only', year: null, songs: SONGS.filter(s => !onAlbums.has(s)) },
    ].filter(g => g.songs.length > 0);
}
export const matchesFilter = (song: string, filter: string): boolean => filter === '' || searchTerms(song).some(t => t.includes(filter));

// ─── State ────────────────────────────────────────────────────────────────
const SORTS = { desc: 'newest first', asc: 'oldest first' } as const;
type Sort = keyof typeof SORTS;
let sort: Sort = 'desc';
let recordingsOnly = false;
let hideListened = false;
let textOpen = localStorage.getItem('finderText') === '1';
let shown = PAGE;

const yearInputs = (): [HTMLInputElement, HTMLInputElement] => [$input('yearMin'), $input('yearMax')];
const bounds = (): [number, number] => [Number($input('yearMin').min), Number($input('yearMin').max)];
const years = (): [number, number] => [Number($input('yearMin').value), Number($input('yearMax').value)];
const allYears = (): boolean => { const [lo, hi] = bounds(), [a, b] = years(); return a === lo && b === hi; };

function setYears(min: number, max: number): void {
    const [a, b] = yearInputs();
    a.value = String(min); b.value = String(max);
    const [lo, hi] = bounds(), span = Math.max(1, hi - lo);
    $('yearLabel').textContent = min === max ? String(min) : `${min} – ${max}`;
    // fill the track between the thumbs, whose centres run from half a thumb in from each end (--thumb is bigger on touch screens)
    $('yearFill').style.left = `calc(var(--thumb) / 2 + (100% - var(--thumb)) * ${(min - lo) / span})`;
    $('yearFill').style.right = `calc(var(--thumb) / 2 + (100% - var(--thumb)) * ${(hi - max) / span})`;
}

// ─── Matching ─────────────────────────────────────────────────────────────
type Match = Fit & { i: number; show: Show };

function keep(i: number): boolean {
    const s = shows[i];
    if (!s) return false;
    const [min, max] = years(), y = Number(s.date.slice(0, 4));
    return y >= min && y <= max && (!recordingsOnly || s.recordings.length > 0) && (!hideListened || tracking.get(s.date)?.listened !== true);
}

/** Shows that fit exactly; failing that, every show that fits at all, closest first. */
function search(cs: readonly (readonly Tile[])[]): { exact: boolean; matches: Match[] } {
    const dir = sort === 'asc' ? 1 : -1;
    const all = shows.flatMap((show, i) => { if (!keep(i)) return []; const f = fit(cs, canon[i] ?? []); return f.exact || f.score > 0 ? [{ ...f, i, show }] : []; });
    const exact = all.filter(m => m.exact);
    if (exact.length > 0) return { exact: true, matches: exact.sort((a, b) => dir * (a.i - b.i)) };
    return { exact: false, matches: all.sort((a, b) => compare(b.score - a.score, dir * (a.i - b.i))) };
}

// ─── Rendering ────────────────────────────────────────────────────────────
function renderPicker(): void {
    const filter = $input('songFilter').value.toLowerCase().trim();
    const used = new Set(songsOf(current()));
    const tag = (song: string): Html => html`<button class="song-tag${used.has(song) ? ' used' : ''}" data-song="${song}"
        ${on('click', 'finderSong', song)} title="${used.has(song) ? `in your search: tap to take ${song} out` : `add ${song} (or drag it into the search bar)`}">${song}</button>`;
    const albumBtn = (i: number): Html => {
        const a = ALBUMS[i];
        const full = a?.songs.every(s => used.has(s)) === true;
        return html`<button class="album-btn${full ? ' active' : ''}" ${on('click', 'finderAlbum', i)}>${a?.name} <span class="dim">(${a?.year})</span></button>`;
    };
    setHtml('finderSongs', songSort === 'alpha'
        ? html`<div class="song-grid">${ALBUMS.map((_, i) => albumBtn(i))}</div><div class="song-grid">${SONGS.filter(s => matchesFilter(s, filter)).map(tag)}</div>`
        : html`${songGroups().map(g => {
            const songs = g.songs.filter(s => matchesFilter(s, filter));
            return songs.length > 0 && html`<div class="album-section">${g.album === null ? html`<div class="album-btn static">${g.name}</div>` : albumBtn(g.album)}<div class="song-grid">${songs.map(tag)}</div></div>`;
        })}`);
}

function renderBar(): void {
    renderStrip();
    $('finderUndo').toggleAttribute('disabled', !canUndo());
    $('finderClear').toggleAttribute('disabled', current().length === 0);
    $('finderTextToggle').classList.toggle('active', textOpen);
    $('finderTextRow').hidden = !textOpen;
    const box = $input('finderText');
    if (document.activeElement !== box) { box.value = serialize(current()); $('finderTextError').textContent = ''; }
}

function renderOptions(): void {
    setHtml('finderChoices', html`<span class="opt-label">sort</span>
        <div class="opt-control"><div class="opt-tabs">${Object.entries(SORTS).map(([v, label]) =>
            html`<button class="opt-tab${sort === v ? ' active' : ''}" ${on('click', 'finderSort', v)}>${label}</button>`)}</div></div>`);
    const [min, max] = years();
    const parts: [string, boolean][] = [
        [SORTS[sort], sort !== 'desc'],
        [allYears() ? 'all years' : min === max ? String(min) : `${min}–${max}`, !allYears()],
        ...(recordingsOnly ? [['with recordings', true] as [string, boolean]] : []),
        ...(hideListened ? [['hiding listened', true] as [string, boolean]] : []),
    ];
    setHtml('finderSummary', join(parts.map(([t, changed]) => changed ? html`<b>${t}</b>` : t), ' · '));
    $('finderReset').hidden = !parts.some(([, changed]) => changed);
    $input('finderRecordings').checked = recordingsOnly;
    $input('finderHideListened').checked = hideListened;
    $('finderHideListenedRow').hidden = auth.kind === 'anon';
}

function noResults(): Html {
    const loosen = [!allYears() && 'years', recordingsOnly && 'recordings only', hideListened && 'hide listened'].filter(x => x !== false);
    return html`<p class="no-results">no shows come close.${loosen.length > 0 && ` try loosening: ${loosen.join(', ')}.`}</p>`;
}

/** An unfinished or impossible query still searches with the parts that are fine, and says what to fix. */
function renderResults(): void {
    const q = current();
    const all = clauses(q), cs = all.filter(c => problem(c) === null);
    const fix = [unfinished(q), ...all.map(problem)].find(p => p !== null);
    const note = fix !== undefined && html`<p class="q-note q-fix">${fix}</p>`;
    if (cs.length === 0) { setHtml('finderResults', html`${note}`); return; }
    const summary = html`<p class="q-summary">${describe(cs)}</p>${note}`;
    const { exact, matches } = search(cs);
    if (matches.length === 0) { setHtml('finderResults', html`${summary}${noResults()}`); return; }
    const n = matches.length, left = n - shown;
    setHtml('finderResults', html`${summary}
        ${!exact && html`<p class="q-note">sorry, there are no shows that fit your search exactly, but these are close.</p>`}
        <h2>${exact ? `${n} show${n === 1 ? '' : 's'}` : isBag(cs) ? 'shows ranked by match' : 'closest shows'} <span class="dim">(${n} found)</span></h2>
        ${matches.slice(0, shown).map(m => showCard(m.show, m.label, (j: number) => m.at.has(j)))}
        ${moreButton(left, 'finderMore')}`);
}

function params(): URLSearchParams {
    const p = new URLSearchParams();
    if (current().length === 0) return p;
    p.set('q', serialize(current()));
    if (sort !== 'desc') p.set('sort', sort);
    if (recordingsOnly) p.set('recordings', '1');
    if (!allYears()) p.set('years', years().join('-'));   // "hide listened" is personal, so not in the link
    return p;
}

/** Re-render after any change; `fresh` resets paging. */
function update(fresh = true): void {
    if (fresh) shown = PAGE;
    if (auth.kind === 'anon') hideListened = false;
    renderPicker(); renderBar(); renderOptions(); renderResults();
    setQuery('song-finder', params());
}

/** A link from before tiles: ?songs=a,b&order=ordered|back-to-back&first=a&last=b. */
function legacy(p: URLSearchParams): Tile[] {
    const songs = [...new Set((p.get('songs') ?? '').split(',').filter(s => SONGS.includes(s)))];
    const song = (s: string): Tile => ({ kind: 'song', songs: [s] });
    const order = p.get('order'), AND = { kind: 'and' } as const;
    const main: Tile[] = order === 'back-to-back' ? songs.map(song)
        : order === 'ordered' ? songs.flatMap((s, k) => k === 0 ? [song(s)] : [{ kind: 'any' } as const, song(s)])
        : songs.flatMap((s, k) => k === 0 ? [song(s)] : [AND, song(s)]);
    const pinned = (['first', 'last'] as const).flatMap(pos => p.getAll(pos).filter(s => songs.includes(s))
        .flatMap((s): Tile[] => [AND, ...pos === 'first' ? [{ kind: 'start' } as const, song(s)] : [song(s), { kind: 'end' } as const]]));
    return [...main, ...pinned];
}

function restore(p: URLSearchParams): void {
    if ($input('yearMin').min === '') {   // first visit: the slider spans the shows' years
        const ys = shows.map(s => Number(s.date.slice(0, 4)));
        for (const el of yearInputs()) { el.min = String(Math.min(...ys)); el.max = String(Math.max(...ys)); }
        setYears(Math.min(...ys), Math.max(...ys));
    }
    const q = p.get('q'), parsed = q === null ? null : parse(q);
    if (parsed?.ok === true) setTiles(parsed.query, false);
    else if (p.has('songs')) setTiles(legacy(p), false);
    if (q !== null || p.has('songs')) {
        sort = p.get('sort') === 'asc' ? 'asc' : 'desc';
        recordingsOnly = p.get('recordings') === '1';
        const [, a, b] = /^(\d{4})-(\d{4})$/.exec(p.get('years') ?? '') ?? [];
        const [l, h] = bounds(), clamp = (y: string | undefined, d: number): number => y === undefined ? d : Math.min(h, Math.max(l, Number(y)));
        setYears(clamp(a, l), clamp(b, h));
    }
    update(false);
}

// ─── How to use ───────────────────────────────────────────────────────────
function openHelp(): void {
    $('finderHelpHold').textContent = touch() ? 'press and hold a tile, then drag it' : 'drag a tile';
    $('finderHelp').hidden = false;
    $('finderHelp').querySelector<HTMLElement>('.btn')?.focus();
    localStorage.setItem('finderHelpSeen', '1');
}
const closeHelp = (): void => { $('finderHelp').hidden = true; };

let wired = false;
defineView('song-finder', p => {
    if (!wired) {
        wired = true;
        setHtml('finderPalette', paletteHtml());
        wireStrip($('view-song-finder'), () => { update(); });
        // typing: undo steps back over a whole edit of the text, not each key. Text that doesn't
        // read as a search stays in the box, with what's wrong, rather than vanishing on blur.
        let before: readonly Tile[] = [];
        const box = $input('finderText');
        box.addEventListener('focus', () => { before = current(); });
        box.addEventListener('keydown', e => { if (e.key === 'Enter') box.blur(); });
        box.addEventListener('blur', () => {
            const r = parse(box.value);
            if (!r.ok) { $('finderTextError').textContent = r.error; return; }
            const after = current();
            if (JSON.stringify(after) !== JSON.stringify(before)) { setTiles(before, false); setTiles(after); } else update(false);
        });
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('finderHelp').hidden) closeHelp(); });
    }
    restore(p);
    if (localStorage.getItem('finderHelpSeen') === null) openHelp();
});

export const finderActions = defineActions({
    finderSong: el => { const s = val(el); if (songsOf(current()).includes(s)) removeSong(s); else append({ kind: 'song', songs: [s] }); },
    finderAlbum: el => {
        const songs = ALBUMS[Number(val(el))]?.songs.filter(s => SONGS.includes(s)) ?? [];
        const used = new Set(songsOf(current()));
        if (songs.every(s => used.has(s))) removeSongs(songs);
        else append(...songs.filter(s => !used.has(s)).map((s): Tile => ({ kind: 'song', songs: [s] })));
    },
    finderAdd: el => { const op = val(el); if (op === 'gap' || op === 'any' || op === 'start' || op === 'end' || op === 'and' || op === 'not') append({ kind: op }); },
    finderAnyMax: el => { const [i, n] = val(el).split(':'); setAnyMax(Number(i), n === undefined || n === '' ? undefined : Number(n)); },
    finderTile: el => { removeTile(Number(val(el))); },
    finderTileMenu: el => { toggleMenu(Number(val(el))); },
    finderAlt: el => { const [i, ...rest] = val(el).split(':'); removeAlt(Number(i), rest.join(':')); },
    finderUndo: () => { undo(); },
    finderClear: () => { setTiles([]); },
    finderText: el => {
        const text = (el as HTMLInputElement).value, r = parse(text);
        // mid-word ("gla") isn't a mistake yet: say what's wrong once a word is finished
        $('finderTextError').textContent = r.ok || !/\s$/.test(text) ? '' : r.error;
        if (r.ok) setTiles(r.query, false);
    },
    finderTextToggle: () => {
        textOpen = !textOpen;
        localStorage.setItem('finderText', textOpen ? '1' : '0');
        update(false);
        if (textOpen) $input('finderText').focus();
    },
    finderHelpOpen: () => { openHelp(); },
    finderHelpClose: (el, ev) => { if (ev.target === el) closeHelp(); },
    finderHelpDone: () => { closeHelp(); },
    finderSort: el => { sort = val(el) === 'asc' ? 'asc' : 'desc'; update(); },
    finderYears: el => {
        let [min, max] = years();
        if (min > max) { if (el.id === 'yearMin') max = min; else min = max; }   // the dragged thumb pushes the other
        setYears(min, max);
        update();
    },
    finderRecordings: el => { recordingsOnly = (el as HTMLInputElement).checked; update(); },
    finderHideListened: el => { hideListened = (el as HTMLInputElement).checked; update(); },
    finderReset: () => { sort = 'desc'; recordingsOnly = false; hideListened = false; setYears(...bounds()); update(); },
    finderMore: () => { shown += PAGE; update(false); },
    finderFilter: () => { renderPicker(); },
    songSort: () => { toggleSongSort(); return refresh(); },
});
