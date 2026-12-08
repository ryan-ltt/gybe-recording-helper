// Picks: each user's ranked list of up to ten shows worth hearing, plus the
// community's most picked. Your own list is edited as a draft and saved at once.
import { $, compare, defineActions, defineLazy, html, on, plural, setHtml, show, sortable, toast, touch, val, type Html } from './dom.ts';
import { defineView, refresh } from './router.ts';
import { card, note, recLinks, showLink } from './render.ts';
import { auth, db, showByDate, shows } from './state.ts';
import type { Pick } from './person.ts';

type Lister = { id: string; username: string; picks: Pick[] };
const MAX = 10;
let listers: Lister[] = [];
let draft: Pick[] = [];
let saved: Pick[] = [];
// Whose picks were loaded (undefined: none yet). Your own list is the draft you save, so a load made before your
// saved login was restored must be redone: saving its empty draft would delete your picks.
let loadedFor: string | null | undefined;
const me = (): string | null => auth.kind === 'user' ? auth.user.id : null;

async function load(): Promise<void> {
    const { data: profiles } = await db.from('profiles').select('user_id, username').eq('is_public', true);
    const names = new Map((profiles ?? []).map(p => [p.user_id, p.username]));
    const id = me();
    // your own picks show whatever your privacy setting
    if (id !== null && auth.kind === 'user') names.set(id, auth.username);
    const { data } = await db.from('user_picks').select('user_id, show_date, rank, note').in('user_id', [...names.keys()]).order('rank');
    if (id !== me()) return;   // logged in or out meanwhile: the load for the new login wins
    const by = new Map<string, Pick[]>();
    for (const r of data ?? []) by.set(r.user_id, [...(by.get(r.user_id) ?? []), r]);
    if (id !== null) by.set(id, by.get(id) ?? []);   // your card even when empty
    listers = [...by].map(([uid, picks]) => ({ id: uid, username: names.get(uid) ?? uid, picks }))
        .sort((a, b) => compare(Number(b.id === id) - Number(a.id === id), a.username.localeCompare(b.username)));
    saved = listers.find(l => l.id === id)?.picks ?? [];
    draft = saved.map(p => ({ ...p }));
    loadedFor = id;
}

/** Shows ranked by how often and how high they're picked. */
function topShows(): Html {
    const stats = new Map<string, { n: number; ranks: number }>();
    for (const p of listers.flatMap(l => l.picks)) {
        const s = stats.get(p.show_date) ?? { n: 0, ranks: 0 };
        stats.set(p.show_date, { n: s.n + 1, ranks: s.ranks + p.rank });
    }
    const top = [...stats].map(([date, s]) => ({ date, n: s.n, avg: s.ranks / s.n })).sort((a, b) => b.n * (15 - b.avg) - a.n * (15 - a.avg)).slice(0, 10);
    if (top.length === 0) return html``;
    return card({
        key: 'picks:top', open: true, cls: 'picks-top', title: html`<i>most picked shows</i> <span class="dim small">community</span>`, meta: `top ${top.length}`,
        body: html`<ol class="pick-list">${top.map((t, i) => {
            const s = showByDate.get(t.date);
            return html`<li><span class="dim rank">${i + 1}.</span> <strong>${showLink(t.date)}</strong>${s && html` <span class="dim">- ${s.venue}</span>`}
                <span class="dim small">(${plural(t.n, 'pick')}, avg #${Number.isInteger(t.avg) ? t.avg : t.avg.toFixed(1)})</span>${s && html`<div class="recordings indent">${recLinks(s)}</div>`}</li>`;
        })}</ol>`,
    });
}

const dirty = (p: Pick, i: number): boolean => { const s = saved.find(x => x.show_date === p.show_date); return s?.rank !== i + 1 || s.note !== p.note; };

function pickRow(p: Pick, i: number, mine: boolean): Html {
    const s = showByDate.get(p.show_date);
    return html`<li ${mine && html`draggable="true" data-idx="${i}"`} class="${mine ? 'mine' : ''}">
        <span class="dim rank">${i + 1}.</span> <strong>${showLink(p.show_date)}</strong>${s && html` <span class="dim">- ${s.venue}</span>`}
        ${mine && html`<span class="unsaved" ${!dirty(p, i) && 'hidden'}>unsaved</span>`}
        ${s && html`<div class="recordings indent">${recLinks(s)}</div>`}
        ${mine ? html`<textarea class="pick-note" rows="1" placeholder="add a note..." ${on('input', 'pickNote', p.show_date)}>${p.note ?? ''}</textarea>
            <button class="header-btn remove" ${on('click', 'pickRemove', p.show_date)}>✕</button>`
            : p.note !== null && p.note !== '' && html`<div class="dim indent small">${p.note}</div>`}
    </li>`;
}

defineLazy('picks', { render: key => {
    const l = listers.find(x => `picks:${x.id}` === key);
    if (!l) return html``;
    const mine = l.id === me(), list = mine ? draft : l.picks;
    return html`${list.length === 0 ? note('no picks yet.') : html`<ol class="pick-list">${list.map((p, i) => pickRow(p, i, mine))}</ol>${mine && note(touch() ? 'press and hold, then drag to reorder' : 'drag to reorder')}`}
        ${mine && html`<div class="pick-add">
            ${list.length < MAX ? html`<div class="search-wrap"><input type="text" class="search-box" placeholder="search for a show to add..." autocomplete="off" ${on('input', 'pickSearch')}><div class="dropdown" hidden></div></div>`
                : note(`${MAX}/${MAX} picks, remove one to add another.`)}
            <button class="btn" ${on('click', 'pickSave')}>save order</button></div>`}`;
} });

let wired = false;
defineView('picks', async (_, entered) => {
    if (!wired) { wired = true; sortable($('picksList'), (from, to) => { const [m] = draft.splice(from, 1); if (m) draft.splice(to, 0, m); rerender(); }); }
    show('picksLoginNote', auth.kind === 'anon');
    if (entered || loadedFor !== me()) { setHtml('picksList', note('loading...')); await load(); }
    setHtml('picksTop', topShows());
    setHtml('picksList', listers.length === 0 ? note('no picks yet.') : html`${listers.map(l => card({
        key: `picks:${l.id}`, lazy: 'picks', meta: plural(l.id === me() ? draft.length : l.picks.length, 'pick'),
        title: html`${l.username}${l.id === me() && html` <span class="small">(yours)</span>`}`,
    }))}`);
});
const rerender = (): void => { void refresh(); };

type Row = { user_id: string; show_date: string; rank: number; note: string | null };
/** Replace your picks with `rows`: delete-all then insert, putting the old ones back if the insert fails. */
async function replace(id: string, rows: Row[]): Promise<string | null> {
    const before = await db.from('user_picks').select('user_id, show_date, rank, note').eq('user_id', id);
    const failed = before.error ?? (await db.from('user_picks').delete().eq('user_id', id)).error;
    if (failed) return failed.message;
    const inserted = rows.length > 0 ? (await db.from('user_picks').insert(rows)).error : null;
    if (!inserted) return null;
    const old = before.data ?? [];
    const restored = old.length > 0 ? (await db.from('user_picks').insert(old)).error : null;
    return `${inserted.message}${restored ? '. restoring your previous picks also failed, so your unsaved list is still shown below; try again.' : '. your previous picks were kept.'}`;
}

async function save(btn: HTMLElement): Promise<void> {
    const id = me();
    if (id === null) return;
    btn.textContent = 'saving...';
    const rows = draft.map((p, i) => ({ user_id: id, show_date: p.show_date, rank: i + 1, note: p.note === '' ? null : p.note }));
    const error = await replace(id, rows);
    if (error !== null) { toast(`couldn't save picks: ${error}`); btn.textContent = 'save order'; return; }
    saved = rows.map(r => ({ show_date: r.show_date, rank: r.rank, note: r.note }));
    draft = saved.map(p => ({ ...p }));
    const l = listers.find(x => x.id === id);
    if (l) l.picks = saved;
    rerender();
    const b = document.querySelector<HTMLButtonElement>(`[data-key="picks:${id}"] .pick-add .btn`);
    if (b) { b.textContent = 'saved!'; b.disabled = true; setTimeout(() => { b.textContent = 'save order'; b.disabled = false; }, 1500); }
}

export const picksActions = defineActions({
    pickSearch: el => {
        const q = (el as HTMLInputElement).value.toLowerCase();
        const have = new Set(draft.map(p => p.show_date));
        const matches = q === '' ? [] : shows.filter(s => !have.has(s.date) && (s.date.includes(q) || s.venue.toLowerCase().includes(q))).slice(0, 8);
        const dd = el.nextElementSibling as HTMLElement;
        dd.innerHTML = html`${matches.map(s => html`<button class="dropdown-item" ${on('click', 'pickAdd', s.date)}>${s.date} - ${s.venue}</button>`)}`.value;
        dd.hidden = matches.length === 0;
    },
    pickAdd: el => {
        if (draft.length < MAX && !draft.some(p => p.show_date === val(el))) draft.push({ show_date: val(el), rank: draft.length + 1, note: null });
        rerender();
    },
    pickRemove: el => { draft = draft.filter(p => p.show_date !== val(el)); rerender(); },
    pickNote: el => {
        const i = draft.findIndex(p => p.show_date === val(el)), p = draft[i];
        if (!p) return;
        p.note = (el as HTMLTextAreaElement).value || null;
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight}px`;
        const badge = el.closest('li')?.querySelector<HTMLElement>('.unsaved');
        if (badge) badge.hidden = !dirty(p, i);
    },
    pickSave: save,
});
