// One person's shows, votes and picks: the body of a card on the users tab and
// the whole of the profile view, which is the same thing editable.
import type { ActionName } from './actions.ts';
import { compare, defineActions, fold, html, on, plural, val, type Html } from './dom.ts';
import { refresh } from './router.ts';
import { byYear, note, recLinks, setlist, showLink, showRow, subtabs } from './render.ts';
import { normalizeSong } from './songs.ts';
import { plainDate, recordedByYear, showByDate, shows, type Show, type Track, type TrackFlag } from './state.ts';
import { noteBox } from './tracking.ts';

export type Vote = { song: string; show_date: string };
export type Pick = { show_date: string; rank: number; note: string | null };
export type Person = { id: string; username: string; created_at: string | null; tracking: ReadonlyMap<string, Track>; votes: Vote[]; picks: Pick[] };
export type PersonTab = TrackFlag | 'votes' | 'picks';
export const PERSON_TABS: readonly PersonTab[] = ['attended', 'listened', 'votes', 'picks'];
export const isPersonTab = (s: string): s is PersonTab => (PERSON_TABS as readonly string[]).includes(s);

export const countFlag = (p: Person, flag: TrackFlag): number => [...p.tracking.values()].filter(t => t[flag]).length;
const tracked = (p: Person, flag: TrackFlag): Show[] =>
    [...p.tracking].filter(([, t]) => t[flag]).flatMap(([d]) => showByDate.get(d) ?? []).sort((a, b) => a.date.localeCompare(b.date));

type Options = { key: string; tab: PersonTab; editable: boolean; action: ActionName };

/** The sub-tabs and the list under the one chosen. `action` receives "key|tab". */
export function personBody(p: Person, o: Options): Html {
    const count: Record<PersonTab, number> = { attended: countFlag(p, 'attended'), listened: countFlag(p, 'listened'), votes: p.votes.length, picks: p.picks.length };
    return html`${subtabs(`${o.key}|${o.tab}`, PERSON_TABS.map(t => [`${o.key}|${t}`, `${t} (${count[t]})`] as const), o.action)}
        ${o.tab === 'votes' ? votes(p, o) : o.tab === 'picks' ? picks(p) : html`${songStats(p, o.tab, o.key)}${showList(p, o.tab, o)}`}`;
}

function showList(p: Person, flag: TrackFlag, o: Options): Html {
    const list = tracked(p, flag);
    if (list.length === 0) return o.editable ? note(html`no shows marked as ${flag} yet. <a href="#shows">head to the shows tab</a> to track shows.`) : note(`no shows marked as ${flag}.`);
    const field = flag === 'attended' ? 'attended_notes' : 'listened_notes';
    const total = (year: string): number | null => flag === 'listened' ? recordedByYear.get(year) ?? 0 : null;
    return byYear(list, s => s.date, {
        key: `${o.key}:${flag}`,
        meta: (year, ss) => { const t = total(year); return t === null ? plural(ss.length, 'show') : `${ss.length} / ${plural(t, 'show')}`; },
        complete: (year, ss) => { const t = total(year); return t !== null && t > 0 && ss.length === t; },
        rows: ss => ss.map(s => {
            const text = p.tracking.get(s.date)?.[field] ?? '';
            return showRow({
                show: s, key: `${o.key}:${flag}:${s.date}`, link: true,
                venue: text !== '' && html` <span class="dim note-mark" title="${o.editable ? 'you have' : 'user has'} left a note for this show">[n]</span>`,
                details: html`${noteBox(s.date, field, 'note', { editable: o.editable, text, cls: s.songs.length > 0 ? 'above' : '' })}${s.songs.length > 0 && setlist(s)}`,
            });
        }),
    });
}

function votes(p: Person, o: Options): Html {
    if (p.votes.length === 0) return o.editable ? note(html`no votes yet. <a href="#best-versions">head to the best versions tab</a> to vote on performances.`) : note('no votes yet.');
    return byYear(p.votes, v => v.show_date, {
        key: `${o.key}:votes`, meta: (_, vs) => plural(vs.length, 'vote'),
        rows: vs => [...vs].sort((a, b) => a.song.localeCompare(b.song)).map(v => {
            const venue = showByDate.get(v.show_date)?.venue;
            return html`<div class="show-row"><span class="row-date">${showLink(v.show_date, plainDate(v.show_date))}</span><span class="row-venue">${v.song}${venue !== undefined && html` <span class="dim small">— ${venue}</span>`}</span></div>`;
        }),
    });
}

function picks(p: Person): Html {
    if (p.picks.length === 0) return note('no picks yet.');
    return html`<ol class="pick-list">${[...p.picks].sort((a, b) => a.rank - b.rank).map((pick, i) => {
        const show = showByDate.get(pick.show_date);
        return html`<li><span class="dim rank">${i + 1}.</span> <strong>${showLink(pick.show_date)}</strong>${show && html` <span class="dim">— ${show.venue}</span><div class="recordings indent">${recLinks(show)}</div>`}
            ${pick.note !== null && pick.note !== '' && html`<div class="dim indent small">${pick.note}</div>`}</li>`;
    })}</ol>`;
}

// ─── Song stats ────────────────────────────────────────────────────────────
// How often each song appears across the person's attended or listened shows
// (twice in one night counts twice), or the songs played live they never caught.
let unseen = false;
let livePlays: Map<string, number> | null = null;
const tally = (ss: readonly Show[]): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const s of ss) for (const raw of s.songs) { const c = normalizeSong(raw); if (c !== null) counts.set(c, (counts.get(c) ?? 0) + 1); }
    return counts;
};
const ranked = (m: ReadonlyMap<string, number>): [string, number][] => [...m].sort((a, b) => compare(b[1] - a[1], a[0].localeCompare(b[0])));

function songStats(p: Person, flag: TrackFlag, key: string): Html {
    const ss = tracked(p, flag);
    const counts = tally(ss);
    if (counts.size === 0) return html``;
    livePlays ??= tally(shows);
    const label = flag === 'attended' ? 'seen' : 'heard';
    const seenRows = ranked(counts), unseenRows = ranked(new Map([...livePlays].filter(([s]) => !counts.has(s))));
    const rows = unseen ? unseenRows : seenRows;
    const max = rows[0]?.[1] ?? 1;
    return fold({
        key: `${key}:songstats`, cls: 'card',
        head: html`<div class="card-title">song stats</div>`, side: html`<div class="fold-meta">${plural(seenRows.length, 'song')} ${label} across ${plural(ss.length, 'show')}</div>`,
        body: html`
            <div class="minitabs stats-tabs">${([[false, `${label} (${seenRows.length})`], [true, `never ${label} (${unseenRows.length})`]] as const).map(([v, text]) =>
                html`<button class="${unseen === v ? 'active' : ''}" ${on('click', 'songStatsUnseen', String(v))}>${text}</button>`)}</div>
            ${unseen && unseenRows.length > 0 && html`<div class="dim stat-hint">count = times played live overall</div>`}
            ${rows.length === 0 ? html`<div class="stat-row dim">every song played live has been ${label}.</div>` : rows.map(([song, n]) => html`<div class="stat-row">
                <span class="stat-name">${song}</span><span class="stat-bar"><span style="width:${(n / max) * 100}%"></span></span><span class="stat-count" title="${unseen ? `played live ${plural(n, 'time')}` : ''}">${n}x</span></div>`)}
            ${rows.length > 0 && html`<div><button class="btn-secondary copy-btn" ${on('click', 'copyStats', rows.map(([s, n]) => `${s} ${n}x`).join('\n'))}>copy</button></div>`}`,
    });
}

export const personActions = defineActions({
    songStatsUnseen: el => { unseen = val(el) === 'true'; return refresh(); },
    copyStats: async el => {
        const ok = await navigator.clipboard.writeText(val(el)).then(() => true, () => false);
        el.textContent = ok ? 'copied' : 'copy failed';
        setTimeout(() => { el.textContent = 'copy'; }, 1500);
    },
});
