// Markup shared by every tab: show links, recordings, credits, setlists,
// show rows, year groups and sub-tab bars.
import type { ActionName } from './actions.ts';
import { defineActions, defineLazy, fold, html, join, on, plural, val, type Html, type Part } from './dom.ts';
import { formatDuration, normalizeSong } from './songs.ts';
import { BEST, IN_MEMORIAM, isSoundcheck, plainDate, type Recording, type Show } from './state.ts';

export const showLink = (date: string, text = date): Html =>
    html`<a class="plain-link" href="#shows?show=${encodeURIComponent(date)}" title="open in shows">${text}</a>`;

export const taperLink = (name: string): Html =>
    html`<a class="plain-link" href="#tapers?name=${encodeURIComponent(name)}" title="everything ${name} taped">${name}</a>${IN_MEMORIAM.has(name) && html`<span class="rip-tag">RIP</span>`}`;

export const userLink = (username: string): Html =>
    html`<a class="plain-link" href="#users?user=${encodeURIComponent(username)}">${username}</a>`;

/** A recording link; the show's best recording is highlighted the same way everywhere. */
export const recLink = (date: string, rec: Recording, text: Part): Html =>
    BEST[date] === rec.id
        ? html`<a class="rec best-rec" href="${rec.url}" target="_blank" title="best recording">${text}</a>`
        : html`<a class="rec" href="${rec.url}" target="_blank">${text}</a>`;

export const recLinks = (s: Show): Html => html`${s.recordings.map((r, i) => recLink(s.date, r, `[${i + 1}]`))}`;

/** "taped by A, B · mastered by C", or nothing. */
export function credits(rec: Recording, mastered = true): Html {
    return join([
        rec.taper?.length !== undefined && rec.taper.length > 0 && html`taped by ${join(rec.taper.map(taperLink), ', ')}`,
        mastered && rec.mastered_by !== undefined && rec.mastered_by.length > 0 && html`mastered by ${join(rec.mastered_by.map(taperLink), ', ')}`,
    ], ' · ');
}

/** The expanded setlist: soundcheck apart, song lengths, total, the show's note and recording credits. */
export function setlist(s: Show): Html {
    const check = s.songs.filter(isSoundcheck);
    const songs = s.songs.flatMap((song, i) => isSoundcheck(song) ? [] : [html`${song}${lengthTag(s.song_lengths?.[i])}`]);
    const recCredits = s.recordings.map((r, i) => [i, credits(r)] as const).filter(([, c]) => c.value);
    return html`
        ${check.length > 0 && html`<span class="label">soundcheck</span>${join(check.map(c => html`<span class="dim">${c.replace(/\s*\(soundcheck\)/i, '')}</span>`), html`<br>`)}<span class="label">setlist</span>`}
        ${join(songs, html`<br>`)}
        ${s.length !== undefined && s.songs.length > 0 && html`<br><span class="len" title="length of the preferred recording on archive.org">total ${formatDuration(s.length)}</span>`}
        ${s.note !== undefined && html`<div class="show-note">${s.note}</div>`}
        ${recCredits.length > 0 && html`<div class="rec-credits">${recCredits.map(([i, c]) => html`<div>${recLink(s.date, s.recordings[i] ?? { id: '', url: '', title: '' }, `[${i + 1}]`)} ${c}</div>`)}</div>`}`;
}

export const lengthTag = (sec: number | null | undefined): Part =>
    sec !== null && sec !== undefined && sec > 0 && html` <span class="len">${formatDuration(sec)}</span>`;

type RowOptions = {
    show: Show; key: string;
    link?: boolean;          // date opens the show on the shows tab
    venue?: Part;            // after the venue: a note marker, a length…
    recs?: Html;             // default: every recording
    actions?: Html;          // buttons at the end of the row
    details?: Html | null;   // expanded content; default: the setlist
    below?: Html;            // always visible under the row
};

/** One show as a row; it expands when there is something to show. */
export function showRow(o: RowOptions): Html {
    const s = o.show;
    const date = o.link === true ? showLink(s.date, plainDate(s.date)) : plainDate(s.date);
    const details = o.details === undefined ? s.songs.length > 0 ? setlist(s) : null : o.details;
    const head = html`<span class="row-date">${date}</span><span class="row-venue">${s.venue}${o.venue}</span><span class="row-recs">${o.recs ?? recLinks(s)}</span>${o.actions}`;
    return details === null || details.value.trim() === ''
        ? html`<div class="show-row" data-date="${s.date}">${head}<span class="fold-sign none"></span></div>${o.below}`
        : fold({ key: o.key, cls: 'show-item', head: html`<div class="show-row" data-date="${s.date}">${head}<span class="fold-sign"></span></div>${o.below}`, sign: false, body: details });
}

/** Items grouped into year folds, open when there are only a few items overall. */
export function byYear<T>(items: readonly T[], date: (t: T) => string, o: {
    key: string; rows: (items: T[]) => Part; meta: (year: string, items: T[]) => Part; complete?: (year: string, items: T[]) => boolean;
}): Html {
    const groups = new Map<string, T[]>();
    for (const it of items) { const y = date(it).slice(0, 4); groups.set(y, [...(groups.get(y) ?? []), it]); }
    return html`${[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([year, list]) => fold({
        key: `${o.key}:${year}`, open: items.length < 10,
        cls: `year-group${o.complete?.(year, list) === true ? ' complete' : ''}`,
        head: html`<span class="year-label">${year}</span>`, side: html`<span class="fold-meta">${o.meta(year, list)}</span>`,
        body: o.rows(list),
    }))}`;
}

export const countMeta = (n: number, word: string): string => plural(n, word);

/** A row of underlined sub-tabs; clicking one calls `action` with its id. */
export function subtabs(current: string, tabs: readonly (readonly [id: string, label: string])[], action: ActionName): Html {
    return html`<div class="minitabs">${tabs.map(([id, label]) =>
        html`<button class="${id === current ? 'active' : ''}" ${on('click', action, id)}>${label}</button>`)}</div>`;
}

/** The standard card: a fold with a title and meta text on the right. */
export function card(o: { key: string; title: Part; meta?: Part; body?: Part; lazy?: string; open?: boolean; cls?: string }): Html {
    return fold({
        key: o.key, cls: `card ${o.cls ?? ''}`, open: o.open ?? false,
        head: html`<div class="card-title">${o.title}</div>`, side: html`<div class="fold-meta">${o.meta}</div>`,
        ...(o.body !== undefined && { body: o.body }), ...(o.lazy !== undefined && { lazy: o.lazy }),
    });
}

export const note = (text: Part): Html => html`<p class="note">${text}</p>`;

/** Result lists show this many at a time (finder, discover). */
export const PAGE = 25;
/** "show 25 more (N left)" or "show the last N", under a list with `left` items not shown. */
export const moreButton = (left: number, action: ActionName): Html | false => left > 0 &&
    html`<button class="btn-secondary" ${on('click', action)}>${left > PAGE ? html`show ${PAGE} more <span class="dim">(${left} left)</span>` : `show the last ${left}`}</button>`;

// A lazy card body that is a filter box over rows: `rows(key, filter)` renders them.
const filters = new Map<string, string>();   // card key → its filter text
const filtered = new Map<string, (key: string, filter: string) => Html>();
export function defineFiltered(name: string, placeholder: string, rows: (key: string, filter: string) => Html): void {
    filtered.set(name, rows);
    defineLazy(name, { render: key => html`
        <div class="card-filter"><input type="text" placeholder="${placeholder}" value="${filters.get(key) ?? ''}" ${on('input', 'cardFilter', key)}></div>
        <div class="rows">${rows(key, filters.get(key)?.toLowerCase().trim() ?? '')}</div>` });
}
export const clearFilter = (key: string): void => { filters.delete(key); };

export const renderActions = defineActions({
    cardFilter: el => {
        const input = el as HTMLInputElement, body = el.closest<HTMLElement>('.fold-body');
        filters.set(val(el), input.value);
        const rows = filtered.get(body?.dataset['lazy'] ?? ''), out = body?.querySelector('.rows');
        if (rows && out) out.innerHTML = rows(val(el), input.value.toLowerCase().trim()).value;
    },
});

/** A show as a result card (finder, discover): the setlist inline, `highlight` songs (or setlist positions) marked. */
export function showCard(s: Show, label: Part, highlight: ReadonlySet<string> | ((i: number) => boolean) = new Set()): Html {
    const marked = (raw: string, i: number): boolean => {
        if (typeof highlight === 'function') return highlight(i);
        const canon = normalizeSong(raw);
        return canon !== null && highlight.has(canon);
    };
    const songs = s.songs.map((raw, i) => {
        return html`${marked(raw, i) ? html`<span class="matched">${raw}</span>` : raw}${lengthTag(s.song_lengths?.[i])}`;
    });
    return html`<div class="result-show">
        <div class="show-header">
            <div><span class="show-date">${showLink(s.date)}</span><span class="show-venue">${s.venue}</span>${s.length !== undefined && html`<span class="show-length" title="length of the preferred recording on archive.org">${formatDuration(s.length)}</span>`}</div>
            <span class="match-count">${label}</span>
        </div>
        <div class="setlist">${join(songs, html` &nbsp;·&nbsp; `)}</div>
        ${s.note !== undefined && html`<div class="result-note">${s.note}</div>`}
        ${s.recordings.length > 0 && html`<div class="recordings"><span class="rec-label">recordings:</span>${s.recordings.map((r, i) =>
            html`${recLink(s.date, r, `[${i + 1}] archive.org`)}${r.length !== undefined && r.length > 0 && html`<span class="rec-len">${formatDuration(r.length)}</span>`}${credits(r, false).value && html`<span class="rec-credit">${credits(r, false)}</span>`}`)}</div>`}
    </div>`;
}
