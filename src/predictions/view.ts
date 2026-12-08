// The predictions tab: the board of markets per upcoming show, settled results,
// the bet dialog, the leaderboard and anyone's bets.
import { $, $input, defineActions, defineLazy, fold, html, join, on, plural, remember, setHtml, show, val, type Html, type Part } from '../dom.ts';
import { openAuth } from '../header.ts';
import { defineView } from '../router.ts';
import { card, note } from '../render.ts';
import { auth, db, showByDate } from '../state.ts';
import {
    betMultiple, formatCoins, formatMultiple, formatParlay, formatPct, LONGSHOT_CAP, marketClosed, parseMarket,
    payoutMultiple, prices, quote, round2, settle, type Bet, type Market, type Payout,
} from './model.ts';

type Board = { markets: Market[]; bets: Bet[]; names: Map<string, string>; balance: number | null; balances: { user_id: string; balance: number }[] };
type Load = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; board: Board };
type BetState = { kind: 'open' } | { kind: 'awaiting' } | { kind: 'won'; ret: number } | { kind: 'lost' } | { kind: 'void' } | { kind: 'unknown' };

let load: Load = { kind: 'loading' };
// Whose board `load` is (undefined: none yet). The board includes your balance, so it reloads when you log in or
// out; that includes the saved login being restored just after the page loads, while the first load is running.
let loadedFor: string | null | undefined;
let betsUser: string | null = null;    // whose bets the card shows
let pending: { market: Market; outcome: string } | null = null;
const me = (): string | null => auth.kind === 'user' ? auth.user.id : null;
const sumStakes = (bets: readonly Bet[]): number => bets.reduce((t, b) => t + b.stake, 0);

async function fetchBoard(): Promise<Load> {
    const [m, b, p, bal] = await Promise.all([
        db.from('pred_markets').select('*').order('show_date'),
        db.from('pred_bets').select('market_id, user_id, outcome, stake, prior_at_bet'),
        db.from('profiles').select('user_id, username'),
        // no row limit: the leaderboard is everyone who has ever bet, down to 0g
        db.from('pred_balances').select('user_id, balance').order('balance', { ascending: false }),
    ]);
    // an empty board and a failed query look alike, so say which happened
    if (m.error) return { kind: 'error', message: m.error.message };
    const balance = me() === null ? null : await db.rpc('ensure_balance').then(r => r.error ? null : r.data);
    return { kind: 'ready', board: {
        markets: m.data.map(parseMarket).filter(x => x !== null), bets: b.data ?? [],
        names: new Map((p.data ?? []).map(x => [x.user_id, x.username])), balance, balances: bal.data ?? [],
    } };
}

const title = (m: Market): string => {
    switch (m.kind) {
        case 'slot': return `song ${m.slot + 1}`;
        case 'closer': return 'closer';
        case 'debut': return 'any live debut';
        case 'rare': return m.subject;
    }
};
const betsOn = (b: Board, m: Market): Bet[] => b.bets.filter(x => x.market_id === m.id);
const settledShow = (list: readonly Market[]): boolean => list.every(m => m.status === 'resolved' || m.status === 'void');
const payouts = (b: Board, m: Market): Payout[] =>
    m.status === 'void' ? settle(m.prior, betsOn(b, m), { kind: 'void' })
    : m.status === 'resolved' && m.resolved_outcome !== null ? settle(m.prior, betsOn(b, m), { kind: 'outcome', outcome: m.resolved_outcome }) : [];
const signed = (n: number): string => { const v = round2(n); return `${v > 0 ? '+' : v < 0 ? '−' : '±'}${formatCoins(Math.abs(v))}g`; };
const plClass = (n: number): string => round2(n) > 0 ? 'pred-pos' : round2(n) < 0 ? 'pred-neg' : '';
const nameLink = (b: Board, u: string): Html => html`<button class="link-btn" ${on('click', 'predUser', u)}>${b.names.get(u)}${u === me() && ' (you)'}</button>`;

// ─── Board ─────────────────────────────────────────────────────────────────
function marketBlock(b: Board, m: Market): Html {
    const bets = betsOn(b, m), p = prices(m.prior, bets), locked = m.status !== 'open' || marketClosed(m);
    const pool = new Map<string, number>();
    for (const x of bets) pool.set(x.outcome, (pool.get(x.outcome) ?? 0) + x.stake);
    const mine = bets.filter(x => x.user_id === me());
    return html`<div class="pred-market">
        <div class="pred-market-head"><span class="pred-kind">${m.kind}</span><span class="pred-title">${title(m)}</span>
            ${m.status === 'resolved' && html`<span class="pred-resolved">resolved: ${m.resolved_outcome}</span>`}${m.status === 'void' && html`<span class="pred-resolved">void — refunded</span>`}
            <span class="pred-total">${bets.length > 0 ? `${formatCoins(sumStakes(bets))}g staked` : 'no bets yet'}</span></div>
        ${Object.entries(p).sort((x, y) => y[1] - x[1]).map(([outcome, price]) => {
            const held = mine.filter(x => x.outcome === outcome), stake = sumStakes(held);
            const ret = round2(held.reduce((t, x) => t + x.stake * (betMultiple(x) ?? 0), 0));
            return html`<div class="pred-row${m.status === 'resolved' && m.resolved_outcome === outcome ? ' pred-won' : ''}">
                <div class="pred-bar" style="width:${(100 * price).toFixed(1)}%"></div>
                <div class="pred-row-inner">
                    <span class="pred-outcome">${outcome}</span><span class="pred-pct">${formatPct(price)}</span><span class="pred-mult">${formatMultiple(payoutMultiple(m.prior, bets, outcome))}</span>
                    <span class="pred-pool">${(pool.get(outcome) ?? 0) > 0 && `${formatCoins(pool.get(outcome) ?? 0)}g`}</span>
                    <span class="pred-mine" title="${stake > 0 ? `${formatCoins(stake)}g at ${formatMultiple(ret / stake)}, pays ${formatCoins(ret)}g` : ''}">${stake > 0 && html`you: ${formatCoins(stake)}g @${formatMultiple(ret / stake)}<span class="pred-pays"> · pays ${formatCoins(ret)}g</span>`}</span>
                    ${!locked && html`<button class="pred-bet-btn" ${on('click', 'predBet', `${m.id}|${outcome}`)}>bet</button>`}
                </div>
            </div>`;
        })}</div>`;
}

/** Each bettor's net on a settled show, and the top winners and losers. */
function results(b: Board, list: readonly Market[]): Html {
    const staked = new Map<string, number>(), paid = new Map<string, number>();
    for (const m of list) {
        for (const x of betsOn(b, m)) staked.set(x.user_id, (staked.get(x.user_id) ?? 0) + x.stake);
        for (const p of payouts(b, m)) paid.set(p.user_id, (paid.get(p.user_id) ?? 0) + p.amount);
    }
    const net = [...staked].filter(([u]) => b.names.has(u)).map(([u, s]) => ({ u, s, got: paid.get(u) ?? 0, net: round2((paid.get(u) ?? 0) - s) }));
    if (net.length === 0) return html``;
    const col = (label: string, rows: typeof net, empty: string): Html => html`<div><div class="pred-results-label">${label}</div>${rows.length === 0 ? html`<div class="pred-result-row muted">${empty}</div>`
        : rows.map(r => html`<div class="pred-result-row" title="staked ${formatCoins(r.s)}g, got back ${formatCoins(r.got)}g"><span>${nameLink(b, r.u)}<span class="pred-result-detail">staked ${formatCoins(r.s)}g, got ${formatCoins(r.got)}g</span></span><span class="${r.net > 0 ? 'pred-result-up' : 'pred-result-down'}">${signed(r.net)}</span></div>`)}</div>`;
    return html`<div class="pred-results">${col('biggest winners', net.filter(r => r.net > 0).sort((x, y) => y.net - x.net).slice(0, 3), 'nobody came out ahead')}
        ${col('biggest losers', net.filter(r => r.net < 0).sort((x, y) => x.net - y.net).slice(0, 3), 'nobody lost')}</div>`;
}

/** When betting closes, in the reader's own time zone. */
function closeLine(list: readonly Market[]): Html {
    const at = list.find(m => m.closes_at !== null)?.closes_at;
    if (at === undefined || at === null) return html``;
    const t = new Date(at), left = t.getTime() - Date.now();
    const soon = left < 86400000 ? ` (in ${left < 3600000 ? `${Math.max(1, Math.round(left / 60000))} min` : `${Math.round(left / 3600000)}h`})` : '';
    return html`<div class="pred-venue">betting closes ${t.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${soon}</div>`;
}

const byDate = (b: Board): Map<string, Market[]> => {
    const m = new Map<string, Market[]>();
    for (const x of b.markets) m.set(x.show_date, [...(m.get(x.show_date) ?? []), x]);
    return m;
};

function showCard(b: Board, date: string, list: readonly Market[], former: boolean): Html {
    const live = list.filter(m => m.status === 'open' && !marketClosed(m)).length;
    const staked = formatCoins(sumStakes(list.flatMap(m => betsOn(b, m))));
    return card({
        key: `pred:${date}`, lazy: 'predShow', cls: former ? 'pred-former-show' : '',
        title: html`${date}<div class="pred-venue">${showByDate.get(date)?.venue}</div>${live > 0 && closeLine(list)}`,
        meta: former ? `settled · ${staked}g in` : `${plural(live, 'market')} · ${staked}g in`,
    });
}

/** Debut and closer stand alone at the top; slots and rares are long, so they fold away. */
defineLazy('predShow', { render: key => {
    if (load.kind !== 'ready') return html``;
    const b = load.board, date = key.slice('pred:'.length), list = byDate(b).get(date) ?? [];
    const group = (k: string, label: string, ms: Market[]): Html => {
        const staked = sumStakes(ms.flatMap(m => betsOn(b, m)));
        return html`${ms.length > 0 && fold({
            key: `${key}:${k}`, cls: 'pred-group', sign: false, body: html`${ms.map(m => marketBlock(b, m))}`,
            head: html`<span class="fold-sign pred-group-toggle"></span><span class="pred-group-label">${label}</span>
                <span class="pred-group-meta">${plural(ms.length, 'market')}${staked > 0 && ` · ${formatCoins(staked)}g in`}</span>`,
        })}`;
    };
    const yes = (m: Market): number => m.prior['yes'] ?? 0;
    return html`${settledShow(list) && results(b, list)}
        ${list.filter(m => m.kind === 'debut').map(m => marketBlock(b, m))}${list.filter(m => m.kind === 'closer').map(m => marketBlock(b, m))}
        ${group('slots', 'song slots', list.filter(m => m.kind === 'slot').sort((x, y) => x.slot - y.slot))}
        ${group('rare', 'rare songs', list.filter(m => m.kind === 'rare').sort((x, y) => yes(y) - yes(x)))}`;
} });

function board(b: Board): Html {
    const shows = [...byDate(b)].sort(([x], [y]) => x.localeCompare(y));
    const active = shows.filter(([, l]) => !settledShow(l)), former = shows.filter(([, l]) => settledShow(l)).reverse();
    return html`${active.length === 0 ? note('no markets yet. you will see new ones when shows are announced.') : active.map(([d, l]) => showCard(b, d, l, false))}
        ${former.length > 0 && card({ key: 'pred:former', title: 'former predictions', meta: plural(former.length, 'show'),
            body: html`${former.map(([d, l]) => showCard(b, d, l, true))}` })}`;
}

// ─── Leaderboard ───────────────────────────────────────────────────────────
// Stakes on unsettled markets aren't in the balance yet, so they show beside it.
function leaderboard(b: Board): { meta: string; body: Html } {
    const everBet = new Set(b.bets.map(x => x.user_id));   // a login alone creates a balance, so balances can't be the list
    const rows = b.balances.filter(r => b.names.has(r.user_id) && everBet.has(r.user_id));
    if (rows.length === 0) return { meta: '', body: note('nobody has placed a bet yet.') };
    const live = new Set(b.markets.filter(m => m.status === 'open' || m.status === 'locked').map(m => m.id));
    const at = (u: string): Bet[] => b.bets.filter(x => x.user_id === u && live.has(x.market_id));
    // the chance every live bet hits: different markets multiply, and two outcomes of one market can't both win.
    // Several bets on one outcome count at their stake-weighted average price (bets with no recorded price aside).
    const chance = (bets: readonly Bet[]): number | null => {
        if (bets.length === 0) return null;
        const byMarket = new Map<number, Bet[]>();
        for (const x of bets) byMarket.set(x.market_id, [...(byMarket.get(x.market_id) ?? []), x]);
        let all = 1;
        for (const list of byMarket.values()) {
            if (new Set(list.map(x => x.outcome)).size > 1) return 0;
            const priced = list.filter(x => (x.prior_at_bet ?? 0) > 0), staked = sumStakes(priced);
            all *= staked > 0 ? priced.reduce((t, x) => t + x.stake * (x.prior_at_bet ?? 0), 0) / staked : 0;
        }
        return all;
    };
    const rank = rows.findIndex(r => r.user_id === me());
    return {
        meta: `${plural(rows.length, 'player')}${rank >= 0 ? ` · you are #${rank + 1}` : ''}`,
        body: html`<div class="pred-scroll"><table class="pred-table"><tr><th>#</th><th>user</th><th>gliffcoins</th><th>at risk</th><th>if all hit</th><th>chance</th></tr>
            ${rows.map((r, i) => {
                const bets = at(r.user_id), p = chance(bets), win = bets.reduce((t, x) => t + x.stake * (betMultiple(x) ?? 0), 0);
                return html`<tr class="${r.user_id === me() ? 'pred-me' : ''}"><td>${i + 1}</td><td>${nameLink(b, r.user_id)}</td><td>${formatCoins(r.balance)}</td>
                    <td>${bets.length > 0 ? formatCoins(sumStakes(bets)) : '—'}</td><td>${win > 0 ? formatCoins(win) : '—'}</td><td>${p === null ? '—' : formatParlay(p)}</td></tr>`;
            })}</table></div>`,
    };
}

// ─── Someone's bets ────────────────────────────────────────────────────────
function stateOf(b: Bet, m: Market | undefined): BetState {
    if (!m) return { kind: 'unknown' };
    switch (m.status) {
        case 'void': return { kind: 'void' };
        case 'resolved': return m.resolved_outcome === b.outcome ? { kind: 'won', ret: b.stake * (betMultiple(b) ?? 0) } : { kind: 'lost' };
        case 'locked': return { kind: 'awaiting' };
        case 'open': return marketClosed(m) ? { kind: 'awaiting' } : { kind: 'open' };
    }
}
/** What a settled bet did to the balance; null while it is live. */
const profit = (b: Bet, s: BetState): number | null => s.kind === 'won' ? s.ret - b.stake : s.kind === 'lost' ? -b.stake : s.kind === 'void' ? 0 : null;
const isLive = (s: BetState): boolean => s.kind === 'open' || s.kind === 'awaiting';
const isSettled = (s: BetState): boolean => s.kind === 'won' || s.kind === 'lost';

function returnsCell(r: { b: Bet; s: BetState }): string {
    const m = betMultiple(r.b);
    switch (r.s.kind) {
        case 'lost': return '—';
        case 'void': return `${formatCoins(r.b.stake)}g`;
        case 'won': case 'open': case 'awaiting': case 'unknown': return m === null ? '—' : `${formatCoins(round2(r.b.stake * m))}g`;
    }
}

/** Everyone who has bet, most staked first, and a picker of whose bets to show (yourself by default). */
function bettorSelect(b: Board): Html {
    const staked = new Map<string, number>();
    for (const x of b.bets) staked.set(x.user_id, (staked.get(x.user_id) ?? 0) + x.stake);
    const bettors = [...staked].filter(([u]) => b.names.has(u)).sort((x, y) => y[1] - x[1]).map(([u]) => u);
    const self = me();
    if (betsUser === null || !bettors.includes(betsUser)) betsUser = self !== null && bettors.includes(self) ? self : bettors[0] ?? null;
    return html`${bettors.length > 0 && html`<select class="pred-user-select"${on('change', 'predBetsUser')}>${bettors.map(u =>
        html`<option value="${u}" ${u === betsUser && 'selected'}>${b.names.get(u)}${u === self && ' (you)'}</option>`)}</select>`}`;
}

function betsPanel(b: Board): { title: string; meta: string; select: Html; body: Html } {
    const select = bettorSelect(b), user = betsUser, isMe = user === me();
    const who = isMe ? 'you' : b.names.get(user ?? '') ?? 'this user', title = isMe ? 'your bets' : `${who}'s bets`;
    if (user === null) return { title, meta: '', select, body: note(me() !== null ? 'nobody has placed a bet yet.' : 'log in or pick a user to see their bets.') };
    const markets = new Map(b.markets.map(m => [m.id, m]));
    const rows = b.bets.filter(x => x.user_id === user).map(x => ({ b: x, m: markets.get(x.market_id), s: stateOf(x, markets.get(x.market_id)) }))
        .sort((x, y) => (x.m?.show_date ?? '').localeCompare(y.m?.show_date ?? ''));
    if (rows.length === 0) return { title, meta: 'nothing riding yet', select, body: note(`${isMe ? 'you have' : `${who} has`} not placed any bets yet.`) };
    const live = rows.filter(r => isLive(r.s)), settled = rows.filter(r => isSettled(r.s));
    const net = settled.reduce((t, r) => t + (profit(r.b, r.s) ?? 0), 0), liveStake = sumStakes(live.map(r => r.b));
    // the summary is what is riding now: settled bets are history
    const meta = `${settled.length > 0 ? `${signed(net)} net · ` : ''}${live.length > 0
        ? `${plural(live.length, 'live bet')} · ${formatCoins(liveStake)}g staked · ${formatCoins(round2(live.reduce((t, r) => t + r.b.stake * (betMultiple(r.b) ?? 0), 0)))}g if all win`
        : `${plural(rows.length, 'bet')} · none live`}`;
    return { title, meta, select, body: html`${tiles(rows, net, liveStake)}${betsTable(rows, net)}` };
}

type Row = { b: Bet; m: Market | undefined; s: BetState };
function days(rows: readonly Row[]): { date: string; rows: Row[] }[] {
    const out: { date: string; rows: Row[] }[] = [];
    for (const r of rows) {
        const d = r.m?.show_date ?? '—', last = out.at(-1);
        if (last?.date === d) last.rows.push(r); else out.push({ date: d, rows: [r] });
    }
    return out;
}
const dayNet = (rs: readonly Row[]): number => rs.reduce((t, r) => t + (isSettled(r.s) ? profit(r.b, r.s) ?? 0 : 0), 0);

const tile = (label: string, value: Part, cls = '', aside: Part = ''): Html =>
    html`<div class="pred-stat"><div class="pred-stat-label">${label}${aside !== '' && aside !== false && html`<span class="pred-stat-aside">${aside}</span>`}</div>
        <div class="pred-stat-value ${cls}">${value === false || value === undefined ? '—' : value}</div></div>`;

/** The best win, the least likely win, and the best day (if it made money). */
function highlights(rows: readonly Row[]): { best: Row | undefined; lucky: Row | undefined; bestDay: { date: string; rows: Row[] } | undefined } {
    const wins = rows.filter(r => r.s.kind === 'won');
    const day = days(rows).filter(d => d.rows.some(r => isSettled(r.s))).sort((x, y) => dayNet(y.rows) - dayNet(x.rows))[0];
    return {
        best: [...wins].sort((x, y) => (profit(y.b, y.s) ?? 0) - (profit(x.b, x.s) ?? 0))[0],
        lucky: wins.filter(r => (r.b.prior_at_bet ?? 0) > 0).sort((x, y) => (x.b.prior_at_bet ?? 0) - (y.b.prior_at_bet ?? 0))[0],
        bestDay: day && dayNet(day.rows) > 0 ? day : undefined,
    };
}

function tiles(rows: readonly Row[], net: number, liveStake: number): Html {
    const settled = rows.filter(r => isSettled(r.s)), { best, lucky, bestDay } = highlights(rows);
    return html`<div class="pred-stats">
        ${tile('net profit', settled.length > 0 && signed(net), plClass(net))}
        ${tile('best day', bestDay?.date, '', bestDay && html`<span class="pred-pos">${signed(dayNet(bestDay.rows))}</span>`)}
        ${tile('biggest win', best && signed(profit(best.b, best.s) ?? 0), best ? 'pred-pos' : '')}
        ${tile('luckiest win', lucky?.m && `${title(lucky.m)}: ${lucky.b.outcome}`, 'pred-stat-value-small', lucky && `at ${formatPct(lucky.b.prior_at_bet ?? 0)}`)}
        ${tile('on the line', rows.some(r => isLive(r.s)) && `${formatCoins(liveStake)}g`)}
    </div>`;
}

function betsTable(rows: readonly Row[], net: number): Html {
    const settled = rows.filter(r => isSettled(r.s)), wins = settled.filter(r => r.s.kind === 'won'), live = rows.filter(r => isLive(r.s));
    const pl = (r: Row): Html => { const p = profit(r.b, r.s); return p === null ? html`<td class="pred-pl pred-muted">—</td>` : r.s.kind === 'void' ? html`<td class="pred-pl pred-muted">void</td>` : html`<td class="pred-pl ${plClass(p)}">${signed(p)}</td>`; };
    return html`<div class="pred-scroll"><table class="pred-table pred-bets-table"><tr><th>market</th><th>pick</th><th>stake</th><th>at</th><th>returns</th><th>p/l</th></tr>
        ${days(rows).map(d => {
            const done = d.rows.filter(r => isSettled(r.s));
            const parts = [done.length > 0 && `${done.filter(r => r.s.kind === 'won').length}/${done.length} won`,
                d.rows.some(r => r.s.kind === 'open') && `${d.rows.filter(r => r.s.kind === 'open').length} live`,
                d.rows.some(r => r.s.kind === 'awaiting') && `${d.rows.filter(r => r.s.kind === 'awaiting').length} awaiting setlist`];
            const venue = showByDate.get(d.date)?.venue;
            return html`<tr class="pred-day-head"><td><span class="pred-day-date">${d.date}</span>${venue !== undefined && html`<span class="pred-day-venue">${venue}</span>`}</td>
                <td colspan="4" class="pred-day-count">${join(parts, ' · ')}</td><td class="pred-pl ${done.length > 0 ? plClass(dayNet(d.rows)) : 'pred-muted'}">${done.length > 0 ? signed(dayNet(d.rows)) : '—'}</td></tr>
                ${d.rows.map(r => html`<tr class="${r.s.kind === 'won' ? 'pred-won-row' : r.s.kind === 'lost' ? 'pred-lost-row' : ''}"><td>${r.m ? title(r.m) : '—'}</td><td>${r.b.outcome}</td>
                    <td>${formatCoins(r.b.stake)}g</td><td>${r.b.prior_at_bet !== null && r.b.prior_at_bet > 0 ? formatPct(r.b.prior_at_bet) : '—'}</td><td>${returnsCell(r)}</td>${pl(r)}</tr>`)}`;
        })}
        <tr class="pred-bets-total"><td colspan="5">${plural(rows.length, 'bet')}, ${live.length} live${settled.length > 0 && ` · ${wins.length}–${settled.length - wins.length} (${Math.round(100 * wins.length / settled.length)}% hit)`} · net</td>
            <td class="pred-pl ${settled.length > 0 ? plClass(net) : ''}">${settled.length > 0 ? signed(net) : '—'}</td></tr>
    </table></div>`;
}

// ─── View ──────────────────────────────────────────────────────────────────
function render(): void {
    setHtml('predBalance', auth.kind === 'anon' ? html`<span class="dim">log in to place bets.</span>`
        : load.kind === 'ready' && load.board.balance !== null ? html`balance: <strong>${formatCoins(load.board.balance)}</strong> gliffcoins` : html``);
    if (load.kind !== 'ready') { setHtml('predBoard', note(load.kind === 'error' ? `could not load markets: ${load.message}` : 'loading markets…')); return; }
    const b = load.board, lb = leaderboard(b), bets = betsPanel(b);
    setHtml('predBoard', board(b));
    setHtml('predLeaderboard', card({ key: 'pred:leaderboard', title: html`leaderboard<div class="pred-venue">${lb.meta}</div>`, body: lb.body }));
    setHtml('predBets', card({ key: 'pred:bets', title: html`${bets.title}<div class="pred-venue">${bets.meta}</div>`, meta: bets.select, body: bets.body }));
}

defineView('predictions', async (_, entered) => {
    if (entered || load.kind !== 'ready' || loadedFor !== me()) {
        render();
        const id = me(), fresh = await fetchBoard();
        if (id === me()) { load = fresh; loadedFor = id; }   // else the login changed meanwhile, and the newer load wins
    }
    render();
});

// ─── Bet dialog ────────────────────────────────────────────────────────────
/** A sub-1% outcome is a long shot: stakes on it are capped. */
function limits(m: Market, outcome: string, mine: number, balance: number): { cap: number | null; max: number } {
    const cap = (m.prior[outcome] ?? 0) < 0.01 ? LONGSHOT_CAP : null;
    return { cap, max: Math.floor(Math.min(balance, cap === null ? Infinity : Math.max(0, cap - mine))) };
}

function openBet(m: Market, outcome: string, again?: { stake: number; error: string }): void {
    if (load.kind !== 'ready') return;
    const b = load.board, balance = b.balance ?? 0;
    const held = betsOn(b, m).filter(x => x.user_id === me() && x.outcome === outcome), mine = sumStakes(held);
    const { cap, max } = limits(m, outcome, mine, balance);
    pending = { market: m, outcome };
    const ret = held.reduce((t, x) => t + x.stake * (betMultiple(x) ?? 0), 0);
    const capped = cap !== null && mine >= cap;
    setHtml('predDialog', max < 1
        ? html`<div class="pred-dialog-inner"><div class="pred-dialog-title">${outcome}</div>
            <div class="pred-dialog-sub">${capped ? `at the ${formatCoins(LONGSHOT_CAP)}g longshot cap` : 'not enough gliffcoins to bet.'}</div>
            <div class="pred-dialog-btns"><button class="pred-cancel" ${on('click', 'predClose')}>close</button></div></div>`
        : stakeForm({ outcome, mine, ret, cap, max, balance, stake: Math.min(again?.stake ?? 5, max), error: again?.error }));
    show('predDialog', true);
    updateQuote();
    document.querySelector<HTMLInputElement>('#predStake')?.select();
}

function stakeForm(o: { outcome: string; mine: number; ret: number; cap: number | null; max: number; balance: number; stake: number; error: string | undefined }): Html {
    return html`<div class="pred-dialog-inner"><div class="pred-dialog-title">${o.outcome}</div><div class="pred-dialog-sub" id="predQuote"></div>
        ${o.mine > 0 && html`<div class="pred-dialog-held">you have ${formatCoins(o.mine)}g on this at ${formatMultiple(o.ret / o.mine)}</div>`}
        ${o.cap !== null && html`<div class="pred-dialog-cap">this bet is a long shot, so for your own safety you cannot put more than ${formatCoins(o.cap)}g down.${o.mine > 0 && ` you have ${formatCoins(o.mine)}g`}</div>`}
        <div class="pred-dialog-row"><input type="number" id="predStake" min="1" step="1" max="${o.max}" value="${o.stake}" ${on('input', 'predQuote')}><span class="muted">of ${formatCoins(o.balance)}g</span></div>
        <div class="pred-dialog-error" id="predBetError">${o.error}</div>
        <div class="pred-dialog-btns"><button class="pred-cancel" ${on('click', 'predClose')}>cancel</button><button ${on('click', 'predPlace')}>place bet</button></div>
        <div class="pred-dialog-note">your odds lock in when you bet. if you put a lot down, your odds are slightly worse as a confidence penalty.</div></div>`;
}

/** The stake typed, as a whole positive number, or null. */
const stake = (): number | null => { const s = Number(document.querySelector<HTMLInputElement>('#predStake')?.value); return Number.isInteger(s) && s > 0 ? s : null; };

// the odds this exact stake would lock: what is on screen is what place_bet is sent
function updateQuote(): void {
    const el = document.getElementById('predQuote');
    if (!el || !pending || load.kind !== 'ready') return;
    const s = stake(), price = quote(pending.market.prior, betsOn(load.board, pending.market), pending.outcome, s ?? 0);
    const back = s !== null && price > 0 ? round2(s / price) : null;
    el.textContent = s === null ? `${formatPct(price)} odds, ${formatMultiple(1 / price)} on a bet`
        : `${formatMultiple(1 / price)} (${formatPct(price)} odds)${back !== null ? ` · returns ${formatCoins(back)}g (+${formatCoins(round2(back - s))}g) if it hits` : ''}`;
}

const stakeProblem = (s: number, balance: number): string | null =>
    !(s > 0) ? 'enter a stake above zero.' : !Number.isInteger(s) ? 'bets must be whole gliffcoins.' : s > balance ? 'not enough gliffcoins.' : null;

type Placed = { kind: 'placed' } | { kind: 'moved' } | { kind: 'refused'; message: string };
/** place_bet locks exactly the price quoted on screen, or refuses if another bet has moved it. */
async function placeBet(market: Market, outcome: string, s: number, bets: readonly Bet[]): Promise<Placed> {
    const { data, error } = await db.rpc('place_bet', { p_market_id: market.id, p_outcome: outcome, p_stake: s, p_price: quote(market.prior, bets, outcome, s) });
    const result = (data ?? {}) as { ok?: boolean; error?: string };
    if (error) return { kind: 'refused', message: error.message };
    if (result.ok !== false) return { kind: 'placed' };
    return result.error === 'odds moved' ? { kind: 'moved' } : { kind: 'refused', message: result.error ?? 'could not place bet.' };
}

async function place(): Promise<void> {
    if (!pending || load.kind !== 'ready') return;
    const err = $('predBetError'), s = Number($input('predStake').value), { market, outcome } = pending;
    const problem = stakeProblem(s, load.board.balance ?? 0);
    err.textContent = problem ?? '';
    if (problem !== null) return;
    const placed = await placeBet(market, outcome, s, betsOn(load.board, market));
    if (placed.kind === 'refused') { err.textContent = placed.message; return; }
    if (placed.kind === 'placed') closeBet();
    load = await fetchBoard();
    render();
    // the odds moved: show the new ones for the same stake, to accept by placing it again
    const fresh = load.kind === 'ready' ? load.board.markets.find(m => m.id === market.id) : undefined;
    if (placed.kind === 'moved' && fresh) openBet(fresh, outcome, { stake: s, error: 'the odds moved. check again to bet' });
}

function closeBet(): void { pending = null; show('predDialog', false); setHtml('predDialog', html``); }

export const predictionActions = defineActions({
    predBet: el => {
        if (auth.kind === 'anon') { openAuth(); return; }
        const [id = '', ...rest] = val(el).split('|');
        const m = load.kind === 'ready' ? load.board.markets.find(x => x.id === Number(id)) : undefined;
        if (m?.status === 'open' && !marketClosed(m)) openBet(m, rest.join('|'));
    },
    predQuote: updateQuote,
    predPlace: place,
    predClose: closeBet,
    predDialogBackdrop: (el, ev) => { if (ev.target === el) closeBet(); },
    // a name clicked anywhere: show that person's bets and take the reader there
    predUser: el => { betsUser = val(el); remember('pred:bets', true); render(); $('predBets').scrollIntoView({ behavior: 'smooth', block: 'start' }); },
    predBetsUser: el => { betsUser = (el as HTMLSelectElement).value; remember('pred:bets', true); render(); },
});
