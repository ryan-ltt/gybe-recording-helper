// Lengths: per-song play counts and hand-timed lengths, and show (recording)
// lengths. #lengths?song=moya opens a song; #lengths?view=shows the show lengths.
import { $, $input, compare, defineActions, html, on, setHtml, show, val, type Html } from './dom.ts';
import { defineView, setQuery } from './router.ts';
import { formatDuration, normalizeSong, SONGS } from './songs.ts';
import { isSoundcheck, plainDate, shows, today, type Show } from './state.ts';

type LengthsView = { kind: 'songs' } | { kind: 'song'; song: string } | { kind: 'shows' };
type Point = { date: string; show: Show; len: number };
type SongRow = { song: string; plays: string[]; timed: Point[] };

let view: LengthsView = { kind: 'songs' };
let sort: { key: Column; dir: 1 | -1 } = { key: 'played', dir: -1 };
let chart: Point[] | null = null;   // what the chart plots, to redraw on resize

/** Each song's plays (once per show) and timed performances, up to today. */
let rowsCache: SongRow[] | null = null;
function songRows(): SongRow[] {
    if (rowsCache) return rowsCache;
    const by = new Map<string, SongRow>(SONGS.map(song => [song, { song, plays: [], timed: [] }]));
    for (const s of shows) {
        const date = plainDate(s.date);
        if (date > today()) continue;
        const seen = new Set<string>();
        s.songs.forEach((raw, i) => {
            const c = isSoundcheck(raw) ? null : normalizeSong(raw);
            const row = c === null ? undefined : by.get(c);
            if (c === null || !row || seen.has(c)) return;
            seen.add(c);
            row.plays.push(date);
            const len = s.song_lengths?.[i];
            if (len !== null && len !== undefined && len > 0) row.timed.push({ date, show: s, len });
        });
    }
    rowsCache = [...by.values()].filter(r => r.plays.length > 0);
    return rowsCache;
}

function median(values: readonly number[]): number | null {
    const v = [...values].sort((a, b) => a - b), m = Math.floor(v.length / 2);
    if (v.length === 0) return null;
    return v.length % 2 === 1 ? v[m] ?? null : Math.round(((v[m - 1] ?? 0) + (v[m] ?? 0)) / 2);
}

const COLUMNS = {
    song: { label: 'song', title: '' }, played: { label: 'played', title: '' }, first: { label: 'first', title: '' }, last: { label: 'last', title: '' },
    typical: { label: 'typical', title: 'median length of timed performances' }, shortest: { label: 'shortest', title: '' },
    longest: { label: 'longest', title: '' }, timed: { label: 'timed', title: 'how many performances were manually timed' },
} as const;
type Column = keyof typeof COLUMNS;
const DURATION: ReadonlySet<Column> = new Set(['typical', 'shortest', 'longest']);
type Summary = Record<Column, string | number | null>;

function summary(r: SongRow): Summary {
    const lens = r.timed.map(t => t.len), dates = [...r.plays].sort();
    return {
        song: r.song, played: r.plays.length, first: dates[0] ?? null, last: dates.at(-1) ?? null, typical: median(lens),
        shortest: lens.length > 0 ? Math.min(...lens) : null, longest: lens.length > 0 ? Math.max(...lens) : null, timed: lens.length,
    };
}

const tile = (label: string, value: string | number | null): Html =>
    html`<div class="tile"><div class="tile-value">${value ?? '—'}</div><div class="tile-label">${label}</div></div>`;
const perf = (p: Point): Html => html`<li><a class="plain-link" href="#shows?show=${encodeURIComponent(p.show.date)}" title="open in shows">
    <span class="perf-len">${formatDuration(p.len)}</span><span>${p.date}</span><span class="dim perf-venue">${p.show.venue}</span></a></li>`;
const extremes = (byLen: readonly Point[]): Html => html`${byLen.length > 0 && html`<div class="perf-lists">
    <div><div class="list-title">longest</div><ol class="perfs">${byLen.slice(0, 5).map(perf)}</ol></div>
    <div><div class="list-title">shortest</div><ol class="perfs">${byLen.slice(-5).reverse().map(perf)}</ol></div></div>`}`;

function table(): Html {
    const q = $input('lengthsFilter').value.toLowerCase().trim();
    const rows = songRows().map(summary).filter(r => String(r.song).includes(q));
    const { key, dir } = sort;
    rows.sort((a, b) => {
        const x = a[key], y = b[key], bySong = String(a.song).localeCompare(String(b.song));
        if (x === null || y === null) return x === y ? bySong : x === null ? 1 : -1;   // blanks always last
        return compare(dir * (typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y)), bySong);
    });
    if (rows.length === 0) return html`<p class="no-results">no songs match.</p>`;
    const cols = Object.keys(COLUMNS) as Column[];
    const num = (c: Column): string => c === 'song' || c === 'first' || c === 'last' ? '' : 'num';
    return html`<div class="table-wrap"><table class="stats-table">
        <thead><tr>${cols.map(c => html`<th class="${num(c)}" title="${COLUMNS[c].title}" ${on('click', 'lengthsSort', c)}>${COLUMNS[c].label}${c === key && (dir > 0 ? ' ▲' : ' ▼')}</th>`)}</tr></thead>
        <tbody>${rows.map(r => html`<tr ${on('click', 'lengthsSong', String(r.song))}>${cols.map(c => {
            const v = r[c];
            return html`<td class="${num(c)}${c === 'song' ? ' song' : ''}">${v === null ? html`<span class="dim">—</span>` : DURATION.has(c) ? formatDuration(Number(v)) : v}</td>`;
        })}</tr>`)}</tbody></table></div>
        <p class="stats-note">typical: median length of timed performances. timed: how many performances were manually timed<br>
            song lengths are timed by hand. shows since 2010 include outro drone in the last song</p>`;
}

function songDetail(song: string): Html {
    const r = songRows().find(x => x.song === song);
    if (!r) return html`<p class="no-results">no plays of ${song}.</p>`;
    const s = summary(r);
    chart = r.timed.length >= 2 ? r.timed : null;
    return html`<div class="breadcrumb"><a href="#lengths">← all songs</a></div><h2>${song}</h2>
        <div class="tiles">${tile('played', s.played)}${tile('first', s.first)}${tile('last', s.last)}${tile('typical length', s.typical === null ? null : formatDuration(Number(s.typical)))}</div>
        ${chart ? html`<div class="chart-title">length of each timed performance <span class="dim">(${r.timed.length} of ${s.played})</span></div><div class="chart" id="lengthsChart"></div>`
            : html`<p class="note small dim">not enough timed performances to chart.</p>`}
        ${extremes([...r.timed].sort((a, b) => b.len - a.len))}`;
}

// A show's length is its preferred recording's on archive.org: intro tape, encore
// break and, since 2010, the outro drone included; an incomplete recording is short.
function showLengths(): Html {
    const points = shows.filter(s => s.length !== undefined && s.length > 0 && plainDate(s.date) <= today())
        .map(s => ({ date: plainDate(s.date), show: s, len: s.length ?? 0 }));
    if (points.length === 0) return html`<p class="no-results">no show lengths yet.</p>`;
    chart = points;
    const byLen = [...points].sort((a, b) => b.len - a.len);
    const years = new Map<string, number[]>();
    for (const p of points) years.set(p.date.slice(0, 4), [...(years.get(p.date.slice(0, 4)) ?? []), p.len]);
    return html`<div class="tiles">${tile('shows', points.length)}${tile('typical show', formatDuration(median(points.map(p => p.len))))}
            ${tile('longest', formatDuration(byLen[0]?.len))}${tile('shortest', formatDuration(byLen.at(-1)?.len))}</div>
        <div class="chart-title">length of each show <span class="dim">(${points.length} shows with a recording)</span></div><div class="chart" id="lengthsChart"></div>
        ${extremes(byLen)}
        <div class="list-title">by year</div>
        <div class="table-wrap"><table class="stats-table static">
            <thead><tr><th>year</th><th class="num">shows</th><th class="num">typical</th><th class="num">shortest</th><th class="num">longest</th></tr></thead>
            <tbody>${[...years].sort(([a], [b]) => a.localeCompare(b)).map(([y, v]) => html`<tr><td>${y}</td><td class="num">${v.length}</td>
                <td class="num">${formatDuration(median(v))}</td><td class="num">${formatDuration(Math.min(...v))}</td><td class="num">${formatDuration(Math.max(...v))}</td></tr>`)}</tbody>
        </table></div>
        <p class="note small dim">a show's length is the length of its recording on archive.org (the preferred recording if one is set), so it includes the outro drone. incomplete recordings are included.</p>`;
}

function render(): void {
    chart = null;
    setHtml('lengthsTabs', html`<div class="opt-tabs">${(['songs', 'shows'] as const).map(k =>
        html`<button class="opt-tab${(view.kind === 'shows') === (k === 'shows') ? ' active' : ''}" ${on('click', 'lengthsView', k)}>${k}</button>`)}</div>`);
    show('lengthsFilterRow', view.kind === 'songs');
    setHtml('lengthsContent', view.kind === 'shows' ? showLengths() : view.kind === 'song' ? songDetail(view.song) : table());
    void drawChart();
}

// Length over time, one dot per performance. Hover finds the nearest dot, so small dots needn't be hit dead-centre.
async function drawChart(): Promise<void> {
    const box = document.getElementById('lengthsChart');
    if (!chart || !box) return;
    const d3 = await import('d3');
    box.replaceChildren();
    const W = box.clientWidth > 0 ? box.clientWidth : 700, H = 260, m = { top: 12, right: 16, bottom: 28, left: 44 };
    const data = chart.map(p => ({ ...p, t: new Date(`${p.date}T00:00:00`) })).sort((a, b) => a.t.getTime() - b.t.getTime());
    const x = d3.scaleTime().domain(d3.extent(data, d => d.t) as [Date, Date]).nice().range([m.left, W - m.right]);
    // ticks on whole-minute steps (d3's "nice" seconds give 8m, 17m, 25m)
    const maxMin = (d3.max(data, d => d.len) ?? 0) * 1.08 / 60;
    const step = maxMin > 120 ? 30 : maxMin > 40 ? 10 : 5, top = Math.ceil(maxMin / step) * step;
    const y = d3.scaleLinear().domain([0, top * 60]).range([H - m.bottom, m.top]);
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H)
        .attr('role', 'img').attr('aria-label', `length of each timed performance, ${data.length} points`);
    const ticks = d3.range(0, top + 1, step).map(min => min * 60);
    svg.append('g').attr('class', 'chart-grid').selectAll('line').data(ticks).join('line')
        .attr('x1', m.left).attr('x2', W - m.right).attr('y1', d => y(d)).attr('y2', d => y(d));
    const label = (sec: number): string => { const min = Math.round(sec / 60); return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 > 0 ? String(min % 60).padStart(2, '0') : ''}`; };
    svg.append('g').attr('class', 'chart-axis').attr('transform', `translate(${m.left},0)`)
        .call(d3.axisLeft(y).tickValues(ticks).tickSize(0).tickPadding(8).tickFormat(d => label(Number(d))))
        .call(g => { g.select('.domain').remove(); });
    svg.append('g').attr('class', 'chart-axis').attr('transform', `translate(0,${H - m.bottom})`)
        .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(W / 90))).tickSizeOuter(0).tickPadding(6));
    const dots = svg.append('g').selectAll('circle').data(data).join('circle').attr('class', 'chart-dot').attr('cx', d => x(d.t)).attr('cy', d => y(d.len)).attr('r', 4);
    const tip = d3.select(box).append('div').attr('class', 'graph-tooltip').style('display', 'none');
    const delaunay = d3.Delaunay.from(data, d => x(d.t), d => y(d.len));
    const nearest = (e: PointerEvent | MouseEvent): (typeof data)[number] | null => {
        const [px, py] = d3.pointer(e);
        const d = data[delaunay.find(px, py)];
        return d && Math.hypot(x(d.t) - px, y(d.len) - py) <= 24 ? d : null;
    };
    const hide = (): void => { svg.style('cursor', null); tip.style('display', 'none'); dots.classed('active', false).attr('r', 4); };
    svg.on('click', (e: MouseEvent) => { const d = nearest(e); if (d) location.hash = `#shows?show=${encodeURIComponent(d.show.date)}`; });
    svg.on('pointermove', (e: PointerEvent) => {
        const d = nearest(e);
        if (!d) { hide(); return; }
        svg.style('cursor', 'pointer');
        dots.classed('active', p => p === d).attr('r', p => p === d ? 6 : 4);
        tip.style('display', 'block').html(html`<strong>${formatDuration(d.len)}</strong><div>${d.date}</div><div class="dim">${d.show.venue}</div><div class="dim small">click to open show</div>`.value);
        // beside the point, flipping sides so it never covers the point itself
        const el = tip.node(), scale = box.clientWidth / W, px = x(d.t) * scale, py = y(d.len) * scale;
        if (!el) return;
        tip.style('left', `${px + 14 + el.offsetWidth <= box.clientWidth ? px + 14 : px - 14 - el.offsetWidth}px`)
            .style('top', `${py - el.offsetHeight - 10 >= 0 ? py - el.offsetHeight - 10 : py + 10}px`);
    }).on('pointerleave', hide);
}
window.addEventListener('resize', () => { void drawChart(); });

defineView('lengths', p => {
    const song = p.get('song');
    view = p.get('view') === 'shows' ? { kind: 'shows' } : song !== null && song !== '' ? { kind: 'song', song } : { kind: 'songs' };
    render();
});

const goTo = (v: LengthsView): void => {
    view = v;
    setQuery('lengths', v.kind === 'shows' ? new URLSearchParams({ view: 'shows' }) : v.kind === 'song' ? new URLSearchParams({ song: v.song }) : null);
    render();
    if (v.kind === 'song') $('view-lengths').scrollIntoView({ block: 'start' });
};

export const lengthsActions = defineActions({
    lengthsView: el => { goTo(val(el) === 'shows' ? { kind: 'shows' } : { kind: 'songs' }); },
    lengthsSong: el => { goTo({ kind: 'song', song: val(el) }); },
    lengthsSort: el => {
        const key = val(el) as Column;
        sort = sort.key === key ? { key, dir: sort.dir === 1 ? -1 : 1 } : { key, dir: key === 'song' || key === 'first' ? 1 : -1 };
        render();
    },
    lengthsFilter: render,
});
