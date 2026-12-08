// Tapers: one card per person credited with taping or mastering a recording.
// #tapers?name=… opens that taper's card. Tapers with a single recording and no
// linked account are hidden unless the switch is on (or a link points at one).
import { $, $input, compare, defineActions, defineLazy, flash, html, join, plural, refreshFold, remember, setHtml, toast, val, type Html } from './dom.ts';
import { defineView, setQuery } from './router.ts';
import { byYear, card, credits, recLink, showRow, subtabs, userLink } from './render.ts';
import { IN_MEMORIAM, isSoundcheck, shows, TAPER_ACCOUNTS, type Recording, type Show } from './state.ts';

type Role = 'taped' | 'mastered';
type Credit = { show: Show; rec: Recording; i: number };
type Taper = { name: string } & Record<Role, Credit[]>;

let all: Taper[] | null = null;
function tapers(): Taper[] {
    if (all) return all;
    const byName = new Map<string, Taper>();
    const add = (name: string, role: Role, c: Credit): void => {
        const t = byName.get(name) ?? { name, taped: [], mastered: [] };
        t[role].push(c);
        byName.set(name, t);
    };
    for (const show of shows) {
        show.recordings.forEach((rec, i) => {
            for (const n of rec.taper ?? []) add(n, 'taped', { show, rec, i });
            for (const n of rec.mastered_by ?? []) add(n, 'mastered', { show, rec, i });
        });
    }
    all = [...byName.values()];
    return all;
}

/** Taper names linked to a site username. */
export const tapersOf = (username: string): string[] =>
    Object.keys(TAPER_ACCOUNTS).filter(n => TAPER_ACCOUNTS[n]?.toLowerCase() === username.toLowerCase());

const oneOff = (t: Taper): boolean => t.taped.length + t.mastered.length <= 1 && TAPER_ACCOUNTS[t.name] === undefined;
const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' });
const ripTag = (name: string): Html => html`${IN_MEMORIAM.has(name) && html`<span class="rip-tag">RIP</span>`}`;
const tabs = new Map<string, Role>();   // taper → sub-tab shown
let opened = '';                        // the taper a link asked for, shown even if one-off

function render(): void {
    const filter = $input('tapersFilter').value.toLowerCase().trim();
    const showOneOff = $input('tapersOneOff').checked;
    const total = (t: Taper): number => t.taped.length + t.mastered.length;
    const list = [...tapers()].sort($input('tapersSort').value === 'name' ? (a, b) => byName(a.name, b.name)
        : (a, b) => compare(b.taped.length - a.taped.length, total(b) - total(a), byName(a.name, b.name)));
    const hidden = list.filter(oneOff).length;
    $('tapersOneOffCount').textContent = hidden > 0 ? ` (${hidden})` : '';
    const cards = list.filter(t => (showOneOff || !oneOff(t) || t.name === opened) && t.name.toLowerCase().includes(filter));
    setHtml('tapersList', cards.length === 0 ? html`<p class="note">no tapers.</p>` : html`${cards.map(t => {
        const account = TAPER_ACCOUNTS[t.name];
        return card({
            key: `taper:${t.name}`, lazy: 'taper',
            title: html`${t.name}${ripTag(t.name)}${account !== undefined && html`<span class="tag">account: ${userLink(account)}</span>`}`,
            meta: join([t.taped.length > 0 && `${t.taped.length} taped`, t.mastered.length > 0 && `${t.mastered.length} mastered`], ' · '),
        });
    })}`);
}

defineLazy('taper', {
    render: key => {
        const name = key.slice('taper:'.length);
        const t = tapers().find(x => x.name === name);
        if (!t) return html``;
        const role = tabs.get(name) ?? (t.taped.length > 0 ? 'taped' : 'mastered');
        const list = t[role];
        return html`${subtabs(`${name}|${role}`, (['taped', 'mastered'] as const).map(r => [`${name}|${r}`, `${r} (${t[r].length})`] as const), 'taperTab')}
            ${list.length === 0 ? html`<p class="note">no recordings ${role}.</p>` : byYear(list, c => c.show.date, {
                key: `${key}:${role}`, meta: (_, cs) => plural(cs.length, 'recording'),
                rows: cs => cs.map(({ show, rec, i }) => {
                    const source = rec.source !== undefined && rec.source !== 'unknown' && html`<span class="dim">source:</span> ${rec.source}`;
                    const songs = show.songs.filter(s => !isSoundcheck(s));
                    return showRow({
                        show, key: `${key}:${show.date}:${i}`, link: true, recs: recLink(show.date, rec, `[${i + 1}]`),
                        details: html`${join([credits(rec), source], html`<br>`)}${songs.length > 0 && html`<div class="taper-setlist">${join(songs, html`<br>`)}</div>`}`,
                    });
                }),
            })}
            ${TAPER_ACCOUNTS[name] === undefined && !IN_MEMORIAM.has(name) && html`<p class="taper-claim">is this you? if you have an account here, message <b>AyyCap</b> on discord to link your taper name to it.</p>`}`;
    },
    // the URL names the card last opened, so it can be shared
    onToggle: (key, open) => {
        const name = key.slice('taper:'.length);
        if (open) setQuery('tapers', new URLSearchParams({ name }));
        else if (opened === name) setQuery('tapers', null);
        if (open) opened = name;
    },
});

defineView('tapers', p => {
    $input('tapersOneOff').checked = localStorage.getItem('tapersShowOneOff') === '1';
    opened = p.get('name') ?? '';
    if (opened !== '') remember(`taper:${opened}`, true);
    render();
    if (opened === '') return;
    const el = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(`taper:${opened}`)}"]`);
    if (el) flash(el); else toast(`no recordings credited to ${opened}.`);
});

export const taperActions = defineActions({
    tapersRender: render,
    tapersOneOff: el => { localStorage.setItem('tapersShowOneOff', (el as HTMLInputElement).checked ? '1' : '0'); render(); },
    taperTab: el => {
        const [name = '', role] = val(el).split('|');
        tabs.set(name, role === 'mastered' ? 'mastered' : 'taped');
        refreshFold(el);
    },
});
