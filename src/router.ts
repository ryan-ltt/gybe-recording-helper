// Hash routing. The hash names a view plus that view's state as a query:
// #song-finder?songs=moya,glacier, #shows?show=2003-07-15, #profile.
// Every view remembers its own query while you are elsewhere.
import { db, loaded } from './state.ts';
import { toast } from './dom.ts';

export const GROUPS = {
    explore: ['song-finder', 'shows', 'discover', 'lengths'],
    community: ['picks', 'best-versions', 'users', 'tapers', 'predictions'],
} as const;
export type Group = keyof typeof GROUPS;
export type View = (typeof GROUPS)[Group][number] | 'profile' | 'settings' | 'changelog' | 'bands';
const VIEWS: readonly View[] = [...GROUPS.explore, ...GROUPS.community, 'profile', 'settings', 'changelog', 'bands'];
// hashes the tabs used to have, so old links and bookmarks still land right
const RENAMED: Partial<Record<string, View>> = { finder: 'song-finder', eras: 'shows', length: 'lengths', versions: 'best-versions' };

export const isView = (s: string): s is View => (VIEWS as readonly string[]).includes(s);
export const groupOf = (v: View): Group | null =>
    (Object.keys(GROUPS) as Group[]).find(g => (GROUPS[g] as readonly string[]).includes(v)) ?? null;

/** Renders a view; `entered` is false when it was already showing (a refresh, or a new query). */
type ViewHandler = (params: URLSearchParams, entered: boolean) => void | Promise<void>;
const handlers = new Map<View, ViewHandler>();
const queries = new Map<View, string>();
const lastInGroup = new Map<Group, View>();
let current: View | null = null;

export const defineView = (view: View, show: ViewHandler): void => { handlers.set(view, show); };
const href = (v: View): string => { const q = queries.get(v) ?? ''; return q === '' ? `#${v}` : `#${v}?${q}`; };

/** Record a view's state and show it in the address bar if the view is open. */
export function setQuery(view: View, params: URLSearchParams | null): void {
    const q = params?.toString().replace(/%2C/gi, ',') ?? '';   // commas are safe in a hash
    if (q) queries.set(view, q); else queries.delete(view);
    if (current === view) history.replaceState(null, '', href(view));

}
export const query = (view: View): URLSearchParams => new URLSearchParams(queries.get(view) ?? '');

/** Switch to a view (with its remembered state unless `params` is given). */
export async function go(view: View, params?: URLSearchParams): Promise<void> {
    if (params) setQuery(view, params);
    const entered = current !== view;
    current = view;
    const group = groupOf(view);
    if (group) lastInGroup.set(group, view);
    document.querySelectorAll<HTMLElement>('.tab-btn').forEach(b => { b.classList.toggle('active', b.dataset['v'] === group); });
    document.querySelectorAll<HTMLElement>('.subtab-btn').forEach(b => {
        const tab = b.dataset['v'] ?? '';
        b.hidden = group === null || !(GROUPS[group] as readonly string[]).includes(tab);
        b.classList.toggle('active', tab === view);
    });
    document.querySelectorAll<HTMLElement>('.view').forEach(p => { p.hidden = p.id !== `view-${view}`; });
    revealSubtab();
    history.replaceState(null, '', href(view));
    await loaded;
    await handlers.get(view)?.(query(view), entered);
}

/** On phones the sub-tabs scroll sideways (style.css): bring the open one into view. */
function revealSubtab(): void {
    const strip = document.querySelector<HTMLElement>('.subtabs'), tab = strip?.querySelector<HTMLElement>('.subtab-btn.active');
    if (!strip || !tab || strip.scrollWidth <= strip.clientWidth) return;
    const s = strip.getBoundingClientRect(), t = tab.getBoundingClientRect();
    if (t.left < s.left || t.right > s.right) strip.scrollLeft += t.left - s.left - (s.width - t.width) / 2;
}

export const goGroup =(g: Group): Promise<void> => go(lastInGroup.get(g) ?? GROUPS[g][0]);
export const refresh = (): Promise<void> => go(current ?? 'song-finder');

/** Open whatever the URL describes: on load and whenever the hash changes. */
export function applyHash(): void {
    const raw = location.hash.slice(1);
    const fail = (e: unknown): void => { toast(String(e)); };
    if (/access_token=|type=recovery|error=/.test(raw)) {
        // a sign-in link: let supabase-js read it before the URL is rewritten
        db.auth.getSession().then(refresh).catch(fail);
        return;
    }
    const [name = '', q = ''] = raw.split('?');
    const view = RENAMED[name] ?? (isView(name) ? name : 'song-finder');
    go(view, new URLSearchParams(q)).catch(fail);
}

/** Old pages (/profile/, /bands.html…) redirect to /?view=NAME&… (see vercel.json). */
export function adoptSearchView(): void {
    const params = new URLSearchParams(location.search);
    const view = params.get('view');
    if (view === null || !isView(view)) return;
    params.delete('view');
    const keepHash = /access_token=|type=recovery/.test(location.hash) ? location.hash : '';
    queries.set(view, params.toString());
    history.replaceState(null, '', `/${keepHash || href(view)}`);
    if (keepHash) current = view;
}
