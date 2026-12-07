// The logged-in user's show tracking as the UI edits it: attended / listened
// buttons, notes that save themselves, and bulk import of dates.
import { defineActions, fold, html, on, plural, readDates, toast, val, type Html } from './dom.ts';
import { refresh } from './router.ts';
import { blankTrack, plainDate, saveTracking, showByDate, today, tracking, type NoteField, type Show, type Track, type TrackFlag } from './state.ts';

const isFlag = (s: string): s is TrackFlag => s === 'attended' || s === 'listened';
const isNoteField = (s: string): s is NoteField => s === 'attended_notes' || s === 'listened_notes';

/** Save a change, showing it at once and again if it had to be rolled back. */
async function change(dates: readonly string[], c: Partial<Track>, what: string): Promise<string | null> {
    const saving = saveTracking(dates, c);
    void refresh();
    const error = await saving;
    if (error !== null) { toast(`couldn't update ${what}: ${error}`); void refresh(); }
    return error;
}

/** Listened (if there is a recording) and attended (if it has happened) buttons. */
export function trackButtons(s: Show): Html {
    const t = tracking.get(s.date) ?? blankTrack();
    const btn = (flag: TrackFlag): Html => html`<button class="track-btn${t[flag] ? ' active' : ''}" ${on('click', 'track', `${flag}|${s.date}`)}>${flag}</button>`;
    return html`<span class="track-btns">${s.recordings.length > 0 && btn('listened')}${plainDate(s.date) <= today() && btn('attended')}</span>`;
}

// ─── Notes ─────────────────────────────────────────────────────────────────
// A note saves a second after typing stops and when the box loses focus.
const pending = new Map<string, string>();   // "date|field" → text not yet saved
const saving = new Set<string>();
const timers = new Map<string, number>();
type NoteState = 'editing…' | 'saving…' | 'saved' | 'error';

/** An editable note, or `text` shown read-only when `editable` is false. */
export function noteBox(date: string, field: NoteField, label: string, o: { editable: boolean; text?: string; cls?: string }): Html {
    const key = `${date}|${field}`;
    const text = o.text ?? tracking.get(date)?.[field] ?? '';
    if (!o.editable) return text === '' ? html`` : html`<div class="note-wrap ${o.cls ?? ''}"><div class="note-label dim">${label}</div><div class="note-text">${text}</div></div>`;
    return html`<div class="note-wrap ${o.cls ?? ''}">
        <div class="note-label dim">${label} <span class="note-status" data-status="${key}" aria-live="polite"></span></div>
        <textarea class="note-input" rows="1" placeholder="add a note..." ${on('input', 'noteInput', key)} ${on('focusout', 'noteFlush')}>${pending.get(key) ?? text}</textarea>
    </div>`;
}

function setStatus(key: string, state: NoteState): void {
    document.querySelectorAll<HTMLElement>(`[data-status="${CSS.escape(key)}"]`).forEach(el => {
        el.className = `note-status ${state === 'saved' ? 'ok' : state === 'error' ? 'error' : ''}`;
        el.innerHTML = state === 'error' ? html`not saved · <button type="button" class="link-btn" ${on('click', 'noteFlush', key)}>retry</button>`.value : state;
        if (state === 'saved') setTimeout(() => { if (el.textContent === 'saved') el.textContent = ''; }, 2000);
    });
}

async function flush(key: string): Promise<void> {
    clearTimeout(timers.get(key));
    const value = pending.get(key);
    if (value === undefined || saving.has(key)) return;   // nothing new, or a save running (it re-checks when done)
    const [date = '', field = ''] = key.split('|');
    if (!isNoteField(field)) return;
    saving.add(key);
    setStatus(key, 'saving…');
    const error = await saveTracking([date], field === 'attended_notes' ? { attended_notes: value.trim() } : { listened_notes: value.trim() });
    saving.delete(key);
    if (pending.get(key) !== value) { await flush(key); return; }   // typed more while saving
    if (error === null) { pending.delete(key); setStatus(key, 'saved'); } else { toast(`couldn't save note: ${error}`); setStatus(key, 'error'); }
}

// save at once when the tab is hidden, and warn before leaving with unsaved notes
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') for (const k of pending.keys()) void flush(k); });
window.addEventListener('beforeunload', e => { if (pending.size > 0) e.preventDefault(); });

// ─── Bulk import ───────────────────────────────────────────────────────────
let importText = '';
let importResult = '';

export function bulkImport(key: string): Html {
    return fold({ key, cls: 'track-import', head: 'bulk import', body: html`
        <p class="note">paste one show date per line (YYYY-MM-DD)</p>
        <p class="note small">note: the lee's palace late show (apr 24, 2011) is listed as 2011-04-24b</p>
        <textarea class="dates" rows="6" placeholder="2003-07-15&#10;2005-09-10&#10;2010-03-14" ${on('input', 'importText')}>${importText}</textarea>
        <div class="row">mark as: <select class="import-field"><option>attended</option><option>listened</option></select></div>
        <div class="row">
            <button class="btn" ${on('click', 'importDates')}>import</button>
            <label class="btn btn-secondary">upload file<input type="file" hidden accept=".txt,.json" ${on('change', 'importFile')}></label>
        </div>
        <div class="note">${importResult}</div>` });
}

async function importDates(el: HTMLElement): Promise<void> {
    const field = el.closest('.fold')?.querySelector('select')?.value ?? '';
    if (!isFlag(field)) return;
    const lines = [...new Set(importText.split('\n').map(l => l.trim()).filter(Boolean))];
    const matched = lines.filter(d => showByDate.has(d)), unmatched = lines.filter(d => !showByDate.has(d));
    if (matched.length === 0) { importResult = 'no matching dates found.'; void refresh(); return; }
    importResult = 'importing…';
    const error = await change(matched, { [field]: true }, 'your shows');
    importResult = error !== null ? `import failed: ${error}`
        : `imported ${plural(matched.length, 'show')}.${unmatched.length > 0 ? ` unrecognized: ${unmatched.join(', ')}` : ''}`;
    if (error === null) importText = '';
    void refresh();
}

export const trackingActions = defineActions({
    track: el => {
        const [flag = '', date = ''] = val(el).split('|');
        if (!isFlag(flag)) return;
        return change([date], { [flag]: !(tracking.get(date)?.[flag] ?? false) }, date);
    },
    noteInput: el => {
        const key = val(el);
        pending.set(key, (el as HTMLTextAreaElement).value);
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight}px`;
        setStatus(key, 'editing…');
        clearTimeout(timers.get(key));
        timers.set(key, window.setTimeout(() => { void flush(key); }, 1000));
    },
    noteFlush: el => flush(val(el)),
    importText: el => { importText = (el as HTMLTextAreaElement).value; },
    importDates,
    importFile: async el => { importText = (await readDates(el as HTMLInputElement)).join('\n'); void refresh(); },
});
