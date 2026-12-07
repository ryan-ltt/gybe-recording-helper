// Shared state: the setlist data and its indexes, the database client, who is
// logged in, and their show tracking. Everything else is local to its tab.
import { createClient, type User } from '@supabase/supabase-js';
import type { Database } from './db-types.ts';
import { normalizeSong } from './songs.ts';
import { toast } from './dom.ts';
import bestRecordings from '../best-recordings.json' with { type: 'json' };
import tapers from '../tapers.json' with { type: 'json' };

export type Recording = {
    id: string; url: string; title: string;
    lineage?: string; source?: string; length?: number;
    taper?: string[]; mastered_by?: string[];
};
export type Show = {
    date: string; venue: string; songs: string[]; recordings: Recording[];
    note?: string; length?: number; song_lengths?: (number | null)[];
    setlist_pending?: boolean; setlistfm_url?: string;
};

export const BEST: Readonly<Partial<Record<string, string>>> = bestRecordings;
export const TAPER_ACCOUNTS: Readonly<Partial<Record<string, string>>> = tapers.accounts;
export const IN_MEMORIAM: ReadonlySet<string> = new Set(tapers.in_memoriam);

// ─── Setlists ──────────────────────────────────────────────────────────────
export let shows: readonly Show[] = [];
export let canon: readonly (string | null)[][] = [];   // canon[i][j]: shows[i].songs[j] normalized
export let songSets: readonly ReadonlySet<string>[] = [];
export const showByDate = new Map<string, Show>();
export const showIndex = new Map<string, number[]>();   // song → indexes of shows that played it
export const recordedByYear = new Map<string, number>();

export const today = (): string => new Date().toISOString().slice(0, 10);
export const plainDate = (date: string): string => date.replace(/[a-z]$/, '');
export const hasSetlist = (s: Show): boolean => s.songs.length > 0;
export const isSoundcheck = (song: string): boolean => /\(soundcheck\)/i.test(song);

export const loaded: Promise<void> = fetch('setlists.json')
    .then(r => r.ok ? r.json() as Promise<Show[]> : Promise.reject(new Error(`setlists.json: HTTP ${r.status}`)))
    .then(data => {
        shows = data;
        canon = data.map(s => s.songs.map(normalizeSong));
        songSets = canon.map(c => new Set(c.filter(x => x !== null)));
        data.forEach((s, i) => {
            showByDate.set(s.date, s);
            for (const song of songSets[i] ?? []) showIndex.set(song, [...(showIndex.get(song) ?? []), i]);
            const year = s.date.slice(0, 4);
            if (s.recordings.length > 0) recordedByYear.set(year, (recordedByYear.get(year) ?? 0) + 1);
        });
    });

// ─── Database and auth ─────────────────────────────────────────────────────
// The project URL and publishable key are public by design; access is enforced
// by row-level security in the database.
export const db = createClient<Database>('https://jouivrvbgyqtyvrrcwcs.supabase.co', 'sb_publishable_6y2HvnhrMSBXFxbn2m2qkw_0cCi1j83');

export type Auth =
    | { kind: 'anon' }
    | { kind: 'user'; user: User; username: string; isAdmin: boolean };
export let auth: Auth = { kind: 'anon' };
export const userId = (): string | null => auth.kind === 'user' ? auth.user.id : null;

const authListeners: (() => void)[] = [];
export const onAuth = (fn: () => void): void => { authListeners.push(fn); };
export let recovering = false;   // arrived from a password-reset link

db.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') recovering = true;
    const user = session?.user ?? null;
    if ((user?.id ?? null) === userId() && event !== 'USER_UPDATED') return;
    // run outside the callback: supabase-js deadlocks on awaits inside it
    setTimeout(() => { void setUser(user); }, 0);
});

async function setUser(user: User | null): Promise<void> {
    if (!user) {
        auth = { kind: 'anon' };
        tracking.clear();
    } else {
        const [profile, role] = await Promise.all([
            db.from('profiles').select('username').eq('user_id', user.id).maybeSingle(),
            db.from('user_roles').select('role').eq('user_id', user.id).maybeSingle(),
        ]);
        auth = { kind: 'user', user, username: profile.data?.username ?? '', isAdmin: role.data?.role === 'administrator' };
        await loadTracking();
    }
    authListeners.forEach(fn => { fn(); });
}

export const setUsername = (username: string): void => { if (auth.kind === 'user') auth = { ...auth, username }; };

// ─── Show tracking ─────────────────────────────────────────────────────────
export type Track = { attended: boolean; listened: boolean; attended_notes: string; listened_notes: string };
export type TrackFlag = 'attended' | 'listened';
export type NoteField = 'attended_notes' | 'listened_notes';
export const tracking = new Map<string, Track>();   // the logged-in user's, by show date
export const blankTrack = (): Track => ({ attended: false, listened: false, attended_notes: '', listened_notes: '' });

type TrackRow = Database['public']['Tables']['show_tracking']['Row'];
export const toTrack = (r: TrackRow): Track =>
    ({ attended: r.attended, listened: r.listened, attended_notes: r.attended_notes ?? '', listened_notes: r.listened_notes ?? '' });

async function loadTracking(): Promise<void> {
    const id = userId();
    if (id === null) return;
    const { data, error } = await db.from('show_tracking').select('*').eq('user_id', id);
    if (error) { toast(`couldn't load your tracked shows: ${error.message}`); return; }
    tracking.clear();
    for (const row of data) tracking.set(row.show_date, toTrack(row));
}

/** Change some shows' tracking; saved in one request, rolled back if it fails. */
export async function saveTracking(dates: readonly string[], change: Partial<Track>): Promise<string | null> {
    const id = userId();
    if (id === null) return 'log in first';
    const before = dates.map(d => tracking.get(d));
    const rows = dates.map(d => {
        const t = { ...(tracking.get(d) ?? blankTrack()), ...change };
        tracking.set(d, t);
        return { user_id: id, show_date: d, attended: t.attended, listened: t.listened,
            attended_notes: t.attended_notes || null, listened_notes: t.listened_notes || null };
    });
    const { error } = await db.from('show_tracking').upsert(rows, { onConflict: 'user_id,show_date' });
    if (!error) return null;
    dates.forEach((d, i) => { const b = before[i]; if (b) tracking.set(d, b); else tracking.delete(d); });
    return error.message;
}
