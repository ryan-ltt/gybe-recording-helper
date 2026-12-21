// The header (who is logged in, theme) and the log in / sign up dialog.
import { $, $input, defineActions, html, on, setHtml, show } from './dom.ts';
import { auth, db, setUsername } from './state.ts';

export function renderHeader(): void {
    setHtml('headerAuth', html`
        ${auth.kind === 'user'
            ? html`<a class="header-user" href="#profile">${auth.username}</a> <button class="header-btn" ${on('click', 'logout')}>log out</button>`
            : html`<button class="header-btn" ${on('click', 'openAuth')}>log in</button>`}
        <a class="header-btn" href="https://buymeacoffee.com/ayycap" target="_blank" rel="noopener noreferrer" title="buy me a coffee">☕</a>
        <button class="header-btn" ${on('click', 'theme')} title="toggle dark mode">◑</button>`);
}

type Mode = 'login' | 'signup';
function setMode(mode: Mode): void {
    $('authTitle').textContent = mode === 'login' ? 'log in' : 'create account';
    show('authLogin', mode === 'login');
    show('authSignup', mode === 'signup');
    authError('');
    emailWarning();
}
const authError = (msg: string): void => { const el = $('authError'); el.textContent = msg; el.hidden = msg === ''; };
const emailWarning = (): void => { show('authEmailWarning', $input('authEmail').value.trim() === ''); };
const closeAuth = (): void => { $('authOverlay').hidden = true; };
export const openAuth = (): void => { $('authOverlay').hidden = false; setMode('login'); };

// accounts made without an email sign in with a placeholder one
const placeholderEmail = (username: string): string => `${username}@no-email.local`;

type UsernameAuthReply = { error?: string; ok?: boolean; session?: { access_token: string; refresh_token: string } };
/** Log in or reset by username. Emails aren't readable from the browser, so the username-auth edge function looks them up. */
async function usernameAuth(body: Record<string, string>): Promise<UsernameAuthReply> {
    // data is null whenever the call itself failed
    const { data } = await db.functions.invoke<UsernameAuthReply>('username-auth', { body });
    return data ?? { error: 'could not reach the server. please try again.' };
}

async function login(): Promise<void> {
    const id = $input('authLoginId').value.trim(), password = $input('authLoginPw').value;
    if (!id || !password) { authError('please fill in all fields.'); return; }
    if (id.includes('@')) {
        const { error } = await db.auth.signInWithPassword({ email: id, password });
        if (error) authError(error.message); else closeAuth();
        return;
    }
    const res = await usernameAuth({ action: 'login', username: id, password });
    const error = res.session ? (await db.auth.setSession(res.session)).error?.message : res.error ?? 'log in failed.';
    if (error !== undefined) authError(error); else closeAuth();
}

async function signupProblem(username: string, password: string): Promise<string | null> {
    if (!username || !password) return 'username and password are required.';
    if (password.length < 6) return 'password must be at least 6 characters.';
    if (!/^[\w-]+$/.test(username)) return 'username may only contain letters, numbers, _ and -.';
    const { data } = await db.from('profiles').select('user_id').eq('username', username).maybeSingle();
    return data ? 'username already taken.' : null;
}

async function signup(): Promise<void> {
    const username = $input('authUsername').value.trim(), email = $input('authEmail').value.trim(), password = $input('authSignupPw').value;
    const problem = await signupProblem(username, password);
    if (problem !== null) { authError(problem); return; }
    const { data, error } = await db.auth.signUp({ email: email || placeholderEmail(username), password });
    if (error || !data.user) { authError(error?.message ?? 'sign up failed.'); return; }
    const insert = await db.from('profiles').insert({ user_id: data.user.id, username, email: email || null });
    if (insert.error) { authError(`account created but profile setup failed: ${insert.error.message}`); return; }
    setUsername(username);
    renderHeader();
    closeAuth();
}

async function sendReset(): Promise<void> {
    const msg = $('forgotMsg');
    const say = (text: string, ok = false): void => { msg.textContent = text; msg.className = ok ? 'success' : 'error'; };
    const id = $input('forgotId').value.trim();
    if (!id) { say('please enter your username or email.'); return; }
    // the old settings page URL redirects to the settings view, which handles PASSWORD_RECOVERY
    const redirectTo = `${location.origin}/profile/settings.html`;
    const error = id.includes('@')
        ? (await db.auth.resetPasswordForEmail(id, { redirectTo })).error?.message
        : (await usernameAuth({ action: 'reset', username: id, redirectTo })).error;
    if (error !== undefined) say(error); else say('reset link sent - check your email.', true);
}

export const headerActions = defineActions({
    openAuth,
    closeAuth: (el, ev) => { if (ev.target === el) closeAuth(); },
    closeAuthBtn: closeAuth,
    authMode: el => { setMode(el.dataset['v'] === 'signup' ? 'signup' : 'login'); },
    forgot: () => { const f = $('forgotSection'); f.hidden = !f.hidden; $('forgotMsg').textContent = ''; },
    login, signup, sendReset,
    emailWarning,
    logout: () => db.auth.signOut(),
    theme: () => {
        const dark = document.documentElement.classList.toggle('dark');
        localStorage.setItem('theme', dark ? 'dark' : 'light');
        // phones tint their browser bar with this; the same colours as --bg in style.css
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0e1824' : '#add8e6');
    },
});
