"""GY!BE: setlists from gybecc.neocities.org, recordings from archive.org.

The daily update checks next, this and last year's gybecc pages for new shows,
retries shows still waiting for a setlist, and adds recordings uploaded to
archive.org since the last run. A recording for a date gybecc doesn't have yet
becomes a stub show (setlist_pending) until gybecc catches up."""
from __future__ import annotations

import re
import time
from datetime import datetime
from typing import Any, NotRequired, TypedDict

from . import enrich
from .common import (
    Found,
    Recording,
    Removed,
    Show,
    add_recordings,
    describe,
    fetch,
    metadata,
    prune,
    read_json,
    read_shows,
    read_text,
    search,
    strip_tags,
    write_json,
    write_text,
)

BASE = 'https://gybecc.neocities.org/gybecc/'
QUERY = 'creator:"Godspeed You! Black Emperor" collection:etree'
NEVER = frozenset({'gybe-asaod-cdrip-flac'})   # archive.org items that are not show recordings
MONTHS = {m: f'{i:02d}' for i, m in enumerate(['january', 'february', 'march', 'april', 'may', 'june', 'july',
                                                'august', 'september', 'october', 'november', 'december'], 1)}
YEAR_PAGES = ['95', '96', '97', '98', '99', '00', '01', '02', '03', '10', '11', '12', '13', '14', '15', '16', '17',
              '18', '19', '20', '22', '23', '24', '25', '26']
# shows whose page names don't follow the date pattern
SPECIAL_LINKS = {'11': [(BASE + '2011-04-24-matinee', '2011-04-24'), (BASE + '2011-04-24-soiree', '2011-04-24b')]}


def full_year(yy: str) -> str:
    return ('19' if int(yy) >= 90 else '20') + yy


def words(s: str) -> str:
    return re.sub(r'\s+', ' ', strip_tags(s)).strip()


# ─── Parsing gybecc ───────────────────────────────────────────────────────────
class Row(TypedDict):
    date: str
    venue: str
    note: str
    linked: bool   # has its own page (with the setlist)


def year_rows(page: str, yy: str) -> list[Row]:
    """Every show in a year page's table. Month header rows (COLSPAN=2) may restate the year."""
    year, month = full_year(yy), None
    rows: list[Row] = []
    for tr in re.split(r'<tr(?:\s[^>]*)?>', page, flags=re.I):
        cells = re.findall(r'<td[^>]*>([\s\S]*?)(?=<td|</tr>)', tr, re.I)
        if re.search(r'COLSPAN\s*=\s*["\s]?2', tr, re.I) and cells:
            text = strip_tags(cells[0]).lower()
            name = next((n for n in MONTHS if n in text), None)
            if name:
                month = MONTHS[name]
                year = (m.group(1) if (m := re.search(r'\b(19\d{2}|20\d{2})\b', text)) else year)
            continue
        day = re.sub(r'[^\d]', '', strip_tags(cells[0])) if len(cells) >= 4 else ''
        if not month or not day or '?' in strip_tags(cells[0]) or not 1 <= int(day) <= 31:
            continue
        venue, extra = words(cells[2]), words(cells[3])
        rows.append({'date': f'{year}-{month}-{int(day):02d}', 'venue': f'{venue}, {words(cells[1])}' if venue else words(cells[1]),
                     'note': extra if extra != '-' else '', 'linked': bool(re.search(r'href\s*=\s*["\s]*\d{2,4}-\d{2}-\d{2}\.html', cells[2], re.I))})
    return rows


def table_show(r: Row) -> Show:
    """A show known only from the year table: no setlist yet."""
    show: Show = {'date': r['date'], 'venue': r['venue'], 'songs': [], 'recordings': []}
    if r['note']:
        show['note'] = r['note']
    return show


def show_links(page: str) -> list[tuple[str, str]]:
    """(url, date) of every show page a year page links to."""
    links: dict[str, str] = {}
    for m in re.finditer(r'href="((\d{2,4}-\d{2}-\d{2})\.html)"', page):
        yy, rest = m.group(2).split('-', 1)
        links.setdefault(f'{full_year(yy) if len(yy) == 2 else yy}-{rest}', BASE + m.group(1))
    return [(url, date) for date, url in links.items()]


def _venue(page: str) -> str:
    for m in re.finditer(r'BGCOLOR="#000000"[^>]*>([\s\S]*?)(?=</td)', page, re.I):
        text = words(m.group(1))
        low = text.lower()
        if text and 'concert chronology' not in low and 'godspeed' not in low and low != 'setlist' \
                and not re.match(r'^\d{4}-\d{2}-\d{2}$|^\d+:\d+$', text):
            return text
    title = re.search(r'<title[^>]*>([^<]+)</title>', page, re.I)
    return title.group(1).strip() if title else ''


def _songs(page: str) -> list[str]:
    songs = []
    for m in re.finditer(r'<li[^>]*>([\s\S]*?)(?=<li|</li|<br|</td|</tr|$)', page, re.I):
        text = re.sub(r'\s*back\s*$', '', words(m.group(1)), flags=re.I).strip()
        text = re.sub(r'\s*\[incomplete\].*$', '', re.sub(r'\s+note\s*:.*$', '', re.sub(r'\s+', ' ', text), flags=re.I).strip(), flags=re.I).strip()
        if not re.match(r'^note\s*:', text, re.I) and 1 < len(text) < 80:
            songs.append(text)
    if songs:
        return songs
    # older pages: one song per <br>-separated line
    body = re.search(r'<body[^>]*>([\s\S]*)</body>', page, re.I)
    lines = (words(part) for part in re.split(r'<br\s*/?>', body.group(1), flags=re.I)) if body else ()
    return [t for t in lines if 1 < len(t) < 120 and not t.startswith('[')]


def _note(page: str) -> str:
    """'note : …' annotations and 'thanks to …' credits."""
    parts = []
    for pattern, prefix, group in [(r'(?<![a-z])note\s*:\s*([\s\S]*?)(?=</(?:em|i|p|td|li|font)\b)', 'note : ', 1),
                                   (r'thanks\s+to\s+([\s\S]*?)(?=</(?:font|i|td|p|li)\b)', '', 0)]:
        m = re.search(pattern, page, re.I)
        text = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', '', m.group(group))).strip().rstrip('.') if m else ''
        if text:
            parts.append(prefix + text)
    return '  '.join(parts)


def parse_show(page: str, date: str) -> Show:
    show: Show = {'date': date, 'venue': _venue(page), 'songs': _songs(page), 'recordings': []}
    if note := _note(page):
        show['note'] = note
    return show


def fetch_show(date: str) -> Show | None:
    """A show's page by date: 2026-03-10.html, else 26-03-10.html."""
    for url in [BASE + date + '.html', BASE + date[2:4] + date[4:] + '.html']:
        try:
            return parse_show(fetch(url), date)
        except Exception:
            pass
    return None


# ─── Daily update ─────────────────────────────────────────────────────────────
def default_years() -> list[str]:
    y = datetime.now().year   # next year too: tours are announced well in advance
    return [str(y + 1)[-2:], str(y)[-2:], str(y - 1)[-2:]]


def new_shows(years: list[str], known: set[str]) -> list[Show]:
    """Shows on the year pages that setlists.json doesn't have: linked ones fetched, table-only ones without a setlist."""
    found: list[Show] = []
    for yy in years:
        print(f'Checking {BASE}{yy}.html ... ', end='', flush=True)
        try:
            page = fetch(BASE + yy + '.html')
        except Exception as e:
            print(f'ERROR: {e}')
            continue
        links = [(u, d) for u, d in show_links(page) if d not in known]
        table = [r for r in year_rows(page, yy) if not r['linked'] and r['date'] not in known]
        print(f'{len(links)} new linked shows; {len(table)} new no-setlist shows')
        for url, date in links:
            try:
                show = parse_show(fetch(url), date)
            except Exception as e:
                print(f'  + {date} ERROR: {e}')
                continue
            print(f'  + {date} — {show["venue"] or "(no venue)"}')
            found.append(show)
            known.add(date)
            time.sleep(0.15)
        for r in table:
            print(f'  + {r["date"]} — {r["venue"]} (no setlist)')
            found.append(table_show(r))
            known.add(r['date'])
    return found


def fill_pending(shows: list[Show], years: list[str], skip: set[str]) -> list[Show]:
    """Retry gybecc for stubs and setlist-less shows in the checked years; returns those filled in."""
    checked = {full_year(y) for y in years}
    filled = []
    for s in [s for s in shows if s.get('setlist_pending') or (not s['songs'] and s['date'][:4] in checked and s['date'] not in skip)]:
        parsed = fetch_show(s['date'])
        print(f'  {s["date"]} ... {"page not found" if parsed is None else f"filled ({len(parsed["songs"])} songs)" if parsed["songs"] else "still pending"}')
        if parsed and parsed['songs']:
            s['songs'] = parsed['songs']
            s['venue'] = parsed['venue'] or s['venue']
            s.pop('setlist_pending', None)
            filled.append(s)
        time.sleep(0.15)
    return filled


def recording(f: Found, meta: dict[str, Any]) -> Recording:
    d = describe(f['id'], meta)
    rec: Recording = {'id': f['id'], 'url': f['url'], 'title': f['title'], 'lineage': d['lineage'] or 'unknown', 'source': d['source'] or 'unknown'}
    if length := enrich.recording_length(meta):
        rec['length'] = length
    tapers, mastered = enrich.credits(meta.get('metadata', {}))
    if tapers:
        rec['taper'] = tapers
    if mastered:
        rec['mastered_by'] = mastered
    return rec


class Entry(TypedDict):
    timestamp: str
    new_shows: NotRequired[list[dict[str, str]]]
    announced_shows: NotRequired[list[dict[str, str]]]
    new_recordings: NotRequired[list[dict[str, str]]]
    removed_recordings: NotRequired[list[Removed]]


def log_changes(added: list[Show], filled: list[Show], recs: dict[str, list[Recording]], removed: list[Removed], venues: dict[str, str]) -> None:
    """Append to changelog.json. A future show without a setlist is 'announced'; it is
    logged as a new show once gybecc fills the setlist in."""
    now = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    entry: Entry = {'timestamp': now}
    if shows := [{'date': s['date'], 'venue': s['venue']} for s in [s for s in added if s['songs']] + filled]:
        entry['new_shows'] = shows
    if announced := [{'date': s['date'], 'venue': s['venue'], **({'note': s['note']} if s.get('note') else {})}
                     for s in added if not s['songs'] and s['date'] > now[:10]]:
        entry['announced_shows'] = announced
    if new := [{'show_date': d, 'venue': venues.get(d, ''), 'id': r['id'], 'title': r['title']} for d, rs in recs.items() for r in rs]:
        entry['new_recordings'] = new
    if removed:
        entry['removed_recordings'] = removed
    if len(entry) > 1:
        write_json('changelog.json', [*read_json('changelog.json', []), entry])
        print('Wrote changelog.json')


def save(shows: list[Show]) -> None:
    shows.sort(key=lambda s: s['date'])
    enrich.report(shows, enrich.finalize(shows))
    write_json('setlists.json', shows)
    print(f'Wrote setlists.json ({len(shows)} shows)')


def prune_years(shows: list[Show], years: list[str] | None) -> list[Removed]:
    full = {full_year(y) for y in years} if years else None
    print('Checking for dead recordings on archive.org...')
    return prune([s for s in shows if full is None or s['date'][:4] in full])


def update(years: list[str] | None, all_recordings: bool, skip_prune: bool, dry_run: bool) -> None:
    shows = read_shows()
    print(f'Loaded {len(shows)} existing shows.')
    added = new_shows(years or default_years(), {s['date'] for s in shows})
    filled = fill_pending(shows, years or default_years(), {s['date'] for s in added})
    since = None if all_recordings else read_text('.last-update', '2026-03-01')
    print(f'Fetching recordings added to archive.org{f" since {since}" if since else ""}...')
    recs, stubs = add_recordings(shows + added, search(QUERY, since), recording, NEVER)
    shows += added + stubs
    removed = [] if skip_prune else prune_years(shows, years)
    print(f'{len(added)} new shows, {len(stubs)} stubs from archive.org, {sum(map(len, recs.values()))} new recordings, '
          f'{len(filled)} setlists filled in, {len(removed)} dead recordings removed')
    if dry_run:
        print('[dry run] No files written.')
        return
    save(shows)   # always: also reapplies edits to human-song-lengths.csv and tapers.json
    if added or filled or recs or stubs:
        write_text('.last-update', datetime.now().strftime('%Y-%m-%d'))
    log_changes(added, filled, recs, removed, {s['date']: s['venue'] for s in shows})


# ─── Maintenance ──────────────────────────────────────────────────────────────
def prune_all(dry_run: bool) -> None:
    shows = read_shows()
    removed = prune_years(shows, None)
    print(f'Removed {len(removed)} dead recording(s).' if removed else 'All recordings live. Nothing to remove.')
    if removed and not dry_run:
        save(shows)
        log_changes([], [], {}, removed, {})


def refetch_lineage(only_unknown: bool, dry_run: bool) -> None:
    """Fill lineage/source for recordings missing them (or still 'unknown', with only_unknown)."""
    shows = read_shows()
    todo = [(s, r) for s in shows for r in s['recordings']
            if ('unknown' in (r.get('lineage'), r.get('source')) if only_unknown else 'lineage' not in r or 'source' not in r)]
    print(f'Fetching lineage/source for {len(todo)} recording(s)...')
    for s, r in todo:
        meta = metadata(r['id'])
        d = describe(r['id'], meta)
        for key in ('lineage', 'source'):
            if r.get(key, 'unknown') == 'unknown':
                r[key] = d[key] or 'unknown'
        if not only_unknown and 'length' not in r and (n := enrich.recording_length(meta)):
            r['length'] = n
        print(f'  {s["date"]} [{r["id"]}] lineage={r.get("lineage", "")[:50]}  source={r.get("source", "")}')
        time.sleep(0.1)
    if not dry_run:
        save(shows)


def rescrape(targets: list[str]) -> None:
    """Re-read shows from gybecc, keeping their recordings: a date, year suffixes, or 'all'.
    A year's table notes ("w/ manas") are put in front of each show's page note."""
    scraped: list[Show] = []
    for date in [t for t in targets if re.fullmatch(r'\d{4}-\d{2}-\d{2}', t)]:
        show = fetch_show(date)
        if show is None:
            print(f'{date}: show page not found')
        else:
            scraped.append(show)
    for yy in YEAR_PAGES if targets == ['all'] else [t for t in targets if re.fullmatch(r'\d{2}', t)]:
        page = fetch(BASE + yy + '.html')
        rows = year_rows(page, yy)
        notes = {r['date']: r['note'] for r in rows if r['note']}
        for url, date in show_links(page) + [(u, d) for u, d in SPECIAL_LINKS.get(yy, [])]:
            s = parse_show(fetch(url), date)
            if note := '\n'.join(p for p in [notes.get(date, ''), s.get('note', '')] if p):
                s['note'] = note
            scraped.append(s)
            time.sleep(0.15)
        seen = {s['date'] for s in scraped}
        scraped += [table_show(r) for r in rows if not r['linked'] and r['date'] not in seen]
    by_date = {s['date']: s for s in read_shows()}
    for s in scraped:
        s['recordings'] = by_date[s['date']]['recordings'] if s['date'] in by_date else []
        by_date[s['date']] = s
        print(f'  {s["date"]}  {s["venue"]}  ({len(s["songs"])} songs)')
    save(list(by_date.values()))


def norm(songs: list[str]) -> list[str]:
    return [re.sub(r'\s+', ' ', x.lower().strip()) for x in songs]


def show_diff(mine: Show, live: Show) -> None:
    a, b = norm(live['songs']), norm(mine['songs'])
    print(f'\n  {mine["date"]}  {mine["venue"]}')
    print(*[f'      + {s}' for s, n in zip(live['songs'], a, strict=True) if n not in b],
          *[f'      - {s}' for s, n in zip(mine['songs'], b, strict=True) if n not in a], sep='\n')
    if set(a) == set(b):
        print(f'    gybecc order: {live["songs"]}\n    local order:  {mine["songs"]}')


def compare(targets: list[str], fix: bool, verbose: bool) -> None:
    """Report shows whose gybecc song list differs from setlists.json; --fix takes gybecc's."""
    dates = [t for t in targets if re.fullmatch(r'\d{4}-\d{2}-\d{2}', t)]
    years = sorted({d[2:4] for d in dates}) or [t for t in targets if re.fullmatch(r'\d{2}', t)] or YEAR_PAGES
    shows = read_shows()
    local = {s['date']: s for s in shows}
    diffs: list[tuple[Show, Show]] = []
    for yy in years:
        print(f'Scanning {BASE}{yy}.html ...', flush=True)
        for url, date in show_links(fetch(BASE + yy + '.html')):
            if date not in local or (dates and date not in dates):
                continue
            live = parse_show(fetch(url), date)
            if norm(live['songs']) != norm(local[date]['songs']):
                diffs.append((local[date], live))
            elif verbose:
                print(f'  {date}  (match)', *live['songs'], sep='\n    ')
            time.sleep(0.15)
    for mine, live in diffs:
        show_diff(mine, live)
    print(f'\n{len(diffs)} show(s) differ (+ on gybecc only, - in setlists.json only).')
    if fix and diffs:
        for mine, live in diffs:
            mine['songs'] = live['songs']
            if 'note' in live:
                mine['note'] = live['note']
            else:
                mine.pop('note', None)
        save(shows)
