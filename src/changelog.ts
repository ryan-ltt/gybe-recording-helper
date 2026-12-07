// The changelog: what the daily update added or removed, newest first.
import { html, setHtml, type Html } from './dom.ts';
import { defineView } from './router.ts';
import { note, showLink } from './render.ts';

/** `note` follows the venue on the same line; `detail` goes on the next. */
type Item = { date: string; venue?: string | undefined; note?: string | undefined; detail?: string | undefined };
type Entry = {
    timestamp: string;
    new_shows?: { date: string; venue?: string }[];
    resolved_shows?: { date: string; venue?: string }[];
    announced_shows?: { date: string; venue?: string; note?: string }[];
    new_recordings?: { show_date: string; venue?: string; id: string; title?: string }[];
    removed_recordings?: { date: string; venue?: string; id: string }[];
};

function sections(e: Entry): [label: string, items: Item[]][] {
    return [
        ['new shows', [...(e.new_shows ?? []), ...(e.resolved_shows ?? [])]],
        ['announced shows', e.announced_shows ?? []],
        ['new recordings', (e.new_recordings ?? []).map(r => ({ date: r.show_date, venue: r.venue, detail: r.title === undefined ? r.id : `${r.id} — ${r.title}` }))],
        ['removed recordings', (e.removed_recordings ?? []).map(r => ({ ...r, detail: `${r.id} (removed — 404)` }))],
    ];
}

function entry(e: Entry): Html {
    const parts = sections(e).filter(([, items]) => items.length > 0);
    return parts.length === 0 ? html`` : html`<div class="changelog-card"><div class="card-timestamp">${e.timestamp}</div>
        ${parts.map(([label, items]) => html`<div class="changelog-section"><div class="section-label">${label}</div><ul>${items.map(i =>
            html`<li><span class="item-date">${showLink(i.date)}</span><span class="item-venue">${i.venue}</span>${i.note !== undefined && html` <span class="item-id">(${i.note})</span>`}${i.detail !== undefined && html`<br><span class="item-id">${i.detail}</span>`}</li>`)}</ul></div>`)}</div>`;
}

let loaded = false;
defineView('changelog', async () => {
    if (loaded) return;
    const res = await fetch('changelog.json');
    const entries = res.ok ? await res.json() as Entry[] : [];
    loaded = res.ok;
    setHtml('changelogList', entries.length === 0 ? note('no changelog available yet.') : html`${entries.toReversed().map(entry)}`);
});
