// Discover: recommend shows most similar to, or most different from, a seed
// show or the average setlist of the shows you've listened to.
import { $, $input, compare, defineActions, html, on, plural, readDates, setHtml, show, val, type Html } from './dom.ts';
import type { Selection } from 'd3';
import { defineView } from './router.ts';
import { moreButton, PAGE, showCard } from './render.ts';
import { auth, shows, songSets, tracking, type Show } from './state.ts';

type Seed =
    | { kind: 'show'; i: number; songs: ReadonlySet<string> }
    | { kind: 'average'; weights: ReadonlyMap<string, number>; totalWeight: number; count: number };
type Scored = { i: number; similarity: number; shared: number };
type Mode = 'similar' | 'different';

let seedIdx: number | null = null;
let accountDates = new Set<string>();   // dates the account checkbox added

const label = (s: Show): string => `${s.date} - ${s.venue}`;
const DATE = /(\d{4}-\d{2}-\d{2}[a-z]?)/;
const listedDates = (): Set<string> => new Set($input('listenedPaste').value.split(/\r?\n/).flatMap(l => DATE.exec(l.trim())?.[1] ?? []));
const radio = (name: string): string => document.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? '';
const mode = (): Mode => radio('discoverMode') === 'similar' ? 'similar' : 'different';

function updateCount(): void {
    const n = listedDates().size;
    $('listenedCount').textContent = n > 0 ? `${n} shows` : '';
    show('listenedDownload', n > 0);
}
function appendDates(dates: readonly string[]): void {
    const ta = $input('listenedPaste');
    ta.value = [ta.value.trim(), ...dates].filter(Boolean).join('\n');
    updateCount();
}
function renderSeed(): void {
    const s = seedIdx === null ? undefined : shows[seedIdx];
    setHtml('seedDisplay', s ? html`<div class="seed-tag">${label(s)}<button class="link-btn" ${on('click', 'discoverSeed', '')}>×</button></div>` : html``);
}

/** The seed to compare against: the chosen show, or the average of the listened shows. */
function seedOf(excluded: ReadonlySet<string>): Seed | string {
    if (seedIdx !== null) {
        const songs = songSets[seedIdx] ?? new Set<string>();
        return songs.size > 0 ? { kind: 'show', i: seedIdx, songs } : 'that show has no known setlist, so there is nothing to compare. pick another seed.';
    }
    if (excluded.size === 0) return 'pick a seed show or add shows to your listened list.';
    const counts = new Map<string, number>();
    let count = 0;
    shows.forEach((s, i) => {
        const set = songSets[i];
        if (!excluded.has(s.date) || !set || set.size === 0) return;   // no known setlist: nothing to average
        count++;
        for (const song of set) counts.set(song, (counts.get(song) ?? 0) + 1);
    });
    if (count === 0) return 'no shows found.';
    const weights = new Map([...counts].map(([song, n]) => [song, n / count]));
    return { kind: 'average', weights, totalWeight: [...weights.values()].reduce((a, b) => a + b, 0), count };
}

/** Cosine similarity of song sets (weighted by the average's play rates). */
function score(seed: Seed, songs: ReadonlySet<string>): { similarity: number; shared: number } {
    let overlap = 0, shared = 0;
    for (const s of songs) {
        const w = seed.kind === 'show' ? Number(seed.songs.has(s)) : seed.weights.get(s) ?? 0;
        if (w > 0) { overlap += w; shared++; }
    }
    const size = seed.kind === 'show' ? seed.songs.size : seed.totalWeight;
    return { similarity: overlap / Math.sqrt(size * songs.size), shared };
}

const scoreLabel = (c: Scored, m: Mode): string => m === 'similar'
    ? `${Math.round(c.similarity * 100)}% similar · ${plural(c.shared, 'song')} in common`
    : `${Math.round((1 - c.similarity) * 100)}% different${c.shared > 0 ? ` · ${plural(c.shared, 'song')} in common` : ''}`;

function averageSetlist(seed: Seed): Html {
    if (seed.kind === 'show') return html``;
    const rows = [...seed.weights].sort((a, b) => b[1] - a[1]);
    return html`<details class="avg-setlist"><summary>average setlist (${seed.count} shows, ${rows.length} songs)</summary>
        <div class="avg-rows">${rows.map(([song, w]) => html`<div class="stat-row"><span class="stat-name">${song}</span>
            <span class="stat-bar"><span style="width:${Math.round(w * 100)}%"></span></span><span class="stat-count">${Math.round(w * 100)}%</span></div>`)}</div></details>`;
}

function hideGraph(): void { for (const id of ['discoverGraph', 'discoverGraphControls', 'discoverGraphCard']) show(id, false); }

async function recommend(): Promise<void> {
    hideGraph();
    const excluded = listedDates();
    if (seedIdx !== null) excluded.add(shows[seedIdx]?.date ?? '');
    const seed = seedOf(excluded);
    if (typeof seed === 'string') { setHtml('discoverResults', html`<p class="no-results">${seed}</p>`); return; }
    const m = mode(), recordedOnly = $input('discoverRecordings').checked;
    const dir = m === 'similar' ? -1 : 1;
    // shows with no known setlist can't be compared (scoring them 0 listed them as "100% different")
    const scored = shows.flatMap((s, i): Scored[] => {
        const songs = songSets[i];
        return excluded.has(s.date) || (recordedOnly && s.recordings.length === 0) || !songs || songs.size === 0 ? [] : [{ i, ...score(seed, songs) }];
    }).sort((a, b) => compare(dir * (a.similarity - b.similarity), (shows[b.i]?.date ?? '').localeCompare(shows[a.i]?.date ?? '')));
    if (scored.length === 0) { setHtml('discoverResults', html`<p class="no-results">no shows found.</p>`); return; }
    if (radio('discoverView') === 'graph') { setHtml('discoverResults', averageSetlist(seed)); await graph(seed, scored); return; }
    list = { seed, scored, m };
    shown = PAGE;
    renderList();
}

// The ranked list, a page at a time: it used to be every show at once, about 220,000px tall on a phone.
let list: { seed: Seed; scored: readonly Scored[]; m: Mode } | null = null;
let shown = PAGE;
function renderList(): void {
    if (!list) return;
    const { seed, scored, m } = list, what = seed.kind === 'show' ? 'your seed' : 'your average setlist';
    setHtml('discoverResults', html`<h2>${m === 'similar' ? `most similar to ${what}` : `most different from ${what}`} (${scored.length} found)</h2>
        ${averageSetlist(seed)}${scored.slice(0, shown).map(c => { const s = shows[c.i]; return s && showCard(s, scoreLabel(c, m)); })}
        ${moreButton(scored.length - shown, 'discoverMore')}`);
}

// ─── Graph ─────────────────────────────────────────────────────────────────
// Node colours by era; each band runs from the year after the previous band's
// end through its own, labelled with the years that actually have shows.
const BANDS = [[1999, '#e74c3c'], [2003, '#e67e22'], [2012, '#f1c40f'], [2016, '#27ae60'], [2019, '#16a085'], [2023, '#2980b9'], [Infinity, '#8e44ad']] as const;
const bandOf = (date: string): number => BANDS.findIndex(([upTo]) => Number(date.slice(0, 4)) <= upTo);

type GNode = { show: Show | null; c: Scored | null; x?: number; y?: number };   // show null: the average seed

/** The shown show nearest a point, within `radius`: the dots (about 4px across on a zoomed-out phone) needn't be hit dead-centre. */
function nearest(nodes: readonly GNode[], [px, py]: [number, number], radius: number, minSimilarity: number): GNode | null {
    let near: GNode | null = null, best = radius;
    for (const n of nodes) {
        const d = Math.hypot((n.x ?? 0) - px, (n.y ?? 0) - py);
        if (n.show && (!n.c || n.c.similarity >= minSimilarity) && d <= best) { near = n; best = d; }
    }
    return near;
}

async function graph(seed: Seed, scored: readonly Scored[]): Promise<void> {
    const d3 = await import('d3');
    const box = $('discoverGraph');
    box.innerHTML = '';
    show('discoverGraph', true);
    show('discoverGraphControls', true);
    const W = box.clientWidth > 0 ? box.clientWidth : 700;
    // On a phone the box is shorter (style.css). The graph is laid out at a desktop size (L) and starts zoomed out
    // to fit, so it looks the same as on a computer; pinch to zoom in.
    const phone = W < 600, H = phone ? box.clientHeight : 600, L = phone ? { w: 700, h: 600 } : { w: W, h: H };
    const nodes: GNode[] = [{ show: seed.kind === 'show' ? shows[seed.i] ?? null : null, c: null }, ...scored.map(c => ({ show: shows[c.i] ?? null, c }))];
    const links = nodes.slice(1).map((n, k) => ({ source: 0, target: k + 1, weight: n.c?.similarity ?? 0 }));
    const svg = d3.select(box).append('svg').attr('width', W).attr('height', H);
    const g = svg.append('g');
    const zoom = d3.zoom<SVGSVGElement, unknown>().scaleExtent([0.3, 4]).on('zoom', (e: { transform: string }) => { g.attr('transform', e.transform); });
    svg.call(zoom);
    if (phone) { const k = Math.min(W / L.w, H / L.h); zoom.transform(svg, d3.zoomIdentity.translate((W - L.w * k) / 2, (H - L.h * k) / 2).scale(k)); }
    const line = g.append('g').selectAll('line').data(links).join('line').attr('class', 'graph-edge').attr('stroke-width', d => 1 + d.weight * 2);
    const dot = g.append('g').selectAll('circle').data(nodes).join('circle')
        .attr('r', d => d.c ? 8 : 12).attr('class', d => d.c ? 'graph-node' : 'graph-node seed')
        .attr('fill', d => d.show ? BANDS[bandOf(d.show.date)]?.[1] ?? '#aaa' : '#aaa');
    const tip = d3.select(box).append('div').attr('class', 'graph-tooltip').style('display', 'none');
    dot.on('mouseover', (_, d) => {
        tip.style('display', 'block').html(d.show ? html`<strong>${d.show.date}</strong><br>${d.show.venue}`.value
            : html`<strong>avg. setlist</strong><br>${seed.kind === 'average' ? seed.count : 0} listened shows`.value);
    }).on('mousemove', (e: MouseEvent) => {
        const r = box.getBoundingClientRect(), x = e.clientX - r.left;
        tip.style('left', `${x + 212 > W ? x - 220 : x + 12}px`).style('top', `${e.clientY - r.top - 20}px`);
    }).on('mouseout', () => { tip.style('display', 'none'); });
    // a click or tap opens the nearest show (see nearest); anywhere else closes the card
    let minSimilarity = 0.5;
    svg.on('click', (e: MouseEvent) => {
        const el = svg.node(), t = el ? d3.zoomTransform(el) : d3.zoomIdentity;
        const n = el ? nearest(nodes, t.invert(d3.pointer(e, el)), 24 / t.k, minSimilarity) : null;
        if (n?.show) setHtml('discoverGraphCard', showCard(n.show, n.c ? scoreLabel(n.c, 'similar') : '', n.c && seed.kind === 'show' ? seed.songs : new Set()));
        show('discoverGraphCard', n !== null);
    });
    threshold = (t: number): void => {
        minSimilarity = t;
        dot.attr('visibility', d => !d.c || d.c.similarity >= t ? 'visible' : 'hidden');
        line.attr('visibility', d => d.weight >= t ? 'visible' : 'hidden');
    };
    $input('discoverThreshold').value = '50';
    $('discoverThresholdLabel').textContent = '50%';
    threshold(0.5);
    d3.forceSimulation(nodes)
        .force('link', d3.forceLink(links).strength(1).distance(d => 20 + (1 - d.weight) * 350))
        .force('charge', d3.forceManyBody().strength(-15))
        .force('center', d3.forceCenter(L.w / 2, L.h / 2))
        .force('collision', d3.forceCollide(16))
        .on('tick', () => {
            const at = (n: number | GNode, k: 'x' | 'y'): number => typeof n === 'number' ? 0 : n[k] ?? 0;
            line.attr('x1', d => at(d.source, 'x')).attr('y1', d => at(d.source, 'y')).attr('x2', d => at(d.target, 'x')).attr('y2', d => at(d.target, 'y'));
            dot.attr('cx', d => d.x ?? 0).attr('cy', d => d.y ?? 0);
        });
    drawLegend(svg);
}

/** The era colours, top left, labelled with the years that have shows. */
function drawLegend(svg: Selection<SVGSVGElement, unknown, null, undefined>): void {
    const years = new Set(shows.map(s => Number(s.date.slice(0, 4))));
    const legend = svg.append('g').attr('class', 'graph-legend').attr('transform', 'translate(10, 10)');
    BANDS.forEach(([upTo, color], i) => {
        const inBand = [...years].filter(y => y <= upTo && y > (BANDS[i - 1]?.[0] ?? 0)).sort();
        const row = legend.append('g').attr('transform', `translate(0, ${i * 18})`);
        row.append('circle').attr('r', 6).attr('cx', 6).attr('cy', 6).attr('fill', color);
        row.append('text').attr('x', 16).attr('y', 11).text(`${inBand[0] ?? ''}–${inBand.at(-1) ?? ''}`);
    });
}
let threshold = (_t: number): void => undefined;

// ─── View ──────────────────────────────────────────────────────────────────
function useAccount(on_: boolean): void {
    localStorage.setItem('discoverUseAccount', on_ ? '1' : '0');
    if (on_) {
        const have = listedDates();
        accountDates = new Set([...tracking].filter(([, t]) => t.listened).map(([d]) => d));
        appendDates([...accountDates].filter(d => !have.has(d)));
    } else {
        const ta = $input('listenedPaste');
        ta.value = ta.value.split(/\r?\n/).filter(l => !accountDates.has(DATE.exec(l.trim())?.[1] ?? '')).join('\n').trim();
        accountDates.clear();
        updateCount();
    }
}

defineView('discover', () => {
    show('discoverAccount', auth.kind === 'user');
    const box = $input('discoverUseAccount');
    if (auth.kind === 'user' && !box.checked && localStorage.getItem('discoverUseAccount') === '1') { box.checked = true; useAccount(true); }
    if (auth.kind === 'anon' && box.checked) { box.checked = false; useAccount(false); localStorage.removeItem('discoverUseAccount'); }
});

export const discoverActions = defineActions({
    discoverSearch: () => {
        const q = $input('showSearch').value.toLowerCase().trim();
        const matches = q === '' ? [] : shows.map((s, i) => ({ s, i })).filter(({ s }) => s.date.includes(q) || s.venue.toLowerCase().includes(q)).slice(0, 40);
        setHtml('showDropdown', html`${matches.map(({ s, i }) => html`<button class="dropdown-item${seedIdx === i ? ' active' : ''}" ${on('click', 'discoverSeed', i)}>${label(s)}</button>`)}`);
        show('showDropdown', matches.length > 0);
    },
    discoverSeed: el => { seedIdx = val(el) === '' ? null : Number(val(el)); $input('showSearch').value = ''; show('showDropdown', false); renderSeed(); },
    discoverListed: updateCount,
    discoverUpload: async el => { appendDates(await readDates(el as HTMLInputElement)); },
    discoverDownload: () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify([...listedDates()], null, 2)], { type: 'application/json' }));
        a.download = 'gybe-listened.json';
        a.click();
    },
    discoverAccount: el => { useAccount((el as HTMLInputElement).checked); },
    // the graph only shows similarity, among recorded shows
    discoverView: () => {
        const graphView = radio('discoverView') === 'graph';
        const rec = $input('discoverRecordings');
        if (graphView) rec.checked = true;
        rec.disabled = graphView;
        document.querySelectorAll<HTMLInputElement>('input[name="discoverMode"]').forEach(r => { r.disabled = graphView; if (graphView) r.checked = r.value === 'similar'; });
    },
    discoverRecommend: recommend,
    discoverMore: () => { shown += PAGE; renderList(); },
    discoverRandom: () => {
        hideGraph();
        const excluded = listedDates(), recordedOnly = $input('discoverRecordings').checked;
        const pool = shows.filter(s => !excluded.has(s.date) && (!recordedOnly || s.recordings.length > 0));
        const pick = pool[Math.floor(Math.random() * pool.length)];
        setHtml('discoverResults', pick ? html`<h2>random pick</h2>${showCard(pick, '')}` : html`<p class="no-results">no shows to pick from.</p>`);
    },
    discoverClear: () => {
        seedIdx = null;
        accountDates.clear();
        $input('showSearch').value = '';
        $input('listenedPaste').value = '';
        $input('discoverUseAccount').checked = false;
        renderSeed(); updateCount(); hideGraph();
        setHtml('discoverResults', html``);
    },
    discoverThreshold: el => {
        const v = (el as HTMLInputElement).value;
        $('discoverThresholdLabel').textContent = `${v}%`;
        threshold(Number(v) / 100);
    },
});
