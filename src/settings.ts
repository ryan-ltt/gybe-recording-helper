// Account settings: username, email, password, privacy. #settings?section=privacy
// jumps to a section; a password-reset link lands on the password section.
import { $, $input, defineActions, flash, html, on, setHtml, val, type Html } from './dom.ts';
import { renderHeader } from './header.ts';
import { defineView } from './router.ts';
import { auth, db, recovering, setUsername } from './state.ts';

type Section = 'username' | 'email' | 'password' | 'privacy';
const PLACEHOLDER = '@no-email.local';   // accounts without an email log in with <username>@no-email.local

function say(section: Section, text: string, ok = false): void {
    const msg = $(`settingsMsg-${section}`);
    msg.textContent = text;
    msg.className = `profile-msg ${ok ? 'ok' : 'err'}`;
}

type Field = { label: string; id: string; type: 'text' | 'email' | 'password'; value?: string; placeholder?: string };
const field = (f: Field): Html => html`<div class="profile-field"><label for="${f.id}">${f.label}</label>
    <input type="${f.type}" id="${f.id}" value="${f.value ?? ''}" placeholder="${f.placeholder ?? f.label}"></div>`;

function section(id: Section, title: string, body: Html, button: string): Html {
    return html`<div class="profile-section" id="settings-${id}"><h3>${title}</h3>${body}
        <button class="profile-save-btn" ${on('click', 'settingsSave', id)}>${button}</button><div class="profile-msg" id="settingsMsg-${id}"></div></div>`;
}

defineView('settings', async params => {
    if (auth.kind === 'anon') { setHtml('settingsContent', html`<p class="not-logged-in">you need to be logged in to view settings. <a href="#" ${on('click', 'openAuth')}>log in</a></p>`); return; }
    const { user, username } = auth;
    const isPublic = (await db.from('profiles').select('is_public').eq('user_id', user.id).maybeSingle()).data?.is_public ?? false;
    const email = user.email?.endsWith(PLACEHOLDER) === true ? '' : user.email ?? '';
    setHtml('settingsContent', html`<a class="back-link" href="#profile">← profile</a><h2>settings</h2>
        ${section('username', 'account', field({ label: 'username', id: 'settingsUsername', type: 'text', value: username }), 'save username')}
        ${section('email', 'email', html`<p class="small">your email is used for password reset. leave blank to remove it.</p>${field({ label: 'email address', id: 'settingsEmail', type: 'email', value: email })}`, 'save email')}
        ${section('password', 'change password', html`${field({ label: 'new password', id: 'settingsPw1', type: 'password', placeholder: 'new password (min 6 characters)' })}${field({ label: 'confirm new password', id: 'settingsPw2', type: 'password' })}`, 'change password')}
        ${section('privacy', 'privacy', html`<label class="privacy-label"><input type="checkbox" id="settingsPublic" ${isPublic && 'checked'}> make my profile public</label>
            <p class="small">when public, other users can see your attended and listened shows on the users tab.</p>`, 'save')}`);
    jump(recovering ? 'password' : params.get('section'));
});

function jump(target: string | null): void {
    const el = target === null ? null : document.getElementById(`settings-${target}`);
    if (!el) return;
    flash(el);
    el.querySelector('input')?.focus({ preventScroll: true });
    if (recovering) say('password', 'enter a new password below to complete your reset.', true);
}

async function saveUsername(id: string, oldEmail: string, old: string): Promise<void> {
    const name = $input('settingsUsername').value.trim();
    if (!/^[\w-]+$/.test(name)) { say('username', name === '' ? 'username cannot be empty.' : 'username may only contain letters, numbers, _ and -.'); return; }
    if (name === old) { say('username', 'no change.', true); return; }
    const { data: taken } = await db.from('profiles').select('user_id').eq('username', name).neq('user_id', id).maybeSingle();
    if (taken) { say('username', 'username already taken.'); return; }
    // a placeholder login address has to follow the username, or the next login fails
    const placeholder = oldEmail.endsWith(PLACEHOLDER);
    const moved = placeholder ? await moveLogin(`${name.toLowerCase()}${PLACEHOLDER}`) : null;
    if (moved !== null) { say('username', `couldn't update your login${moved}. username not changed.`); return; }
    const { error } = await db.from('profiles').update({ username: name }).eq('user_id', id);
    if (error) {
        if (placeholder) await db.auth.updateUser({ email: oldEmail });
        say('username', error.message);
        return;
    }
    setUsername(name);
    renderHeader();
    say('username', 'username updated.', true);
}

/** Change the login email; null on success, else the error suffix. */
async function moveLogin(email: string): Promise<string | null> {
    const { data, error } = await db.auth.updateUser({ email });
    if (error) return `: ${error.message}`;
    // a project that confirms email changes leaves this one pending forever
    return data.user.email?.toLowerCase() === email ? null : '';
}

async function saveEmail(id: string, username: string): Promise<void> {
    const email = $input('settingsEmail').value.trim();
    const authErr = (await db.auth.updateUser({ email: email || `${username}${PLACEHOLDER}` })).error;
    const error = authErr ?? (await db.from('profiles').update({ email: email || null }).eq('user_id', id)).error;
    if (error) say('email', error.message); else say('email', email ? 'email updated.' : 'email removed.', true);
}

async function savePassword(): Promise<void> {
    const pw1 = $input('settingsPw1'), pw2 = $input('settingsPw2');
    if (pw1.value.length < 6) { say('password', 'password must be at least 6 characters.'); return; }
    if (pw1.value !== pw2.value) { say('password', 'passwords do not match.'); return; }
    const { error } = await db.auth.updateUser({ password: pw1.value });
    if (error) { say('password', error.message); return; }
    pw1.value = pw2.value = '';
    say('password', 'password changed.', true);
}

async function savePrivacy(id: string): Promise<void> {
    const want = $input('settingsPublic').checked;
    const { error } = await db.from('profiles').update({ is_public: want }).eq('user_id', id);
    if (error) { say('privacy', error.message); return; }
    say('privacy', want ? 'profile is now public.' : 'profile is now private.', true);
}

export const settingsActions = defineActions({
    settingsSave: el => {
        if (auth.kind === 'anon') return;
        const { user, username } = auth, s = val(el) as Section;
        switch (s) {
            case 'username': return saveUsername(user.id, user.email ?? '', username);
            case 'email': return saveEmail(user.id, username);
            case 'password': return savePassword();
            case 'privacy': return savePrivacy(user.id);
        }
    },
});
