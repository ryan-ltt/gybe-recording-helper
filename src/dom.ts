// The whole UI toolkit: an auto-escaping html template, typed delegated events,
// one collapsible "fold", drag-to-reorder, and an error toast.
import type { ActionName } from './actions.ts';

// ─── html`` ────────────────────────────────────────────────────────────────
// Interpolated values are escaped unless they are Html themselves, so markup
// can only come from template literals in this codebase, never from data.
export class Html {
    readonly value: string;
    constructor(value: string) { this.value = value; }
    toString(): string { return this.value; }
}
export type Part = Html | string | number | boolean | null | undefined | readonly Part[];

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = (s: string): string => s.replace(/[&<>"']/g, c => ESC[c] ?? c);

function render(p: Part): string {
    if (p instanceof Html) return p.value;
    if (Array.isArray(p)) return (p as readonly Part[]).map(render).join('');
    if (p === null || p === undefined || p === false || p === true) return '';
    return escape(String(p));
}

export function html(strings: TemplateStringsArray, ...values: Part[]): Html {
    let out = strings[0] ?? '';
    values.forEach((v, i) => { out += render(v) + (strings[i + 1] ?? ''); });
    return new Html(out);
}

/** Non-empty parts separated by `sep` (markup, like everything else in this file, only via html``). */
export const join = (parts: readonly Part[], sep: Part): Html => new Html(parts.map(render).filter(Boolean).join(render(sep)));
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
/** A sort comparator from tie-breakers in order: the first non-zero difference wins. */
export const compare = (...diffs: number[]): number => diffs.find(d => d !== 0) ?? 0;

// ─── Elements ──────────────────────────────────────────────────────────────
export function $(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) throw new Error(`#${id} is missing`);
    return el;
}
export const $input = (id: string): HTMLInputElement => $(id) as HTMLInputElement;
export const setHtml = (id: string | HTMLElement, h: Html): void => { (typeof id === 'string' ? $(id) : id).innerHTML = h.value; };
export const show = (id: string, visible: boolean): void => { $(id).hidden = !visible; };

// ─── Events ────────────────────────────────────────────────────────────────
// Elements name their handler in a data attribute (data-click="name", value in
// data-v); one listener per event type dispatches. Handlers are registered in
// actions.ts, whose keys type the names used in templates.
export type Handler = (el: HTMLElement, ev: Event) => unknown;
export type EventName = 'click' | 'input' | 'change' | 'focusout' | 'keydown';
export const defineActions = <K extends string>(map: Record<K, Handler>): Record<K, Handler> => map;

export function on(event: EventName, name: ActionName, value?: string | number): Html {
    return html`data-${event}="${name}"${value === undefined ? '' : html` data-v="${value}"`}`;
}
export const val = (el: HTMLElement): string => el.dataset['v'] ?? '';
/** A finger, not a mouse: drag starts with press and hold (sortable), and hints say so. */
export const touch = (): boolean => matchMedia('(pointer: coarse)').matches;

export function listen(actions: Readonly<Record<string, Handler>>): void {
    const interactive = 'a, button, input, textarea, select, label';
    for (const event of ['click', 'input', 'change', 'focusout', 'keydown'] as const) {
        document.addEventListener(event, ev => {
            if (!(ev.target instanceof Element)) return;
            const el = ev.target.closest<HTMLElement>(`[data-${event}], ${interactive}`);
            // a link or button inside a clickable row does its own thing; data-click="" just stops the click
            const name = el?.dataset[event];
            if (!el || name === undefined || name === '') return;
            if (event === 'keydown' && (ev as KeyboardEvent).key !== 'Enter') return;
            const handler = actions[name];
            if (!handler) { console.error(`no handler for ${name}`); return; }
            Promise.resolve(handler(el, ev)).catch((e: unknown) => { toast(e instanceof Error ? e.message : String(e)); });
        });
    }
}

// ─── Folds ─────────────────────────────────────────────────────────────────
// A collapsible block: .fold > .fold-head + .fold-body. CSS draws the +/−.
// Keys of open folds survive re-renders; a lazy body is rendered when first opened.
const openKeys = new Set<string>();
const closedKeys = new Set<string>();   // folds open by default that the reader closed
type Lazy = { render: (key: string) => Html; onToggle?: (key: string, open: boolean) => void };
const lazy = new Map<string, Lazy>();
/** A body rendered when its fold first opens; `onToggle` hears every open and close. */
export const defineLazy = (name: string, l: Lazy): void => { lazy.set(name, l); };

/** `side`: right-aligned text (counts) shown just before the +/− sign. */
/** `sign: false`: `head` already holds the fold-sign. */
type FoldOptions = { key: string; head: Part; side?: Part; sign?: false; body?: Part; lazy?: string; cls?: string; open?: boolean };
const foldSign = (o: FoldOptions): Part => o.sign !== false && (o.side === undefined
    ? html`<span class="fold-sign"></span>` : html`<div class="fold-side">${o.side}<span class="fold-sign"></span></div>`);
export function fold(o: FoldOptions): Html {
    const open = openKeys.has(o.key) || (o.open === true && !closedKeys.has(o.key));
    const body = open && o.lazy !== undefined ? lazy.get(o.lazy)?.render(o.key) : o.body;
    return html`<div class="fold ${o.cls ?? ''}${open ? ' open' : ''}" data-key="${o.key}">
        <div class="fold-head" ${on('click', 'fold')}>${o.head}${foldSign(o)}</div>
        <div class="fold-body"${o.lazy !== undefined && html` data-lazy="${o.lazy}"`}${open && o.lazy !== undefined && ' data-done'}>${body}</div>
    </div>`;
}
export function setFold(el: Element, open: boolean): void {
    const f = el.closest<HTMLElement>('.fold');
    if (!f) return;
    f.classList.toggle('open', open);
    const key = f.dataset['key'] ?? '';
    remember(key, open);
    const body = f.querySelector<HTMLElement>(':scope > .fold-body');
    if (open && body) fillBody(body, key);
    const name = body?.dataset['lazy'];
    if (name !== undefined) lazy.get(name)?.onToggle?.(key, open);
}
/** Open or close a fold by key, for the next render. */
export function remember(key: string, open: boolean): void {
    if (open) { openKeys.add(key); closedKeys.delete(key); } else { openKeys.delete(key); closedKeys.add(key); }
}

function fillBody(body: HTMLElement, key: string): void {
    const name = body.dataset['lazy'];
    if (name !== undefined && !body.hasAttribute('data-done')) {
        body.setAttribute('data-done', '');
        body.innerHTML = lazy.get(name)?.render(key).value ?? '';
    }
    body.querySelectorAll('textarea').forEach(autosize);
}
export const toggleFold = (el: Element): void => { setFold(el, !(el.closest('.fold')?.classList.contains('open') ?? false)); };

/** Re-render the lazy body of the fold around `el` (after its sub-tab changed, say). */
export function refreshFold(el: Element): void {
    const f = el.closest<HTMLElement>('.fold');
    const body = f?.querySelector<HTMLElement>(':scope > .fold-body');
    const name = body?.dataset['lazy'];
    if (!f || !body || name === undefined) return;
    body.innerHTML = lazy.get(name)?.render(f.dataset['key'] ?? '').value ?? '';
    body.querySelectorAll('textarea').forEach(autosize);
}

export function autosize(ta: HTMLTextAreaElement): void {
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight}px`;
}

export function flash(el: HTMLElement): void {
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('flash');
    el.getBoundingClientRect();   // force a reflow so the animation restarts
    el.classList.add('flash');
}

// ─── Drag to reorder ───────────────────────────────────────────────────────
// Children of `list` carrying data-idx can be dragged (mouse or touch) onto one another.
export function sortable(list: HTMLElement, move: (from: number, to: number) => void): void {
    let from: number | null = null;
    const idx = (el: Element | null | undefined): number | null => {
        const s = el?.closest<HTMLElement>('[data-idx]')?.dataset['idx'];
        return s === undefined ? null : Number(s);
    };
    const drop = (to: number | null): void => { if (from !== null && to !== null && to !== from) move(from, to); from = null; };
    list.addEventListener('dragstart', e => { from = idx(e.target as Element); });
    list.addEventListener('dragover', e => { e.preventDefault(); });
    list.addEventListener('drop', e => { e.preventDefault(); drop(idx(e.target as Element)); });
    // Touch: press and hold an item to pick it up. A swipe that starts on the list scrolls the page as usual.
    let hold = 0, start = { x: 0, y: 0 };
    const item = (el: Element | null | undefined): HTMLElement | null => el?.closest<HTMLElement>('[data-idx]') ?? null;
    const mark = (cls: string, el: Element | null): void => {
        list.querySelectorAll(`.${cls}`).forEach(x => { if (x !== el) x.classList.remove(cls); });
        el?.classList.add(cls);
    };
    const reset = (): void => { clearTimeout(hold); hold = 0; mark('dragging', null); mark('drop-over', null); };
    list.addEventListener('touchstart', e => {
        const t = e.touches[0], target = e.target as Element, i = idx(target);
        if (!t || e.touches.length > 1 || i === null || target.closest('button, textarea')) return;
        start = { x: t.clientX, y: t.clientY };
        hold = window.setTimeout(() => { hold = 0; from = i; mark('dragging', item(target)); }, 350);
    }, { passive: true });
    list.addEventListener('touchmove', e => {
        const t = e.touches[0];
        if (!t) return;
        if (hold !== 0 && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 8) reset();   // a scroll, not a hold
        if (from === null) return;
        e.preventDefault();
        mark('drop-over', item(document.elementFromPoint(t.clientX, t.clientY)));
    }, { passive: false });
    list.addEventListener('touchend', e => {
        const t = e.changedTouches[0];
        if (from !== null) e.preventDefault();   // a drop, not a tap: don't follow the link it started on
        reset();
        drop(t ? idx(document.elementFromPoint(t.clientX, t.clientY)) : null);
    });
    list.addEventListener('touchcancel', () => { reset(); from = null; });
    // a long press would otherwise open the browser's menu, or start selecting text
    list.addEventListener('contextmenu', e => { if (from !== null || hold !== 0) e.preventDefault(); });
}

// ─── Toast ─────────────────────────────────────────────────────────────────
let toastTimer = 0;
export function toast(msg: string): void {
    const el = $('errorToast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { el.hidden = true; }, 5000);
}

/** Read a .txt (one date per line) or .json (array, or object keyed by date) file. */
export async function readDates(input: HTMLInputElement): Promise<string[]> {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return [];
    const text = (await file.text()).trim();
    try {
        const parsed: unknown = JSON.parse(text);
        return (Array.isArray(parsed) ? parsed : Object.keys(parsed as object)).map(String);
    } catch {
        return text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    }
}
