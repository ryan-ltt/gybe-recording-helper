// Song finder: pick songs, see the shows that played them. Every change re-runs
// the search (it's cheap) and is written to the hash so a search can be shared.
import { $, $input, defineActions, html, join, on, setHtml, sortable, touch, val, type Html } from './dom.ts';
import { defineView, refresh, setQuery } from './router.ts';
import { moreButton, PAGE, showCard } from './render.ts';
import { ALBUMS, PART_OF, SONGS, searchTerms } from './songs.ts';
import { auth, canon, showIndex, shows, tracking, type Show } from './state.ts';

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
const CHOICES = {
    mode: { any: 'any song', all: 'all songs' },
    order: { unordered: 'any order', ordered: 'in order', 'back-to-back': 'back-to-back' },
    sort: { desc: 'newest first', asc: 'oldest first' },
} as const;
type Choice = keyof typeof CHOICES;
type Opts = { [K in Choice]: keyof (typeof CHOICES)[K] };
const DEFAULTS: Opts = { mode: 'any', order: 'unordered', sort: 'desc' };
type Position = 'first' | 'last';

let picked: string[] = [];
let positions = new Map<string, Position>();
let opts: Opts = { ...DEFAULTS };
let recordingsOnly = false;
let hideListened = false;
let shown = PAGE;

const yearInputs = (): [HTMLInputElement, HTMLInputElement] => [$input('yearMin'), $input('yearMax')];
const bounds = (): [number, number] => [Number($input('yearMin').min), Number($input('yearMin').max)];
const years = (): [number, number] => [Number($input('yearMin').value), Number($input('yearMax').value)];
const allYears = (): boolean => { const [lo, hi] = bounds(), [a, b] = years(); return a === lo && b === hi; };
const numbered = (): boolean => opts.order !== 'unordered';
const lookup = (song: string): string[] => { const parent = PART_OF[song]; return parent === undefined ? [song] : [song, parent]; };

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
type Match = { show: Show; label: string };

function inSequence(songs: readonly (string | null)[], adjacent: boolean): boolean {
    const hits = (c: string | null | undefined, song: string | undefined): boolean =>
        c !== null && c !== undefined && song !== undefined && lookup(song).includes(c);
    if (!adjacent) {
        let qi = 0;
        for (const c of songs) if (hits(c, picked[qi]) && ++qi === picked.length) return true;
        return false;
    }
    return songs.some((_, j) => j + picked.length <= songs.length && picked.every((song, k) => hits(songs[j + k], song)));
}

function keep(i: number): boolean {
    const s = shows[i], c = canon[i] ?? [];
    if (!s) return false;
    const [min, max] = years(), y = Number(s.date.slice(0, 4));
    const ends: Record<Position, string | null | undefined> = { first: c[0], last: c.at(-1) };
    return y >= min && y <= max && (!recordingsOnly || s.recordings.length > 0)
        && (!hideListened || tracking.get(s.date)?.listened !== true)
        && [...positions].every(([song, pos]) => { const end = ends[pos]; return end !== null && end !== undefined && lookup(song).includes(end); });
}

function search(): Match[] {
    const dir = opts.sort === 'asc' ? 1 : -1;
    if (numbered()) {
        const label = opts.order === 'back-to-back' ? 'songs back-to-back' : 'songs in order';
        return shows.flatMap((show, i) => keep(i) && inSequence(canon[i] ?? [], opts.order === 'back-to-back') ? [{ i, show }] : [])
            .sort((a, b) => dir * (a.i - b.i)).map(({ show }) => ({ show, label }));
    }
    const scores = new Map<number, number>();
    for (const song of picked) {
        for (const i of new Set(lookup(song).flatMap(s => showIndex.get(s) ?? []))) scores.set(i, (scores.get(i) ?? 0) + 1);
    }
    const min = opts.mode === 'all' ? picked.length : 1;
    return [...scores].filter(([i, n]) => n >= min && keep(i))
        .sort(([a, x], [b, y]) => x === y ? dir * (a - b) : y - x)
        .flatMap(([i, n]) => { const show = shows[i]; return show ? [{ show, label: n === picked.length ? `all ${n} songs` : `${n} / ${picked.length} songs` }] : []; });
}

// ─── Rendering ────────────────────────────────────────────────────────────
function renderPicker(): void {
    const filter = $input('songFilter').value.toLowerCase().trim();
    const tag = (song: string): Html => html`<button class="song-tag${picked.includes(song) ? ' selected' : ''}" ${on('click', 'finderSong', song)}>${song}</button>`;
    const albumBtn = (i: number): Html => {
        const a = ALBUMS[i];
        const full = a?.songs.every(s => picked.includes(s)) === true;
        return html`<button class="album-btn${full ? ' active' : ''}" ${on('click', 'finderAlbum', i)}>${a?.name} <span class="dim">(${a?.year})</span></button>`;
    };
    setHtml('finderSongs', songSort === 'alpha'
        ? html`<div class="song-grid">${ALBUMS.map((_, i) => albumBtn(i))}</div><div class="song-grid">${SONGS.filter(s => matchesFilter(s, filter)).map(tag)}</div>`
        : html`${songGroups().map(g => {
            const songs = g.songs.filter(s => matchesFilter(s, filter));
            return songs.length > 0 && html`<div class="album-section">${g.album === null ? html`<div class="album-btn static">${g.name}</div>` : albumBtn(g.album)}<div class="song-grid">${songs.map(tag)}</div></div>`;
        })}`);
}

function renderSelected(): void {
    $('finderClear').hidden = picked.length === 0;
    const drag = numbered() && picked.length > 1;
    const posBtn = (song: string, pos: Position): Html => html`<button class="pos-btn${positions.get(song) === pos ? ' active' : ''}" ${on('click', 'finderPos', `${pos}:${song}`)}
        title="only sets that ${pos === 'first' ? 'open' : 'close'} with ${song}">${pos === 'first' ? 'opener' : 'closer'}</button>`;
    setHtml('finderSelected', picked.length === 0 ? html`<span class="dim">no songs selected.</span>` : html`<span class="selected-label">selected:</span>${picked.map((s, i) =>
        html`<span class="sel-chip" draggable="${drag}" data-idx="${i}">${numbered() ? `${i + 1}. ` : ''}${s}${posBtn(s, 'first')}${posBtn(s, 'last')}<button class="sel-remove" ${on('click', 'finderSong', s)} title="remove ${s}">×</button></span>`)}
        <span class="help" tabindex="0" ${on('click', 'help')}>?<span class="help-tip"><b>opener / closer:</b> only show sets that start or end with that song.${drag && html`<br><br><b>${touch() ? 'press and hold, then drag' : 'drag'}</b> songs to change the order they must be played in.`}</span></span>`);
}

function renderOptions(): void {
    setHtml('finderChoices', html`${(Object.keys(CHOICES) as Choice[]).map(key => html`
        <span class="opt-label">${key === 'mode' ? 'match' : key}</span>
        <div class="opt-control"><div class="opt-tabs">${Object.entries(CHOICES[key]).map(([v, label]) =>
            html`<button class="opt-tab${opts[key] === v ? ' active' : ''}" ${on('click', 'finderOpt', `${key}:${v}`)}>${label}</button>`)}</div>
            ${key === 'order' && html`<span class="help" tabindex="0" ${on('click', 'help')}>?<span class="help-tip"><b>in order:</b> your songs must appear in the setlist in the order you selected them, but other songs can appear between them.<br><br><b>back-to-back:</b> your songs must appear consecutively in the setlist, with nothing between them.</span></span>`}
        </div>`)}`);
    const [min, max] = years();
    const parts: [string, boolean][] = [
        ...(Object.keys(CHOICES) as Choice[]).map((k): [string, boolean] => [(CHOICES[k] as Record<string, string>)[opts[k]] ?? '', opts[k] !== DEFAULTS[k]]),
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
    const loosen = [positions.size > 0 && 'opener/closer', !allYears() && 'years', recordingsOnly && 'recordings only', hideListened && 'hide listened'].filter(x => x !== false);
    const why = { 'back-to-back': 'no shows found with those songs back-to-back.', ordered: 'no shows found with those songs in that order.',
        unordered: opts.mode === 'all' ? 'no shows found containing all selected songs.' : 'no shows found with these songs.' }[opts.order];
    return html`<p class="no-results">${why}${loosen.length > 0 && ` try loosening: ${loosen.join(', ')}.`}</p>`;
}

function renderResults(): void {
    if (picked.length === 0) { setHtml('finderResults', html``); return; }
    const matches = search();
    if (matches.length === 0) { setHtml('finderResults', noResults()); return; }
    const heading = numbered() ? `shows with ${matches[0]?.label ?? ''}` : opts.mode === 'all' ? 'shows containing all songs' : 'shows ranked by match';
    const highlight = new Set(picked.flatMap(lookup));
    const left = matches.length - shown;
    setHtml('finderResults', html`<h2>${heading} (${matches.length} found)</h2>
        ${matches.slice(0, shown).map(m => showCard(m.show, m.label, highlight))}
        ${moreButton(left, 'finderMore')}`);
}

function params(): URLSearchParams {
    const p = new URLSearchParams();
    if (picked.length === 0) return p;
    p.set('songs', picked.join(','));
    for (const k of Object.keys(CHOICES) as Choice[]) if (opts[k] !== DEFAULTS[k]) p.set(k, opts[k]);
    if (recordingsOnly) p.set('recordings', '1');
    for (const [song, pos] of positions) p.append(pos, song);
    if (!allYears()) p.set('years', years().join('-'));   // "hide listened" is personal, so not in the link
    return p;
}

/** Re-render after any change; `fresh` resets paging. */
function update(fresh = true): void {
    if (fresh) shown = PAGE;
    if (auth.kind === 'anon') hideListened = false;
    renderPicker(); renderSelected(); renderOptions(); renderResults();
    setQuery('song-finder', params());
}

function restore(p: URLSearchParams): void {
    if ($input('yearMin').min === '') {   // first visit: the slider spans the shows' years
        const ys = shows.map(s => Number(s.date.slice(0, 4)));
        for (const el of yearInputs()) { el.min = String(Math.min(...ys)); el.max = String(Math.max(...ys)); }
        setYears(Math.min(...ys), Math.max(...ys));
    }
    const songs = (p.get('songs') ?? '').split(',').filter(s => SONGS.includes(s));
    if (songs.length > 0) {
        picked = [...new Set(songs)];
        positions = new Map((['first', 'last'] as const).flatMap(pos => p.getAll(pos).filter(s => picked.includes(s)).map(s => [s, pos] as const)));
        const pick = <K extends Choice>(k: K): Opts[K] => { const v = p.get(k); return v !== null && v in CHOICES[k] ? v as Opts[K] : DEFAULTS[k]; };
        opts = { mode: pick('mode'), order: pick('order'), sort: pick('sort') };
        recordingsOnly = p.get('recordings') === '1';
        const [, a, b] = /^(\d{4})-(\d{4})$/.exec(p.get('years') ?? '') ?? [];
        const [l, h] = bounds(), clamp = (y: string | undefined, d: number): number => y === undefined ? d : Math.min(h, Math.max(l, Number(y)));
        setYears(clamp(a, l), clamp(b, h));
    }
    update(false);
}

function toggle(song: string): void {
    if (picked.includes(song)) { picked = picked.filter(s => s !== song); positions.delete(song); } else picked = [...picked, song];
}

let wired = false;
defineView('song-finder', p => {
    if (!wired) {
        wired = true;
        sortable($('finderSelected'), (from, to) => {
            const [moved] = picked.splice(from, 1);
            if (moved !== undefined) picked.splice(numbered() ? to : from, 0, moved);
            update();
        });
    }
    restore(p);
});

export const finderActions = defineActions({
    finderSong: el => { toggle(val(el)); update(); },
    finderAlbum: el => {
        const songs = ALBUMS[Number(val(el))]?.songs ?? [];
        const all = songs.every(s => picked.includes(s));
        for (const s of songs) if (picked.includes(s) === all) toggle(s);
        update();
    },
    finderPos: el => {
        const [pos, ...rest] = val(el).split(':'), song = rest.join(':');
        if (positions.get(song) === pos) positions.delete(song); else positions.set(song, pos === 'first' ? 'first' : 'last');
        update();
    },
    finderOpt: el => {
        const [k, v] = val(el).split(':') as [Choice, string];
        opts = { ...opts, [k]: v };
        update();
    },
    finderYears: el => {
        let [min, max] = years();
        if (min > max) { if (el.id === 'yearMin') max = min; else min = max; }   // the dragged thumb pushes the other
        setYears(min, max);
        update();
    },
    finderRecordings: el => { recordingsOnly = (el as HTMLInputElement).checked; update(); },
    finderHideListened: el => { hideListened = (el as HTMLInputElement).checked; update(); },
    finderReset: () => { opts = { ...DEFAULTS }; recordingsOnly = false; hideListened = false; setYears(...bounds()); update(); },
    finderClear: () => { picked = []; positions.clear(); update(); },
    finderMore: () => { shown += PAGE; update(false); },
    finderFilter: () => { renderPicker(); },
    songSort: () => { toggleSongSort(); return refresh(); },
});
