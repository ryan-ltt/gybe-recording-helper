// Drag and drop for tiles. A mouse picks a tile up once it moves a few pixels;
// a finger presses and holds, so a swipe still scrolls the page. The tile follows
// the pointer as a "ghost"; the page scrolls when it nears the top or bottom.
export type DragHooks = {
    /** The element a drag starting on `target` would carry, if any. */
    pick: (target: Element) => HTMLElement | null;
    /** The pointer moved (or the page scrolled under it) during a drag. */
    over: (x: number, y: number, ghost: HTMLElement) => void;
    drop: (x: number, y: number) => void;
    /** After a drop or a cancel: clear any marks. */
    end: () => void;
};

const MOUSE_SLOP = 5, TOUCH_SLOP = 8, HOLD_MS = 300, EDGE = 48;

type Pending = { el: HTMLElement; x: number; y: number; timer: number };
type Active = { el: HTMLElement; ghost: HTMLElement; dx: number; dy: number; x: number; y: number; raf: number };

/** One drag at a time: started, moved and stopped by the mouse or touch wiring below. */
class Drag {
    pending: Pending | null = null;
    active: Active | null = null;
    private readonly hooks: DragHooks;
    constructor(hooks: DragHooks) { this.hooks = hooks; }

    pick(target: EventTarget | null): HTMLElement | null { return target instanceof Element ? this.hooks.pick(target) : null; }

    begin(el: HTMLElement, x: number, y: number): void {
        this.pending = null;
        const r = el.getBoundingClientRect();
        const ghost = el.cloneNode(true) as HTMLElement;
        ghost.removeAttribute('id');
        ghost.classList.add('drag-ghost');
        ghost.style.width = `${r.width}px`;
        document.body.append(ghost);
        el.classList.add('drag-source');
        document.documentElement.classList.add('dragging-tiles');
        this.active = { el, ghost, dx: x - r.left, dy: y - r.top, x, y, raf: requestAnimationFrame(() => { this.scroll(); }) };
        this.move(x, y);
    }
    move(x: number, y: number): void {
        const a = this.active;
        if (!a) return;
        a.x = x; a.y = y;
        a.ghost.style.left = `${x - a.dx}px`;
        a.ghost.style.top = `${y - a.dy}px`;
        this.hooks.over(x, y, a.ghost);
    }
    /** Near the top or bottom of the window, scroll towards it, faster the closer. */
    private scroll(): void {
        const a = this.active;
        if (!a) return;
        const speed = a.y < EDGE ? -(EDGE - a.y) / 3 : a.y > innerHeight - EDGE ? (a.y - innerHeight + EDGE) / 3 : 0;
        if (speed !== 0) { window.scrollBy(0, speed); this.hooks.over(a.x, a.y, a.ghost); }
        a.raf = requestAnimationFrame(() => { this.scroll(); });
    }
    stop(drop: boolean): void {
        if (this.pending) clearTimeout(this.pending.timer);
        this.pending = null;
        const a = this.active;
        if (!a) return;
        this.active = null;
        cancelAnimationFrame(a.raf);
        a.ghost.remove();
        a.el.classList.remove('drag-source');
        document.documentElement.classList.remove('dragging-tiles');
        if (drop) this.hooks.drop(a.x, a.y);
        this.hooks.end();
    }
}

function wireMouse(root: HTMLElement, d: Drag): void {
    let swallowClick = false;
    root.addEventListener('pointerdown', e => {
        if (e.pointerType === 'touch' || e.button !== 0) return;
        const el = d.pick(e.target);
        if (el) d.pending = { el, x: e.clientX, y: e.clientY, timer: 0 };
    });
    document.addEventListener('pointermove', e => {
        if (e.pointerType === 'touch') return;
        if (d.active) d.move(e.clientX, e.clientY);
        else if (d.pending && Math.hypot(e.clientX - d.pending.x, e.clientY - d.pending.y) > MOUSE_SLOP) d.begin(d.pending.el, e.clientX, e.clientY);
    });
    document.addEventListener('pointerup', e => {
        if (e.pointerType === 'touch') return;
        if (d.active) { swallowClick = true; setTimeout(() => { swallowClick = false; }, 0); }
        d.stop(true);
    });
    // the click that ends a mouse drag isn't a tap on the tile
    document.addEventListener('click', e => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); swallowClick = false; } }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && d.active) d.stop(false); });
}

function wireTouch(root: HTMLElement, d: Drag): void {
    root.addEventListener('touchstart', e => {
        const t = e.touches[0], el = d.pick(e.target);
        if (!t || e.touches.length > 1 || !el) return;
        const x = t.clientX, y = t.clientY;
        d.pending = { el, x, y, timer: window.setTimeout(() => { d.begin(el, x, y); }, HOLD_MS) };
    }, { passive: true });
    root.addEventListener('touchmove', e => {
        const t = e.touches[0];
        if (!t) return;
        if (d.pending && Math.hypot(t.clientX - d.pending.x, t.clientY - d.pending.y) > TOUCH_SLOP) d.stop(false);   // a scroll, not a hold
        if (!d.active) return;
        e.preventDefault();
        d.move(t.clientX, t.clientY);
    }, { passive: false });
    root.addEventListener('touchend', e => {
        if (d.active) e.preventDefault();   // a drop, not a tap
        d.stop(true);
    });
    root.addEventListener('touchcancel', () => { d.stop(false); });
    // a long press would otherwise open the browser's menu, or start selecting text
    root.addEventListener('contextmenu', e => { if (d.pending !== null || d.active !== null) e.preventDefault(); });
}

export function dragTiles(root: HTMLElement, hooks: DragHooks): void {
    const d = new Drag(hooks);
    wireMouse(root, d);
    wireTouch(root, d);
}
