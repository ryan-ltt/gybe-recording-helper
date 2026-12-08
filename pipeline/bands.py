"""Other bands (bands.json): setlists from setlist.fm, recordings from archive.org.
GY!BE itself is in the list too (managed_by "legacy") but is updated by gybe.py."""
from __future__ import annotations

import json
import re
import time
import urllib.error
from datetime import datetime
from html.parser import HTMLParser
from typing import TypedDict, cast

from .common import (
    Show,
    add_recordings,
    basic_entry,
    fetch,
    fetch_json,
    prune,
    read_json,
    read_shows,
    read_text,
    search,
    write_json,
    write_text,
)


class Band(TypedDict):
    slug: str
    name: str
    setlistfm_url: str | None
    archive_creator_query: str
    data_file: str
    managed_by: str


def bands() -> list[Band]:
    return cast(list[Band], read_json('bands.json')['bands'])


def band(slug: str) -> Band:
    b = next((b for b in bands() if b['slug'] == slug), None)
    if b is None or b['managed_by'] == 'legacy':
        raise SystemExit(f'no band "{slug}" in bands.json' if b is None else f'"{slug}" is updated by `python -m pipeline gybe`')
    return b


# ─── setlist.fm ───────────────────────────────────────────────────────────────
class _Page(HTMLParser):
    """A setlist.fm show page: date block spans, the h1 headline (artist in <strong>, then a
    venue link in a <span>), and song labels. Nested markup makes these flags, not one state."""
    def __init__(self) -> None:
        super().__init__()
        self.date: str | None = None
        self.artist: str | None = None
        self.venue: str | None = None
        self.songs: list[str] = []
        self.parts: dict[str, str] = {}
        self._part: str | None = None   # the date span being read: month / day / year
        self._dates = self._headline = self._span = self._artist = self._venue = self._song = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        cls = (dict(attrs).get('class') or '').split()
        self._dates = self._dates or 'dateBlock' in cls
        if self._dates and tag == 'span':
            self._part = next((c for c in ('month', 'day', 'year') if c in cls), self._part)
        if 'setlistHeadline' in cls:
            self._headline = self._span = False
        self._headline = self._headline or tag == 'h1'
        if self._headline and tag == 'strong':
            self._artist = True
        if self._headline and tag == 'span':
            self._span, self._artist = True, False
        self._venue = self._venue or (self._span and tag == 'a')
        self._song = self._song or (tag == 'a' and 'songLabel' in cls)

    def handle_endtag(self, tag: str) -> None:
        if tag == 'div':
            self._dates = False
        if tag == 'span':
            self._part = None
            if self._span:
                self._span = self._venue = False
        if tag in ('strong', 'a'):
            self._artist = False
        if tag == 'a':
            self._song = self._venue = False

    def handle_data(self, data: str) -> None:
        data = data.strip()
        if not data:
            return
        if self._part:
            self.parts[self._part] = data
            if self._part == 'year':
                try:
                    self.date = datetime.strptime(f'{self.parts.get("month")} {self.parts.get("day")} {data}', '%b %d %Y').strftime('%Y-%m-%d')
                except ValueError:
                    self.date = f'{data}-??-??'
        if self._artist and self.artist is None:
            self.artist = data
        if self._venue and self.venue is None:
            name, *rest = [p.strip() for p in data.split(',')]   # "Venue, City, Country"
            city = ', '.join(rest)
            self.venue = f'{name}, {city}' if name and city else city or name
        if self._song:
            self.songs.append(data)


def parse_setlist(page: str, url: str) -> Show | None:
    p = _Page()
    p.feed(page)
    if p.date is None or p.artist is None:
        return None
    return {'date': p.date, 'venue': (p.venue or '').lower(),
            'songs': [s.lower() for s in p.songs], 'recordings': [], 'setlistfm_url': url}


def fetch_politely(url: str) -> str:
    """setlist.fm rate-limits: back off 30s, then 60s. Same user agent it has always seen from us."""
    for delay in (30, 60, 0):
        try:
            return fetch(url, timeout=20, headers={'User-Agent': 'Mozilla/5.0 (compatible; band-recording-helper/1.0)'})
        except urllib.error.HTTPError as e:
            if e.code not in (429, 503) or not delay:
                raise
            print(f'  [{e.code}] rate-limited — sleeping {delay}s ...')
            time.sleep(delay)
    raise AssertionError('unreachable')


def scrape(b: Band, shows: list[Show], first_page: int, all_pages: bool) -> bool:
    """Walk the band's setlist.fm listing from `first_page`, fetching shows not yet known with a
    setlist. Stops after two pages with nothing new (unless all_pages). Returns whether anything changed."""
    by_url = {s['setlistfm_url']: s for s in shows if 'setlistfm_url' in s}
    complete = {u for u, s in by_url.items() if s['songs'] and not s.get('setlist_pending')}
    base = (b['setlistfm_url'] or '').rstrip('/').removesuffix('.html')
    changed, quiet = False, 0
    for page in range(first_page, first_page + 201):
        try:
            listing = fetch_politely(f'{base}.html?page={page}')
        except Exception as e:
            print(f'  ERROR fetching listing page {page}: {e}')
            break
        urls = list(dict.fromkeys(f'https://www.setlist.fm/setlist/{p}' for p in re.findall(r'href="\.\./setlist/([^"]+\.html)"', listing)))
        if not urls:
            break
        todo = [u for u in urls if u not in complete]
        print(f'  [page {page}] {len(urls)} shows, {len(todo)} to fetch')
        for url in todo:
            try:
                parsed = parse_setlist(fetch_politely(url), url)
            except Exception as e:
                print(f'    ERROR: {e}')
                parsed = None
            if parsed:
                merge_setlist(shows, by_url, parsed)
                complete.add(url)
                changed = True
            time.sleep(1)
        quiet = 0 if todo else quiet + 1
        if quiet >= 2 and not all_pages:
            break
        time.sleep(2)
    return changed


def merge_setlist(shows: list[Show], by_url: dict[str, Show], parsed: Show) -> None:
    """Update the show with this URL, else fill the one archive.org stub on its date, else add it."""
    url = parsed.get('setlistfm_url', '')
    stubs = [s for s in shows if s['date'] == parsed['date'] and s.get('setlist_pending') and 'setlistfm_url' not in s]
    target = by_url.get(url) or (stubs[0] if len(stubs) == 1 else None)
    if target is None:
        shows.append(parsed)
        by_url[url] = parsed
        print(f'    added {parsed["date"]} ({len(parsed["songs"])} songs)')
        return
    target.update({'venue': parsed['venue'], 'songs': parsed['songs'], 'setlistfm_url': url})
    target.pop('setlist_pending', None)
    by_url[url] = target
    print(f'    filled {parsed["date"]} ({len(parsed["songs"])} songs)')


# ─── Update ───────────────────────────────────────────────────────────────────
def update(b: Band, setlists: bool, all_pages: bool, first_page: int, dry_run: bool) -> None:
    """Scrape setlist.fm (if `setlists`), then add archive.org recordings; prune dead ones on a quiet day."""
    print(f'\n=== {b["name"]} ({b["slug"]}) ===')
    shows = read_shows(b['data_file'])
    changed = setlists and scrape(b, shows, first_page, all_pages)
    stamp = f'.{b["slug"]}-last-update'
    added, stubs = add_recordings(shows, search(b['archive_creator_query'], None if all_pages else read_text(stamp, '2026-03-01')), basic_entry)
    shows += stubs
    removed = [] if added or stubs else prune(shows)
    print(f'  {sum(map(len, added.values()))} recordings added, {len(stubs)} stubs, {len(removed)} dead removed')
    if dry_run:
        return
    if changed or added or stubs or removed:
        write_json(b['data_file'], sorted(shows, key=lambda s: s['date']))
    write_text(stamp, datetime.now().strftime('%Y-%m-%d'))


def add_band() -> None:
    """Ask for a band's name, setlist.fm page and archive.org query, check them, add it and import everything."""
    name = ''
    while not name:
        name = input('Band name: ').strip()
    slug = input(f'Slug [{re.sub(r"[\s_-]+", "-", re.sub(r"[^\w\s-]", "", name.lower())).strip("-")}]: ').strip() \
        or re.sub(r'[\s_-]+', '-', re.sub(r'[^\w\s-]', '', name.lower())).strip('-')
    if any(b['slug'] == slug for b in bands()):
        raise SystemExit(f'"{slug}" is already in bands.json')
    url = ''
    while not re.match(r'https://www\.setlist\.fm/setlists/.+\.html', url):
        url = input('setlist.fm artist page (https://www.setlist.fm/setlists/NAME-ID.html): ').strip()
    query = f'creator:"{name}" collection:etree'
    while True:
        found = fetch_json(f'https://archive.org/advancedsearch.php?q={query}&fl[]=identifier&fl[]=title&fl[]=date&rows=3&output=json')['response']
        print(f'{query}: {found["numFound"]} recordings', *[f'  [{d.get("date", "?")[:10]}] {d.get("title", "?")}' for d in found['docs']], sep='\n')
        answer = input('(a)ccept / (e)dit query / (q)uit [a]: ').strip().lower() or 'a'
        if answer.startswith('q'):
            return
        if answer.startswith('a'):
            break
        raw = input('creator name or full query: ').strip()
        query = raw if raw.startswith('creator:') or 'collection:' in raw else f'creator:"{raw}" collection:etree'
    entry: Band = {'slug': slug, 'name': name, 'setlistfm_url': url, 'archive_creator_query': query,
                   'data_file': f'{slug}_setlists.json', 'managed_by': 'setlistfm'}
    print(json.dumps(entry, indent=4))
    if (input('Add it and import everything? [y]: ').strip().lower() or 'y').startswith('y'):
        write_json('bands.json', {'bands': [*bands(), entry]})
        update(entry, setlists=True, all_pages=True, first_page=1, dry_run=False)


