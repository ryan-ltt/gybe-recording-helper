// Best versions: community votes on the best performance of each song, with
// comments. #best-versions?song=moya opens one song.
import { $input, compare, defineActions, html, on, setHtml, show, toast, val, type Html } from './dom.ts';
import { matchesFilter, songGroups } from './finder.ts';
import { openAuth } from './header.ts';
import { defineView, go, query } from './router.ts';
import { lengthTag, note, recLink, showLink } from './render.ts';
import { normalizeSong } from './songs.ts';
import { auth, canon, db, showByDate, showIndex, shows } from './state.ts';

type Comment = { id: string; body: string; user_id: string; created_at: string | null };
type Version = { date: string; votes: number; submitter: string | null; comments: Comment[] };
type SongPage = { song: string; versions: Version[]; names: Map<string, string>; myVote: string | null };

let counts = new Map<string, number>();   // song → votes across all its versions
let pick: string | null = null;           // the show chosen in "add new favourite"
const userId = (): string | null => auth.kind === 'user' ? auth.user.id : null;

function songList(): Html {
    const f = $input('versionsFilter').value.toLowerCase().trim();
    const tag = (song: string): Html => html`<button class="song-tag" ${on('click', 'versionSong', song)}>${song}${(counts.get(song) ?? 0) > 0 && html` <span class="count">(${counts.get(song)})</span>`}</button>`;
    const groups = songGroups().map(g => ({ ...g, songs: g.songs.filter(s => (showIndex.get(s)?.length ?? 0) > 0 && matchesFilter(s, f)) })).filter(g => g.songs.length > 0);
    return groups.length === 0 ? html`<p class="no-results">no songs match.</p>`
        : html`${groups.map(g => html`<div class="album-section">${g.name !== '' && html`<div class="album-header">${g.name}${g.year !== null && html` <span class="dim year">(${g.year})</span>`}</div>`}<div class="song-grid">${g.songs.map(tag)}</div></div>`)}`;
}

async function load(song: string): Promise<SongPage> {
    const [scores, comments, votes] = await Promise.all([
        db.from('performance_scores').select('show_date, votes').eq('song', song),
        db.from('comments').select('id, show_date, body, user_id, created_at').eq('song', song).order('created_at'),
        db.from('votes').select('show_date, user_id').eq('song', song).order('created_at'),
    ]);
    const firstVoter = new Map<string, string>();   // the first vote for a show is its submitter
    for (const v of votes.data ?? []) if (!firstVoter.has(v.show_date)) firstVoter.set(v.show_date, v.user_id);
    const ids = [...new Set([...(comments.data ?? []).map(c => c.user_id), ...firstVoter.values()])];
    const profiles = ids.length > 0 ? (await db.from('profiles').select('user_id, username').in('user_id', ids)).data ?? [] : [];
    const versions = (scores.data ?? []).map(s => ({
        date: s.show_date ?? '', votes: Number(s.votes), submitter: firstVoter.get(s.show_date ?? '') ?? null,
        comments: (comments.data ?? []).filter(c => c.show_date === s.show_date),
    })).sort((a, b) => compare(b.votes - a.votes, b.date.localeCompare(a.date)));
    const me = userId();
    return { song, versions, names: new Map(profiles.map(p => [p.user_id, p.username])), myVote: (votes.data ?? []).find(v => v.user_id === me)?.show_date ?? null };
}

function version(p: SongPage, v: Version): Html {
    const s = showByDate.get(v.date), me = userId();
    const i = s ? s.songs.findIndex(raw => normalizeSong(raw) === p.song) : -1;
    const voted = p.myVote === v.date;
    const name = (id: string): string => p.names.get(id) ?? 'user';
    return html`<div class="version-block">
        <div class="version-card">
            <div class="version-info">
                <span class="version-date">${showLink(v.date)}</span><span class="dim">${s?.venue}</span>${lengthTag(s?.song_lengths?.[i])}
                ${s && s.recordings.length > 0 && html`<div class="small version-rec">recording: ${s.recordings.map((r, k) => html`${recLink(s.date, r, `[${k + 1}] archive.org`)} `)}</div>`}
                ${v.submitter !== null && html`<div class="dim small">submitted by ${name(v.submitter)}</div>`}
            </div>
            <div class="vote-area"><button class="vote-btn${voted ? ' voted' : ''}" ${on('click', 'vote', `${voted ? '-' : '+'}${v.date}`)}
                title="${voted ? 'remove vote' : me !== null ? 'vote for this version' : 'log in to vote'}">▲</button><span class="vote-count">${v.votes}</span></div>
        </div>
        ${comments(v, name, me)}
    </div>`;
}

function comments(v: Version, name: (id: string) => string, me: string | null): Html {
    return html`<div class="comments">${v.comments.map(c => html`<div class="comment"><span class="comment-author">${name(c.user_id)}</span><span class="comment-body">${c.body}</span>
        <span class="dim small">${c.created_at !== null && new Date(c.created_at).toLocaleDateString()}</span>${c.user_id === me && html`<button class="link-btn" ${on('click', 'commentDelete', c.id)}>delete</button>`}</div>`)}
        ${me !== null ? html`<div class="comment-input"><textarea placeholder="add a comment..."></textarea><button ${on('click', 'commentPost', v.date)}>post</button></div>`
            : html`<p class="small"><a href="#" ${on('click', 'openAuth')}>log in</a> to comment</p>`}</div>`;
}

function songPage(p: SongPage): Html {
    const chosen = pick === null ? undefined : showByDate.get(pick);
    return html`<div class="breadcrumb"><a href="#best-versions">← all songs</a></div><h2>${p.song}</h2>
        ${p.versions.map(v => version(p, v))}
        <button class="add-favourite" ${on('click', 'favouriteForm')}>+ add new favourite</button>
        <div class="add-favourite-form" hidden>${userId() === null ? note(html`<a href="#" ${on('click', 'openAuth')}>log in</a> to add a favourite.`) : html`
            ${p.myVote !== null && html`<div class="note small">you currently voted for ${p.myVote}. adding a new favourite will move your vote.</div>`}
            <div class="search-wrap"><input type="text" class="search-box" placeholder="search by date or venue..." autocomplete="off" ${on('input', 'favouriteSearch')} ${on('focusout', 'dropdownBlur')}><div class="dropdown" hidden></div></div>
            <div class="chosen">${chosen && html`<div class="seed-tag">${chosen.date} - ${chosen.venue}<button class="link-btn" ${on('click', 'favouritePick', '')}>×</button></div>`}</div>
            <button class="btn" ${on('click', 'favouriteSubmit')} ${pick === null && 'disabled'}>submit</button>`}</div>`;
}

let page: SongPage | null = null;
async function render(song: string | null): Promise<void> {
    show('versionsFilterRow', song === null);
    if (song === null) {
        const { data } = await db.from('performance_scores').select('song, votes');
        counts = new Map();
        for (const r of data ?? []) if (r.song !== null) counts.set(r.song, (counts.get(r.song) ?? 0) + Number(r.votes));
        setHtml('versionsContent', songList());
        return;
    }
    if (page?.song !== song) setHtml('versionsContent', html`<div class="breadcrumb"><a href="#best-versions">← all songs</a></div>${note('loading...')}`);
    page = await load(song);
    setHtml('versionsContent', songPage(page));
}
const current = (): string | null => query('best-versions').get('song');
defineView('best-versions', p => render(p.get('song')));

/** Vote for `date` (or remove your vote): moving a vote is delete + insert, and a failed insert puts the old one back. */
async function vote(song: string, date: string, add: boolean): Promise<boolean> {
    const me = userId();
    if (me === null) { openAuth(); return false; }
    const prior = (await db.from('votes').select('show_date').eq('user_id', me).eq('song', song).maybeSingle()).data;
    const del = await db.from('votes').delete().eq('user_id', me).eq('song', song);
    if (del.error) { toast(`couldn't update vote: ${del.error.message}`); return false; }
    const ins = add ? (await db.from('votes').insert({ user_id: me, song, show_date: date })).error : null;
    if (ins && prior) await db.from('votes').insert({ user_id: me, song, show_date: prior.show_date });
    if (ins) toast(`couldn't save vote: ${ins.message}`);
    await render(song);
    return ins === null;
}

export const versionActions = defineActions({
    versionsFilter: () => { setHtml('versionsContent', songList()); },
    versionSong: el => { pick = null; return go('best-versions', new URLSearchParams({ song: val(el) })); },
    vote: el => { const song = current(); return song === null ? undefined : vote(song, val(el).slice(1), val(el).startsWith('+')); },
    commentPost: async el => {
        const song = current(), me = userId(), ta = el.previousElementSibling as HTMLTextAreaElement;
        const body = ta.value.trim();
        if (song === null || me === null || body === '') return;
        ta.disabled = true;
        const { error } = await db.from('comments').insert({ user_id: me, song, show_date: val(el), body });
        if (error) { ta.disabled = false; toast(`couldn't post comment: ${error.message}`); return; }
        await render(song);
    },
    commentDelete: async el => {
        const song = current(), me = userId();
        if (song === null || me === null) return;
        const { error } = await db.from('comments').delete().eq('id', val(el)).eq('user_id', me);
        if (error) toast(`couldn't delete comment: ${error.message}`); else await render(song);
    },
    favouriteForm: el => { if (userId() === null) { openAuth(); return; } const f = el.nextElementSibling as HTMLElement; f.hidden = !f.hidden; },
    favouriteSearch: el => {
        const q = (el as HTMLInputElement).value.toLowerCase().trim(), song = current();
        const matches = q === '' || song === null ? [] : shows.filter((s, i) => (canon[i] ?? []).includes(song) && (s.date.includes(q) || s.venue.toLowerCase().includes(q))).slice(0, 30);
        const dd = el.nextElementSibling as HTMLElement;
        dd.innerHTML = html`${matches.map(s => html`<button class="dropdown-item" ${on('click', 'favouritePick', s.date)}>${s.date} - ${s.venue}</button>`)}`.value;
        dd.hidden = matches.length === 0;
    },
    favouritePick: el => {
        pick = val(el) === '' ? null : val(el);
        if (!page) return;
        setHtml('versionsContent', songPage(page));
        const form = document.querySelector<HTMLElement>('#versionsContent .add-favourite-form');
        if (form) form.hidden = false;   // keep it open through the re-render
    },
    favouriteSubmit: async el => {
        const song = current();
        if (song === null || pick === null) return;
        el.textContent = 'submitting...';
        (el as HTMLButtonElement).disabled = true;
        if (await vote(song, pick, true)) pick = null;
    },
});
