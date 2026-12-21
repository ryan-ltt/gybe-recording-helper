// username-auth: log in or reset a password by username, without the browser
// ever seeing the account's email (profiles.email is not readable by clients;
// see migrations/005_hide_emails.sql).
//
// POST { action: 'login', username, password }  -> { session: { access_token, refresh_token } } | { error }
// POST { action: 'reset', username, redirectTo } -> { ok: true } | { error }
//
// Always answers 200 with a JSON body, so the site can show the message as is.
// Deploy: supabase functions deploy username-auth --no-verify-jwt
// (called before sign-in, so there is no user JWT to verify).
// SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are provided by Supabase.
import { createClient } from 'npm:@supabase/supabase-js@2';

const URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const PLACEHOLDER = '@no-email.local';   // accounts made without an email
const REDIRECT_ORIGINS = ['https://gyberecordinghelper.com', 'https://www.gyberecordinghelper.com', 'http://localhost'];

const admin = createClient(URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown): Response =>
    new Response(JSON.stringify(body), { headers: { ...cors, 'Content-Type': 'application/json' } });

/** The login email of a username (from auth, the source of truth), or null if there is no such user. */
async function emailOf(username: string): Promise<string | null> {
    const { data: profile } = await admin.from('profiles').select('user_id').eq('username', username).maybeSingle();
    if (!profile) return null;
    const { data, error } = await admin.auth.admin.getUserById(profile.user_id);
    return error || !data.user.email ? null : data.user.email;
}

function allowedRedirect(url: unknown): string | undefined {
    if (typeof url !== 'string') return undefined;
    try {
        const { origin, hostname } = new globalThis.URL(url);
        return REDIRECT_ORIGINS.includes(origin) || hostname === 'localhost' ? url : undefined;
    } catch { return undefined; }
}

Deno.serve(async req => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
    if (req.method !== 'POST') return reply({ error: 'method not allowed.' });

    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return reply({ error: 'bad request.' }); }
    const username = typeof body['username'] === 'string' ? body['username'].trim() : '';
    if (!username || username.includes('@')) return reply({ error: 'username not found.' });

    const email = await emailOf(username);
    if (email === null) return reply({ error: 'username not found.' });

    if (body['action'] === 'login') {
        const password = typeof body['password'] === 'string' ? body['password'] : '';
        if (!password) return reply({ error: 'please fill in all fields.' });
        const client = createClient(URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error || !data.session) return reply({ error: error?.message ?? 'log in failed.' });
        return reply({ session: { access_token: data.session.access_token, refresh_token: data.session.refresh_token } });
    }

    if (body['action'] === 'reset') {
        if (email.endsWith(PLACEHOLDER)) return reply({ error: 'this account has no email address attached. password reset is unavailable.' });
        const redirectTo = allowedRedirect(body['redirectTo']);
        const { error } = await admin.auth.resetPasswordForEmail(email, redirectTo ? { redirectTo } : undefined);
        return reply(error ? { error: error.message } : { ok: true });
    }

    return reply({ error: 'unknown action.' });
});
