// Shows by year, with tracking and notes. #shows?show=DATE opens one show.
import { $input, compare, defineActions, flash, html, join, plural, remember, setHtml, toast, type Html } from './dom.ts';
import { defineView } from './router.ts';
import { card, clearFilter, credits, defineFiltered, recLink, setlist, showRow } from './render.ts';
import { auth, BEST, showByDate, shows, tracking, type Show } from './state.ts';
import { formatDuration } from './songs.ts';
import { bulkImport, noteBox, trackButtons } from './tracking.ts';

const TOGGLES = ['showsRecordings', 'showsSetlists', 'showsLineage'] as const;
type Toggle = (typeof TOGGLES)[number];
// the old names, so a reader's switches survive the rewrite
const STORED: Record<Toggle, string> = { showsRecordings: 'erasRecordingsOnly', showsSetlists: 'erasSetlistsOnly', showsLineage: 'erasShowLineage' };
const on_ = (t: Toggle): boolean => $input(t).checked;

const visible = (): Show[] => shows.filter(s => (!on_('showsRecordings') || s.recordings.length > 0) && (!on_('showsSetlists') || s.songs.length > 0));
const group = (key: string): Show[] => { const y = key.slice('shows:'.length); return visible().filter(s => y === 'all' || s.date.startsWith(y)); };

function lineage(s: Show): Html {
    const known = (v: string | undefined): string => v !== undefined && v !== 'unknown' ? v : '';
    const recs = s.recordings.map((r, i) => ({ r, i })).sort((a, b) => compare(
        Number(b.r.id === BEST[s.date]) - Number(a.r.id === BEST[s.date]),
        Number(known(b.r.source) + known(b.r.lineage) !== '') - Number(known(a.r.source) + known(a.r.lineage) !== '')));
    return html`<div class="lineage" data-click="">${recs.map(({ r }, n) => {
        const source = known(r.source), lin = known(r.lineage);
        const info = join([
            source !== '' && html`<span class="dim">source:</span> ${source}`,
            lin !== '' && (lin.length <= 80 || source === '') && html`<span class="dim">lineage:</span> ${lin}`,
            credits(r),
        ], html`<br>`);
        return html`<div class="lineage-row">${recLink(s.date, r, `[${n + 1}]`)}<span>${info.value === '' ? html`<span class="dim">unknown</span>` : info}</span></div>`;
    })}</div>`;
}

/** Notes for the flags the reader has set on a show, under its setlist. */
function notes(s: Show): Html {
    const t = tracking.get(s.date);
    if (auth.kind === 'anon' || !t) return html``;
    const cls = s.songs.length > 0 ? 'below' : '';
    return html`${t.attended && noteBox(s.date, 'attended_notes', 'attended note', { editable: true, cls })}
        ${t.listened && noteBox(s.date, 'listened_notes', 'listened note', { editable: true, cls: t.attended ? 'below' : cls })}`;
}

function row(s: Show, key: string): Html {
    const user = auth.kind === 'user';
    const lin = on_('showsLineage');
    return showRow({
        show: s, key: `${key}:${s.date}`, venue: s.length !== undefined && html`<span class="row-len">${formatDuration(s.length)}</span>`,
        ...(lin && { recs: html`` }),
        ...(user && { actions: trackButtons(s) }),
        ...(lin && s.recordings.length > 0 && { below: lineage(s) }),
        details: html`${s.songs.length > 0 && setlist(s)}${notes(s)}`,
    });
}

defineFiltered('shows', 'filter by date, city, venue...', (key, f) => {
    const list = group(key).filter(s => s.date.includes(f) || s.venue.toLowerCase().includes(f));
    return list.length === 0 ? html`<p class="note">no shows match.</p>` : html`${list.map(s => row(s, key))}`;
});

function render(): void {
    for (const t of TOGGLES) $input(t).checked = localStorage.getItem(STORED[t]) === '1';
    const tracked = (flag: 'attended' | 'listened', list: readonly Show[]): number => list.filter(s => tracking.get(s.date)?.[flag] === true).length;
    const recorded = shows.filter(s => s.recordings.length > 0);
    setHtml('showsTrack', auth.kind === 'anon' ? html`<p class="note dim">log in to track shows you've attended or listened to.</p>` : html`
        <div class="note">${tracked('attended', shows)} / ${shows.length} attended · ${tracked('listened', recorded)} / ${recorded.length} listened</div>
        ${bulkImport('shows:import')}`);
    const years = [...new Set(visible().map(s => s.date.slice(0, 4)))].sort();
    setHtml('showsList', html`${['all', ...years].map(y => card({ key: `shows:${y}`, title: y, meta: plural(group(`shows:${y}`).length, 'show'), lazy: 'shows' }))}`);
}

/** Open one show: its year, its setlist, scrolled to and flashed. */
function openShow(date: string): void {
    const s = showByDate.get(date);
    if (!s) { render(); toast(`no show on ${date} in the list.`); return; }
    const key = `shows:${date.slice(0, 4)}`;
    clearFilter(key);
    remember(key, true);
    remember(`${key}:${date}`, true);
    render();
    const el = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"] .show-row[data-date="${CSS.escape(date)}"]`);
    if (el) flash(el); else toast(`${date} is hidden by the recordings-only / setlists-only switches.`);
}

defineView('shows', params => {
    const date = params.get('show');
    if (date !== null && date !== '') openShow(date); else render();
});

export const showsActions = defineActions({
    showsToggle: el => { localStorage.setItem(STORED[el.id as Toggle], (el as HTMLInputElement).checked ? '1' : '0'); render(); },
});
