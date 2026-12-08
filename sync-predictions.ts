// Opens markets for newly announced shows and settles the ones whose setlists
// have landed. Runs in CI with the service-role key: balances and payouts are
// never writable from the browser.
//
//   node sync-predictions.ts            # open, reprice, lock, settle
//   node sync-predictions.ts --dry-run  # report, write nothing
import { createClient } from '@supabase/supabase-js';
import type { Database } from './src/db-types.ts';
import {
    closesAt, generateMarkets, marketClosed, parseMarket, rarePrior, resolve, SEED, settle, songsBefore, venueTz,
    type Dist, type Market, type NewMarket, type SetlistShow,
} from './src/predictions/model.ts';
import { readFileSync } from 'node:fs';

const DRY = process.argv.includes('--dry-run');
const STALE_DAYS = 30;   // a show with no setlist after this long is voided and refunded
const KEY = process.env['SUPABASE_SERVICE_KEY'];
if (KEY === undefined || KEY === '') throw new Error('SUPABASE_SERVICE_KEY must be set.');
const db = createClient<Database>(process.env['SUPABASE_URL'] ?? 'https://jouivrvbgyqtyvrrcwcs.supabase.co', KEY, { auth: { persistSession: false } });

const shows = JSON.parse(readFileSync('setlists.json', 'utf8')) as readonly SetlistShow[];
const showByDate = new Map(shows.map(s => [s.date, s]));
const today = new Date().toISOString().slice(0, 10);
const key = (m: NewMarket | Market): string => [m.show_date, m.kind, m.slot ?? -1, m.subject ?? ''].join('|');
const sameKeys = (a: Dist, b: Dist): boolean => Object.keys(a).sort().join('\n') === Object.keys(b).sort().join('\n');

/** Write unless this is a dry run; any error aborts the run. */
async function write(op: () => PromiseLike<{ error: unknown }>): Promise<void> {
    if (DRY) return;
    const { error } = await op();
    if (error !== null) throw error instanceof Error ? error : new Error(JSON.stringify(error));
}
const update = (m: Market, change: Database['public']['Tables']['pred_markets']['Update'], onlyOpen = true): Promise<void> =>
    write(() => { const q = db.from('pred_markets').update(change).eq('id', m.id); return onlyOpen ? q.eq('status', 'open') : q; });

const { data: rows, error } = await db.from('pred_markets').select('*');
if (error) throw error;
const markets = rows.map(parseMarket).filter(m => m !== null);

// ── open markets for shows that don't have them yet
const have = new Set(markets.map(key));
const generated = generateMarkets(shows, today);
const fresh = generated.filter(m => !have.has(key(m)));
console.log(`generated ${generated.length} markets, ${fresh.length} new`);
if (fresh.length > 0) {
    await write(() => db.from('pred_markets').insert(fresh.map(m => ({
        show_date: m.show_date, closes_at: m.closes_at, kind: m.kind, slot: m.slot, subject: m.subject,
        outcomes: Object.keys(m.prior), prior: m.prior, seed: SEED, status: 'open',
    }))));
    console.log(`opened ${fresh.length} markets`);
}

// ── keep open markets' closing times in step with their venues
let reclosed = 0;
const unzoned = new Set<string>();
for (const m of markets) {
    const show = showByDate.get(m.show_date);
    if (m.status !== 'open' || !show) continue;
    if (venueTz(show.venue) === null) unzoned.add(`${show.date} ${show.venue}`);
    const closes = closesAt(show);
    if (m.closes_at !== null && Date.parse(m.closes_at) === Date.parse(closes)) continue;
    await update(m, { closes_at: closes });
    m.closes_at = closes;
    reclosed++;
}
if (reclosed > 0) console.log(`set closing time on ${reclosed} open markets`);
for (const v of unzoned) console.log(`no time zone for ${v}: closing at midnight UTC`);

// ── reprice open markets on the latest history. Placed bets keep the price they
// locked; a market whose outcome list would change keeps its price, since dropping
// an outcome someone holds would settle their bet as "(anything else)".
const genByKey = new Map(generated.map(m => [key(m), m.prior]));
let repriced = 0, kept = 0;
for (const m of markets) {
    if (m.status !== 'open' || marketClosed(m)) continue;
    // a rare song now priced at the floor isn't generated, but its market exists
    const prior = genByKey.get(key(m)) ?? (m.kind === 'rare' ? rarePrior(shows, today, m.subject) : undefined);
    if (!prior || !sameKeys(prior, m.prior)) { kept++; continue; }
    if (!Object.entries(prior).some(([k, p]) => Math.abs(p - (m.prior[k] ?? 0)) > 1e-6)) continue;
    await update(m, { prior });
    repriced++;
}
console.log(`repriced ${repriced} open markets${kept > 0 ? `, ${kept} kept their price (no longer generated, or their outcome list would change)` : ''}`);

// ── lock closed markets still waiting for a setlist, so the board says so
let locked = 0;
for (const m of markets) {
    if (m.status !== 'open' || !marketClosed(m) || (showByDate.get(m.show_date)?.songs.length ?? 0) > 0) continue;
    await update(m, { status: 'locked' });
    m.status = 'locked';
    locked++;
}
if (locked > 0) console.log(`locked ${locked} markets whose show has started`);

// ── settle markets whose show has happened; void them if no setlist ever arrives
let settled = 0;
for (const m of markets) {
    if (m.status !== 'open' && m.status !== 'locked') continue;
    let result = resolve(m, showByDate.get(m.show_date), songsBefore(shows, m.show_date));
    if (result.kind === 'pending') {
        const age = Math.round((Date.parse(today) - Date.parse(m.show_date)) / 86400000);
        if (age < STALE_DAYS) continue;
        console.log(`${m.show_date} ${m.kind} — no setlist after ${age} days, voiding and refunding`);
        result = { kind: 'void' };
    }
    const bets = await db.from('pred_bets').select('market_id,user_id,outcome,stake,prior_at_bet').eq('market_id', m.id);
    if (bets.error) throw bets.error;
    const payouts = settle(m.prior, bets.data, result);
    const outcome = result.kind === 'void' ? null : result.outcome;
    const total = payouts.reduce((t, p) => t + p.amount, 0);
    console.log(`${m.show_date} ${m.kind}${m.slot === null ? '' : ` ${m.slot}`}${m.subject === null ? '' : ` ${m.subject}`} -> ${outcome ?? 'void'} (${payouts.length} paid, ${total.toFixed(2)}g)`);
    // one call per payout moves the ledger row and the balance together; the ledger's unique index makes a rerun a no-op
    for (const p of payouts) await write(() => db.rpc('settle_payout', { p_user: p.user_id, p_market: m.id, p_amount: p.amount, p_reason: p.reason }));
    await update(m, { status: outcome === null ? 'void' : 'resolved', resolved_outcome: outcome, resolved_at: new Date().toISOString() }, false);
    settled++;
}
console.log(`${settled} markets settled${DRY ? ' (dry run)' : ''}`);
