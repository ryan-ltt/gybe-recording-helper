// Related bands: each band's setlists (from setlist.fm) and recordings, by year.
// #bands?band=SLUG picks one; the last one picked is remembered.
import { $, $input, defineActions, html, plural, setHtml } from './dom.ts';
import { defineView, go, setQuery } from './router.ts';
import { card, defineFiltered, note, showRow } from './render.ts';
import type { Show } from './state.ts';
import bandsJson from '../bands.json' with { type: 'json' };

type Band = { slug: string; name: string; data_file: string };
const BANDS: readonly Band[] = bandsJson.bands;
let band: { slug: string; shows: readonly Show[] } | null = null;

const visible = (): Show[] => (band?.shows ?? []).filter(s => s.setlist_pending !== true
    && (!$input('bandsRecordings').checked || s.recordings.length > 0) && (!$input('bandsSetlists').checked || s.songs.length > 0));
const group = (key: string): Show[] => { const y = key.split(':')[2] ?? 'all'; return visible().filter(s => y === 'all' || s.date.startsWith(y)); };

defineFiltered('bands', 'filter by date, venue...', (key, f) => {
    const list = group(key).filter(s => s.date.includes(f) || s.venue.toLowerCase().includes(f));
    return list.length === 0 ? note('no shows match.') : html`${list.map((s, i) => showRow({
        show: s, key: `${key}:${i}`,
        ...(s.setlistfm_url !== undefined && { venue: html` <a class="dim small" href="${s.setlistfm_url}" target="_blank" rel="noopener" data-click="">setlist.fm</a>` }),
    }))}`;
});

function render(): void {
    if (!band) return;
    const slug = band.slug, years = [...new Set(visible().map(s => s.date.slice(0, 4)))].sort();
    setHtml('bandsList', years.length === 0 ? note('no shows match.')
        : html`${['all', ...years].map(y => card({ key: `bands:${slug}:${y}`, title: y, meta: plural(group(`bands:${slug}:${y}`).length, 'show'), lazy: 'bands' }))}`);
}

async function load(b: Band): Promise<void> {
    setHtml('bandsList', note('loading...'));
    const [data, updated] = await Promise.all([
        fetch(b.data_file).then(r => r.ok ? r.json() as Promise<Show[]> : null),
        fetch(`.${b.slug}-last-update`).then(r => r.ok ? r.text() : '').catch(() => ''),
    ]);
    $('bandsLastUpdated').textContent = updated.trim() === '' ? '' : `updated ${updated.trim()}`;
    band = data === null ? null : { slug: b.slug, shows: data };
    if (data === null) setHtml('bandsList', note(`could not load ${b.data_file}`));
}

defineView('bands', async params => {
    const picker = $('bandPicker') as HTMLSelectElement;
    if (picker.options.length === 0) setHtml(picker, html`${BANDS.map(b => html`<option value="${b.slug}">${b.name}</option>`)}`);
    const find = (slug: string | null): Band | undefined => BANDS.find(b => b.slug === slug);
    const b = find(params.get('band')) ?? find(localStorage.getItem('lastBand')) ?? BANDS[0];
    if (!b) return;
    picker.value = b.slug;
    localStorage.setItem('lastBand', b.slug);
    if (band?.slug !== b.slug) await load(b);
    setQuery('bands', new URLSearchParams({ band: b.slug }));
    render();
});

export const bandsActions = defineActions({
    bandPick: el => go('bands', new URLSearchParams({ band: (el as HTMLSelectElement).value })),
    bandsRender: render,
});
