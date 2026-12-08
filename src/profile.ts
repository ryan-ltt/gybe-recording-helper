// Your profile: your shows, notes, votes and picks. An administrator can view
// anyone's (read-only) with ?as=USER_ID; the database's admin read policies
// are what expose other users' data, not the role check here.
import { defineActions, html, on, plural, setHtml, val } from './dom.ts';
import { countFlag, isPersonTab, personBody, type Person, type PersonTab } from './person.ts';
import { defineView, go, query } from './router.ts';
import { note } from './render.ts';
import { auth, db, toTrack, tracking, type Track } from './state.ts';
import { bulkImport } from './tracking.ts';

let tab: PersonTab = 'attended';
let cached: Person | null = null;
let everyone: { user_id: string; username: string }[] = [];

async function load(id: string): Promise<Person> {
    const own = auth.kind === 'user' && auth.user.id === id;
    const [profile, rows, votes, picks] = await Promise.all([
        db.from('profiles').select('username, created_at').eq('user_id', id).maybeSingle(),
        own ? null : db.from('show_tracking').select('*').eq('user_id', id),
        db.from('votes').select('song, show_date').eq('user_id', id),
        db.from('user_picks').select('show_date, rank, note').eq('user_id', id),
    ]);
    return {
        id, username: profile.data?.username ?? '', created_at: profile.data?.created_at ?? null,
        // your own tracking is the live map the rest of the site edits
        tracking: rows === null ? tracking : new Map<string, Track>((rows.data ?? []).map(r => [r.show_date, toTrack(r)])),
        votes: votes.data ?? [], picks: picks.data ?? [],
    };
}

defineView('profile', async (params, entered) => {
    if (auth.kind === 'anon') { setHtml('profileContent', html`<p class="not-logged-in">you need to be logged in to view your profile. <a href="#" ${on('click', 'openAuth')}>log in</a></p>`); return; }
    const me = auth.user.id;
    if (auth.isAdmin && everyone.length === 0) {
        const { data } = await db.from('profiles').select('user_id, username');
        everyone = (data ?? []).sort((a, b) => a.username.localeCompare(b.username, undefined, { sensitivity: 'base' }));
    }
    const as = params.get('as');
    const id = auth.isAdmin && as !== null && everyone.some(p => p.user_id === as) ? as : me;
    if (entered || cached?.id !== id) { setHtml('profileContent', note('loading…')); cached = await load(id); }
    render(cached, me);
});

function render(p: Person, me: string): void {
    const own = p.id === me, id = p.id;
    setHtml('profileContent', html`
        ${everyone.length > 0 && html`<div class="account-switcher">
            <label>view profile as <select ${on('change', 'profileAs')}>${everyone.map(u =>
                html`<option value="${u.user_id}" ${u.user_id === id && 'selected'}>${u.username}${u.user_id === me && ' (you)'}</option>`)}</select></label>
            ${!own && html`<span class="dim">read-only · <a href="#profile">back to mine</a></span>`}
        </div>`}
        <div class="profile-header"><h2>${p.username}</h2>${own && html`<a href="#settings">settings</a>`}</div>
        <div class="note">${plural(countFlag(p, 'attended'), 'show')} attended · ${plural(countFlag(p, 'listened'), 'recording')} listened</div>
        ${p.created_at !== null && html`<div class="member-since">member since ${p.created_at.slice(0, 10)}</div>`}
        ${own && bulkImport('profile:import')}
        ${personBody(p, { key: 'profile', tab, editable: own, action: 'profileTab' })}`);
}

export const profileActions = defineActions({
    profileTab: el => { const t = val(el).split('|')[1] ?? ''; if (isPersonTab(t)) tab = t; return go('profile', query('profile')); },
    profileAs: el => {
        const id = (el as HTMLSelectElement).value;
        return go('profile', new URLSearchParams(auth.kind === 'user' && id === auth.user.id ? {} : { as: id }));
    },
});
