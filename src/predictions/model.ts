// gliffcoin markets on upcoming setlists: pricing, generation and settlement.
// Pure functions over the setlist data, shared by the browser and by
// sync-predictions.ts (CI), so both always apply the same rules.
// FLOOR and POOL_K are duplicated in pred_quote() in migrations/002_locked_prices.sql.
import { normalizeSong, SONGS } from '../songs.ts';

export const WINDOW = 250;          // shows of history feeding the prior
const HALFLIFE = 25;                // shows; recent tour legs dominate
export const FLOOR = 0.001;         // 0.1%: max 1000x
const SLOT_FOLD = 0.005;            // slots only: below this an outcome joins "anything else"
export const POOL_K = 200;          // gliffcoins before the crowd outweighs the prior
export const SEED = 10;             // house gliffcoins per market
export const LONGSHOT_CAP = 10;     // max stake on a sub-1% outcome
const DEBUT_PRIOR = 0.25;           // sentiment, not stats
const DEBUT_MIN_GAP = 30;           // days since the previous show for a debut market
const BUSTOUT_AFTER = 100;          // shows of dormancy before the bustout hazard applies
const BUSTOUT_SCALE = 0.10;         // peak bustout hazard
const MAX_OUTCOMES = 12;            // per multi-outcome market, plus "anything else"
const RARE_CEILING = 0.15;          // above this a song is a regular, not rare
const MIN_SLOT_REACH = 0.02;        // a slot needs this much weight to be listed
const CLOSE_HOUR = 18, CLOSE_HOUR_EARLY = 12;   // local time on show day
export const NO_SONG = '(show ends before this slot)';
export const ELSE = '(anything else)';
// songs that cannot come back: the members who played them are gone
const RETIRED = new Set(['12-28-99', '12-28-99 (outro)', '3rd part', 'do you know how to waltz', 'divorce & fever',
    'gamelan', 'motherfucker = redeemer', 'nothings alrite in our lives', 'steve reich']);
const NOT_SONGS = new Set(['intro', 'improvisation', '(?)']);

export type Dist = Record<string, number>;
export type SetlistShow = { date: string; venue: string; songs: readonly string[]; note?: string };
export type MarketSpec =
    | { kind: 'slot'; slot: number; subject: null }
    | { kind: 'closer'; slot: null; subject: null }
    | { kind: 'rare'; slot: null; subject: string }
    | { kind: 'debut'; slot: null; subject: null };
export type NewMarket = MarketSpec & { show_date: string; closes_at: string; prior: Dist };
export type Status = 'open' | 'locked' | 'resolved' | 'void';
export type Market = MarketSpec & { id: number; show_date: string; closes_at: string | null; prior: Dist; status: Status; resolved_outcome: string | null };
export type Bet = { market_id: number; user_id: string; outcome: string; stake: number; prior_at_bet: number | null };
export type Resolution = { kind: 'pending' } | { kind: 'void' } | { kind: 'outcome'; outcome: string };
export type Payout = { user_id: string; amount: number; reason: 'refund' | 'payout' };

const sum = (xs: Iterable<number>): number => { let t = 0; for (const x of xs) t += x; return t; };
export const round2 = (n: number): number => Math.round(n * 100) / 100;
const add = (d: Dist, k: string, v: number): void => { d[k] = (d[k] ?? 0) + v; };

// ─── Database rows → typed markets ─────────────────────────────────────────
type MarketRow = { id: number; kind: string; slot: number | null; subject: string | null; show_date: string; closes_at: string | null; prior: unknown; status: string; resolved_outcome: string | null };
const STATUSES: readonly string[] = ['open', 'locked', 'resolved', 'void'];
export function parseMarket(r: MarketRow): Market | null {
    const spec: MarketSpec | null =
        r.kind === 'slot' && r.slot !== null ? { kind: 'slot', slot: r.slot, subject: null }
        : r.kind === 'rare' && r.subject !== null ? { kind: 'rare', slot: null, subject: r.subject }
        : r.kind === 'closer' || r.kind === 'debut' ? { kind: r.kind, slot: null, subject: null }
        : null;
    if (!spec || !STATUSES.includes(r.status)) return null;
    return { ...spec, id: r.id, show_date: r.show_date, closes_at: r.closes_at, prior: r.prior as Dist,
        status: r.status as Status, resolved_outcome: r.resolved_outcome };
}

// ─── History ───────────────────────────────────────────────────────────────
const isJunk = (song: string): boolean => {
    const s = song.toLowerCase();
    return s === '' || s.startsWith('(?)') || s.startsWith('soundcheck') || s.includes('incomplete') || s.includes('out of order');
};
const isIncomplete = (s: SetlistShow): boolean =>
    /incomplete/i.test(s.note ?? '') || s.songs.some(x => /incomplete|out of order/i.test(x));
/** A song's key for debut checks: its canonical name, or its raw spelling if unknown. */
const songKey = (raw: string): string => normalizeSong(raw) ?? raw.toLowerCase().trim();
const cleanSetlist = (s: SetlistShow): string[] =>
    s.songs.filter(r => !isJunk(r)).map(normalizeSong).filter((n): n is string => n !== null && !isJunk(n));

type Played = { date: string; songs: string[] };
/** Played, complete setlists on or before `today`, oldest first. */
export function history(shows: readonly SetlistShow[], today: string): Played[] {
    return shows.filter(s => s.date <= today && s.songs.length > 0 && !isIncomplete(s))
        .map(s => ({ date: s.date, songs: cleanSetlist(s) })).filter(h => h.songs.length > 0);
}

/** Exponential decay weights, heaviest on the most recent show. */
const weights = (n: number): number[] => Array.from({ length: n }, (_, i) => Math.pow(0.5, (n - 1 - i) / HALFLIFE));

/** Weighted share of shows in `hist` whose setlist gives each key (null: skipped). */
function weightedDist(hist: readonly Played[], keyOf: (songs: string[]) => string | null, skipEmpty: boolean): Dist {
    const w = weights(hist.length);
    const counts: Dist = {};
    let den = 0;
    hist.forEach((h, i) => {
        if (skipEmpty && h.songs.length === 0) return;
        const wi = w[i] ?? 0;
        den += wi;
        const k = keyOf(h.songs);
        if (k !== null) add(counts, k, wi);
    });
    if (den === 0) return {};
    return Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v / den]));
}

const songPrior = (hist: readonly Played[], song: string): number =>
    weightedDist(hist, songs => songs.includes(song) ? 'yes' : null, false)['yes'] ?? 0;
// shows that never reach the slot count toward NO_SONG, so a slot market isn't a hidden bet on set length
function slotPrior(hist: readonly Played[], slot: number): Dist {
    const d = weightedDist(hist, songs => songs[slot] ?? null, false);
    const short = weightedDist(hist, songs => songs.length <= slot ? NO_SONG : null, false)[NO_SONG] ?? 0;
    if (short > 0) d[NO_SONG] = short;
    return d;
}
const closerPrior = (hist: readonly Played[]): Dist => weightedDist(hist, songs => songs[songs.length - 1] ?? null, true);

/** Clamp to the floor and renormalize. */
function normalize(d: Dist): Dist {
    const out = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Math.max(v, FLOOR)]));
    const total = sum(Object.values(out));
    return total === 0 ? out : Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v / total]));
}

/**
 * P(song appears) for a rare-song market. A song played within the last BUSTOUT_AFTER
 * shows is priced on its recent rate alone; only a dormant one gets the bustout hazard,
 * which decays with dormancy and is lifted by a long catalogue history. (Taking the max
 * of the two priced 181 expected rare hits against 45 actual over 120 shows; this, 57.)
 */
function rareProbability(win: readonly Played[], song: string, hist: readonly Played[]): number {
    const last = hist.findLastIndex(h => h.songs.includes(song));
    if (last < 0) return 0;
    const since = hist.length - 1 - last;
    if (since < BUSTOUT_AFTER) return songPrior(win, song);
    const career = hist.filter(h => h.songs.includes(song)).length;
    const hazard = BUSTOUT_SCALE * (Math.log1p(career) / Math.log1p(300)) * Math.exp(-since / 120);
    return Math.max(FLOOR, Math.min(hazard, 0.25));
}

/** A rare market's prior as of `today`, for repricing one that already exists. */
export function rarePrior(shows: readonly SetlistShow[], today: string, song: string): Dist {
    const hist = history(shows, today);
    const p = Math.max(rareProbability(hist.slice(-WINDOW), song, hist), FLOOR);
    return normalize({ yes: p, no: 1 - p });
}

/** Keep the top `max` outcomes and roll the rest into ELSE. */
function trim(d: Dist, max: number): Dist {
    const sorted = Object.entries(d).sort((a, b) => b[1] - a[1]);
    if (sorted.length <= max) return normalize(d);
    const out = Object.fromEntries(sorted.slice(0, max));
    const rest = sum(sorted.slice(max).map(([, v]) => v));
    if (rest > 0) out[ELSE] = rest;
    return normalize(out);
}

/** Slots only: fold outcomes too rare to price apart into ELSE. */
function foldTail(d: Dist): Dist {
    const total = sum(Object.values(d));
    if (total === 0) return d;
    const kept: Dist = {};
    let rest = 0;
    for (const [k, v] of Object.entries(d)) {
        if (k === NO_SONG || v / total >= SLOT_FOLD) kept[k] = v; else rest += v;
    }
    if (rest > 0) add(kept, ELSE, rest);
    return kept;
}

/** How many slot markets to open: out to the longest set still carrying real weight. */
function maxSlot(hist: readonly Played[]): number {
    const w = weights(hist.length);
    const den = sum(w);
    if (den === 0) return 8;
    const reach: number[] = [];
    hist.forEach((h, i) => { h.songs.forEach((_, k) => { reach[k] = (reach[k] ?? 0) + (w[i] ?? 0); }); });
    return reach.reduce((last, r, k) => r / den >= MIN_SLOT_REACH ? k : last, 0) + 1;
}

const daysBetween = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const yesNo = (p: number): Dist => normalize({ yes: p, no: 1 - p });

// ─── Market generation ─────────────────────────────────────────────────────
/** Every market for every future show without a setlist, as of `today`. */
export function generateMarkets(shows: readonly SetlistShow[], today: string): NewMarket[] {
    const hist = history(shows, today);
    const lastPlayed = hist.at(-1)?.date;
    if (lastPlayed === undefined) return [];
    const win = hist.slice(-WINDOW);
    const slots = maxSlot(win);
    const closer = closerPrior(win);
    const rares = SONGS.filter(s => !RETIRED.has(s) && !NOT_SONGS.has(s) && songPrior(win, s) < RARE_CEILING)
        .map(song => ({ song, p: rareProbability(win, song, hist) }))
        .filter(r => r.p > FLOOR)
        .sort((a, b) => b.p - a.p);
    const upcoming = shows.filter(s => s.date > today && s.songs.length === 0).sort((a, b) => a.date.localeCompare(b.date));

    return upcoming.flatMap((show, i): NewMarket[] => {
        const base = { show_date: show.date, closes_at: closesAt(show) };
        const prev = upcoming[i - 1]?.date ?? lastPlayed;
        const slotMarkets = Array.from({ length: slots }, (_, slot) => slotPrior(win, slot))
            .flatMap((d, slot): NewMarket[] => Object.keys(d).length === 0 ? []
                : [{ ...base, kind: 'slot', slot, subject: null, prior: normalize(foldTail(trim(d, MAX_OUTCOMES))) }]);
        return [
            ...slotMarkets,
            ...Object.keys(closer).length > 0 ? [{ ...base, kind: 'closer', slot: null, subject: null, prior: trim(closer, MAX_OUTCOMES) } as const] : [],
            ...rares.map(r => ({ ...base, kind: 'rare', slot: null, subject: r.song, prior: yesNo(r.p) } as const)),
            ...daysBetween(prev, show.date) >= DEBUT_MIN_GAP ? [{ ...base, kind: 'debut', slot: null, subject: null, prior: yesNo(DEBUT_PRIOR) } as const] : [],
        ];
    });
}

// ─── Closing time ──────────────────────────────────────────────────────────
// Betting closes a few hours before the show in the venue's own time, because
// setlists surface the same night. place_bet enforces closes_at server-side.
// Venues end in a region code; a region spanning several zones maps to its
// easternmost, so a guess can only close betting early, never late.
const TZ_REGION: Partial<Record<string, string>> = {
    // united states
    al: 'America/Chicago', ar: 'America/Chicago', az: 'America/Phoenix',
    ca: 'America/Los_Angeles', co: 'America/Denver', ct: 'America/New_York',
    dc: 'America/New_York', de: 'America/New_York', fl: 'America/New_York',
    ga: 'America/New_York', ia: 'America/Chicago', id: 'America/Boise',
    il: 'America/Chicago', in: 'America/Indiana/Indianapolis', ks: 'America/Chicago',
    ky: 'America/New_York', la: 'America/Chicago', ma: 'America/New_York',
    md: 'America/New_York', me: 'America/New_York', mi: 'America/Detroit',
    mn: 'America/Chicago', mo: 'America/Chicago', ms: 'America/Chicago',
    nc: 'America/New_York', ne: 'America/Chicago', nh: 'America/New_York',
    nj: 'America/New_York', nm: 'America/Denver', nv: 'America/Los_Angeles',
    ny: 'America/New_York', oh: 'America/New_York', ok: 'America/Chicago',
    or: 'America/Los_Angeles', pa: 'America/New_York', pr: 'America/Puerto_Rico',
    ri: 'America/New_York', sc: 'America/New_York', tn: 'America/New_York',
    tx: 'America/Chicago', ut: 'America/Denver', va: 'America/New_York',
    vt: 'America/New_York', wa: 'America/Los_Angeles', wi: 'America/Chicago',
    // canada
    ab: 'America/Edmonton', bc: 'America/Vancouver', mb: 'America/Winnipeg',
    nb: 'America/Moncton', ns: 'America/Halifax', on: 'America/Toronto',
    qc: 'America/Toronto', sk: 'America/Regina',
    // europe
    uk: 'Europe/London', ir: 'Europe/Dublin', fr: 'Europe/Paris', ger: 'Europe/Berlin',
    it: 'Europe/Rome', sp: 'Europe/Madrid', hol: 'Europe/Amsterdam', nl: 'Europe/Amsterdam',
    swi: 'Europe/Zurich', bel: 'Europe/Brussels', be: 'Europe/Brussels',
    lu: 'Europe/Luxembourg', swe: 'Europe/Stockholm', nor: 'Europe/Oslo',
    den: 'Europe/Copenhagen', fin: 'Europe/Helsinki', ic: 'Atlantic/Reykjavik',
    por: 'Europe/Lisbon', gr: 'Europe/Athens', pol: 'Europe/Warsaw',
    aut: 'Europe/Vienna', au: 'Europe/Vienna', cze: 'Europe/Prague', cz: 'Europe/Prague',
    svk: 'Europe/Bratislava', hu: 'Europe/Budapest', sl: 'Europe/Ljubljana',
    slo: 'Europe/Ljubljana', cro: 'Europe/Zagreb', cr: 'Europe/Zagreb',
    est: 'Europe/Tallinn', lv: 'Europe/Riga', lt: 'Europe/Vilnius',
    tur: 'Europe/Istanbul', tu: 'Europe/Istanbul', ru: 'Europe/Moscow',
    // elsewhere
    mx: 'America/Mexico_City', br: 'America/Sao_Paulo', chl: 'America/Santiago',
    jp: 'Asia/Tokyo', chi: 'Asia/Shanghai', 'hong kong': 'Asia/Hong_Kong',
    tai: 'Asia/Taipei', ml: 'Asia/Kuala_Lumpur', aus: 'Australia/Sydney',
    nz: 'Pacific/Auckland',
};
// cities whose region code is shared with somewhere else, or that sit west of their region's zone
const TZ_CITY: Partial<Record<string, string>> = {
    'buenos aires': 'America/Argentina/Buenos_Aires', seoul: 'Asia/Seoul',
    perth: 'Australia/Perth', adelaide: 'Australia/Adelaide', brisbane: 'Australia/Brisbane',
    memphis: 'America/Chicago', nashville: 'America/Chicago', 'el paso': 'America/Denver',
};

export function venueTz(venue: string): string | null {
    const parts = venue.toLowerCase().split(',').map(s => s.trim());
    if (parts.length < 2) return null;
    const region = (parts.at(-1) ?? '').replace(/\s*\(.*\)$/, '');
    const city = parts.length >= 3 ? parts.at(-2) ?? '' : '';
    return TZ_CITY[city] ?? TZ_REGION[region] ?? null;
}

/** Milliseconds `tz` is ahead of UTC at instant `t`. */
function tzOffset(t: number, tz: string): number {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(t).map(x => [x.type, Number(x.value)]));
    const n = (k: string): number => p[k] ?? 0;
    return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - t;
}

/** The UTC instant of `hour`:00 local on `date` in `tz`; two passes settle DST. */
function zonedTime(date: string, hour: number, tz: string): number {
    const [y = 0, m = 1, d = 1] = date.slice(0, 10).split('-').map(Number);
    const wall = Date.UTC(y, m - 1, d, hour);
    return wall - tzOffset(wall - tzOffset(wall, tz), tz);
}

/** When betting on a show closes. An unknown venue closes at midnight UTC, earlier than 18:00 anywhere. */
export function closesAt(show: SetlistShow): string {
    const tz = venueTz(show.venue);
    if (tz === null) return new Date(`${show.date.slice(0, 10)}T00:00:00Z`).toISOString();
    const early = /festival|early show|matinee/i.test(`${show.venue} ${show.note ?? ''}`);
    return new Date(zonedTime(show.date, early ? CLOSE_HOUR_EARLY : CLOSE_HOUR, tz)).toISOString();
}

/** Has betting closed? Markets older than closes_at fall back to the show date. */
export const marketClosed = (m: Pick<Market, 'closes_at' | 'show_date'>, now = Date.now()): boolean =>
    m.closes_at !== null ? now >= Date.parse(m.closes_at) : m.show_date <= new Date(now).toISOString().slice(0, 10);

// ─── Pricing ───────────────────────────────────────────────────────────────
// The price blends the prior with the pool: an empty book shows the statistics,
// and the crowd takes over as gliffcoins arrive. A bet locks the price quoted for
// it, with its own stake already in the book: pricing against the book before the
// stake let a bettor push one side and back the other at inflated odds.
type Stake = Pick<Bet, 'outcome' | 'stake'>;

/** Blended implied probability per outcome. */
export function prices(prior: Dist, bets: readonly Stake[]): Dist {
    const pool: Dist = {};
    for (const b of bets) add(pool, b.outcome, b.stake);
    const total = sum(Object.values(pool));
    const w = total / (total + POOL_K);
    const out = Object.fromEntries(Object.entries(prior).map(([k, p]) =>
        [k, Math.max((1 - w) * p + w * (total > 0 ? (pool[k] ?? 0) / total : 0), FLOOR)]));
    const norm = sum(Object.values(out));
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v / norm]));
}

/** The price a new bet of `stake` on `outcome` locks in. */
export const quote = (prior: Dist, bets: readonly Stake[], outcome: string, stake: number): number =>
    prices(prior, stake > 0 ? [...bets, { outcome, stake }] : bets)[outcome] ?? 0;

const inverse = (p: number | null | undefined): number | null => p !== null && p !== undefined && p > 0 ? 1 / p : null;
/** The multiple listed on the board for a new bet. */
export const payoutMultiple = (prior: Dist, bets: readonly Stake[], outcome: string): number | null => inverse(prices(prior, bets)[outcome]);
/** What a placed bet pays per gliffcoin, from the price it locked in. */
export const betMultiple = (bet: Pick<Bet, 'prior_at_bet'>): number | null => inverse(bet.prior_at_bet);

export function formatMultiple(m: number | null): string {
    if (m === null || !Number.isFinite(m)) return '—';
    return m >= 100 ? `${Math.round(m)}×` : `${m.toFixed(m >= 10 ? 1 : 2)}×`;
}

/** A parlay can be far less likely than formatPct is built for. */
export function formatParlay(p: number): string {
    if (!(p > 0)) return '0%';
    if (p >= 0.01) return `${(100 * p).toFixed(1)}%`;
    if (p >= 0.0001) return `${(100 * p).toFixed(3)}%`;
    if (p >= 1e-8) return `${(100 * p).toPrecision(2)}%`;
    return `~1 in ${Math.round(1 / p).toExponential(1).replace('e+', 'e')}`;
}

export function formatPct(p: number): string {
    if (p >= 0.995) return '>99%';
    if (p < 0.001) return '<0.1%';
    return p < 0.01 ? `${(100 * p).toFixed(1)}%` : `${Math.round(100 * p)}%`;
}

export const formatCoins = (n: number): string => String(round2(n));

// ─── Resolution and settlement ─────────────────────────────────────────────
/** Every song played strictly before `date`, by songKey, for debut checks. */
export function songsBefore(shows: readonly SetlistShow[], date: string): Set<string> {
    return new Set(shows.filter(s => s.date < date).flatMap(s => s.songs.filter(r => !isJunk(r)).map(songKey)));
}

const outcome = (o: string): Resolution => ({ kind: 'outcome', outcome: o });
const yesIf = (b: boolean): Resolution => outcome(b ? 'yes' : 'no');

/** What a market settles to, given the real show (undefined: not in the data). */
export function resolve(market: MarketSpec & { prior: Dist }, show: SetlistShow | undefined, priorSongs: ReadonlySet<string>): Resolution {
    if (!show || show.songs.length === 0) return { kind: 'pending' };
    const set = cleanSetlist(show);
    if (isIncomplete(show) || set.length === 0) return { kind: 'void' };
    const held = (song: string | undefined): Resolution =>
        song === undefined ? { kind: 'void' } : outcome(Object.hasOwn(market.prior, song) ? song : ELSE);
    switch (market.kind) {
        // a show that ends before the slot settles to NO_SONG, or voids if the market predates that outcome
        case 'slot': return set.length > market.slot ? held(set[market.slot]) : held(Object.hasOwn(market.prior, NO_SONG) ? NO_SONG : undefined);
        case 'closer': return held(set.at(-1));
        case 'rare': return yesIf(set.includes(market.subject));
        // raw songs, not normalized: a true debut is by definition not in songs.json yet
        case 'debut': return yesIf(show.songs.some(r => !isJunk(r) && !priorSongs.has(songKey(r))));
    }
}

/** Payouts for a settled market: a void one refunds every stake; winners get their locked multiple. One row per user. */
export function settle(prior: Dist, bets: readonly Bet[], result: Exclude<Resolution, { kind: 'pending' }>): Payout[] {
    const byUser: Dist = {};
    if (result.kind === 'void') for (const b of bets) add(byUser, b.user_id, b.stake);
    else {
        for (const b of bets) {
            if (b.outcome !== result.outcome) continue;
            const p = b.prior_at_bet !== null && b.prior_at_bet > 0 ? b.prior_at_bet : prior[result.outcome] ?? 0;
            if (p > 0) add(byUser, b.user_id, b.stake / p);
        }
    }
    const reason = result.kind === 'void' ? 'refund' : 'payout';
    return Object.entries(byUser).map(([user_id, amount]) => ({ user_id, amount: round2(amount), reason }));
}
