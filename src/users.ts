// Users who made their profile public: one card each. #users?user=name opens one.
import { $input, defineActions, defineLazy, flash, html, join, on, refreshFold, remember, setHtml, show, toast, val } from './dom.ts';
import { isPersonTab, personBody, countFlag, type Person, type PersonTab } from './person.ts';
import { defineView } from './router.ts';
import { card, note, taperLink } from './render.ts';
import { auth, db, toTrack, type Track } from './state.ts';
import { tapersOf } from './tapers.ts';

type Loaded = { kind: 'loaded'; people: Person[] } | { kind: 'error'; message: string };
let loaded: Loaded = { kind: 'loaded', people: [] };
// The load in progress. On page load the view runs twice (on its own, then again when a saved login is restored),
// and the second run must wait for the first's list, not read the empty one.
let loading: Promise<Loaded> | null = null;
const tabs = new Map<string, PersonTab>();

async function load(): Promise<Loaded> {
    const { data: profiles, error } = await db.from('profiles').select('user_id, username, created_at').eq('is_public', true).order('created_at');
    if (error) return { kind: 'error', message: error.message };
    const ids = profiles.map(p => p.user_id);
    const tracking = new Map<string, Map<string, Track>>();
    for (let from = 0; ; from += 1000) {   // the API returns at most 1000 rows a request
        const { data } = await db.from('show_tracking').select('*').in('user_id', ids).range(from, from + 999);
        for (const r of data ?? []) tracking.set(r.user_id, (tracking.get(r.user_id) ?? new Map<string, Track>()).set(r.show_date, toTrack(r)));
        if (!data || data.length < 1000) break;
    }
    const [votes, picks] = await Promise.all([
        db.from('votes').select('user_id, song, show_date').in('user_id', ids),
        db.from('user_picks').select('user_id, show_date, rank, note').in('user_id', ids),
    ]);
    return { kind: 'loaded', people: profiles.map(p => ({
        id: p.user_id, username: p.username, created_at: p.created_at, tracking: tracking.get(p.user_id) ?? new Map<string, Track>(),
        votes: (votes.data ?? []).filter(v => v.user_id === p.user_id), picks: (picks.data ?? []).filter(x => x.user_id === p.user_id),
    })) };
}

let people: Person[] = [];

function render(state: Loaded): void {
    const me = auth.kind === 'user' ? auth.user.id : null;
    const isPublic = people.some(p => p.id === me);
    setHtml('usersPublicNote', auth.kind === 'anon' ? html`<a href="#" ${on('click', 'openAuth')}>log in</a> to make your profile public.`
        : isPublic || state.kind === 'error' ? html`` : html`<a href="#settings?section=privacy">click here to make your profile public.</a>`);
    show('usersControls', state.kind === 'loaded' && people.length > 0);
    if (state.kind === 'error') { setHtml('usersList', note(`error loading users: ${state.message}`)); return; }
    if (people.length === 0) { setHtml('usersList', note('no public profiles yet.')); return; }
    const filter = $input('usersFilter').value.toLowerCase().trim();
    const sort = $input('usersSort').value;
    const by = (p: Person): number => sort === 'attended' ? countFlag(p, 'attended') : sort === 'listened' ? countFlag(p, 'listened') : 0;
    const list = people.filter(p => p.username.toLowerCase().includes(filter)).sort((a, b) => by(b) - by(a));   // stable: signup order
    setHtml('usersList', list.length === 0 ? note('no matching users.') : html`${list.map(p => {
        const tapers = tapersOf(p.username);
        return card({
            key: `user:${p.id}`, lazy: 'user',
            title: html`${p.username}${tapers.length > 0 && html`<span class="tag">taper: ${join(tapers.map(taperLink), ', ')}</span>`}`,
            meta: `${countFlag(p, 'attended')} attended · ${countFlag(p, 'listened')} listened`,
        });
    })}`);
}

defineLazy('user', { render: key => {
    const p = people.find(x => `user:${x.id}` === key);
    if (!p) return html``;
    return html`${personBody(p, { key, tab: tabs.get(key) ?? 'attended', editable: false, action: 'userTab' })}
        ${p.created_at !== null && html`<p class="member-since">member since ${p.created_at.slice(0, 10)}</p>`}`;
} });

// reloaded whenever the tab is opened, so a privacy change shows at once
defineView('users', async (params, entered) => {
    if (entered) { setHtml('usersList', note('loading...')); loading = load(); }
    if (loading) { const pending = loading; loaded = await pending; if (loading === pending) loading = null; }
    const state = loaded;
    people = state.kind === 'loaded' ? state.people : [];
    const name = params.get('user')?.toLowerCase();
    const target = people.find(p => p.username.toLowerCase() === name);
    if (target) remember(`user:${target.id}`, true);
    render(state);
    if (name === undefined || name === '') return;
    const el = target && document.querySelector<HTMLElement>(`[data-key="user:${target.id}"]`);
    if (el) flash(el); else toast(`${params.get('user') ?? ''}'s profile isn't public.`);
});

export const userActions = defineActions({
    usersRender: () => { render(loaded); },
    userTab: el => {
        const [key = '', tab = ''] = val(el).split('|');
        if (isPersonTab(tab)) tabs.set(key, tab);
        refreshFold(el);
    },
});
