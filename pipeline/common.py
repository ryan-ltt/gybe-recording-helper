"""Shared by every pipeline step: the data shapes, files, HTTP, and archive.org."""
from __future__ import annotations

import contextlib
import html
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, NotRequired, TypedDict, cast

ROOT = Path(__file__).resolve().parent.parent


class Recording(TypedDict):
    id: str
    url: str
    title: str
    lineage: NotRequired[str]
    source: NotRequired[str]
    length: NotRequired[int]
    taper: NotRequired[list[str]]
    mastered_by: NotRequired[list[str]]


class Show(TypedDict):
    date: str
    venue: str
    songs: list[str]
    recordings: list[Recording]
    note: NotRequired[str]
    setlist_pending: NotRequired[bool]
    setlistfm_url: NotRequired[str]
    length: NotRequired[int]
    song_lengths: NotRequired[list[int | None]]


# ─── Files ────────────────────────────────────────────────────────────────────
def read_json(name: str, default: Any = None) -> Any:
    path = ROOT / name
    if not path.exists() and default is not None:
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(name: str, data: object) -> None:
    """The repo's format: two-space indent, ASCII escapes, LF, no final newline."""
    (ROOT / name).write_text(json.dumps(data, indent=2), encoding='utf-8', newline='\n')


def read_shows(name: str = 'setlists.json') -> list[Show]:
    return cast(list[Show], read_json(name, []))


def read_text(name: str, default: str = '') -> str:
    path = ROOT / name
    return path.read_text(encoding='utf-8').strip() if path.exists() else default


def write_text(name: str, text: str) -> None:
    (ROOT / name).write_text(text, encoding='utf-8', newline='\n')


# ─── HTTP ─────────────────────────────────────────────────────────────────────
UA = {'User-Agent': 'Mozilla/5.0'}


def fetch(url: str, timeout: int = 15, headers: dict[str, str] = UA) -> str:
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout) as r:
        return cast(bytes, r.read()).decode('utf-8', errors='replace')


def fetch_json(url: str, timeout: int = 15) -> Any:
    return json.loads(fetch(url, timeout))


def is_live(url: str) -> bool:
    """False only for a definite 404: a network error must not delete a recording."""
    try:
        with urllib.request.urlopen(urllib.request.Request(url, method='HEAD', headers=UA), timeout=10) as r:
            return cast(int, r.status) < 400
    except urllib.error.HTTPError as e:
        return e.code != 404
    except Exception:
        return True


def strip_tags(s: str) -> str:
    return html.unescape(re.sub(r'<[^>]+>', '', s)).strip()


def as_text(v: object, sep: str = ' ') -> str:
    """archive.org fields are a string or a list of strings."""
    return sep.join(cast(list[str], v)) if isinstance(v, list) else str(v or '')


# ─── archive.org ──────────────────────────────────────────────────────────────
class Found(TypedDict):
    id: str
    url: str
    title: str
    concert_date: str   # '' when the item's date is only a year or month


def search(query: str, since: str | None) -> list[Found]:
    """Items matching `query`, only those added since `since` unless it is None."""
    q = query + (f' addeddate:[{since} TO *]' if since else '')
    url = (f'https://archive.org/advancedsearch.php?q={urllib.parse.quote(q)}'
           f'&fl[]=identifier&fl[]=title&fl[]=date&rows={100 if since else 500}&output=json')
    try:
        docs = cast(list[dict[str, str]], fetch_json(url).get('response', {}).get('docs', []))
    except Exception as e:
        print(f'  archive.org fetch error: {e}')
        return []
    return [{'id': d['identifier'], 'url': f'https://archive.org/details/{d["identifier"]}',
             'title': d.get('title', d['identifier']), 'concert_date': d.get('date', '')[:10] if len(d.get('date', '')) >= 10 else ''}
            for d in docs if d.get('identifier')]


def metadata(identifier: str) -> dict[str, Any]:
    try:
        return cast(dict[str, Any], fetch_json('https://archive.org/metadata/' + identifier))
    except Exception as e:
        print(f'    metadata fetch error: {e}')
        return {}


FIELD = re.compile(r'^(lineage|source(?:\s+info)?)\s*:\s*(.*)', re.I)


def _field(label: str) -> str:
    return 'source' if 'source' in label.lower() else 'lineage'


def lineage_from_text(txt: str, found: dict[str, str]) -> None:
    """Fill missing lineage/source from an info file; a field runs on over lines until a blank or ---- line."""
    collecting: str | None = None
    collected: list[str] = []

    def flush() -> None:
        if collecting:
            found[collecting] = ' '.join(collected).strip()

    for line in txt.splitlines():
        s = line.strip()
        m = FIELD.match(s)
        if m:
            key = _field(m.group(1))
            collecting = None if found[key] else key
            collected = [m.group(2).strip()] if m.group(2).strip() else []
        elif collecting and (s == '' or re.match(r'^-{4,}', s)):
            flush()
            collecting, collected = None, []
        elif collecting:
            collected.append(s)
    if collected:
        flush()


def describe(identifier: str, meta: dict[str, Any]) -> dict[str, str]:
    """An item's lineage and source: its fields, then 'Source: …' lines in its description, then its .txt file."""
    md = cast(dict[str, Any], meta.get('metadata', {}))
    found = {k: as_text(md.get(k, '')).strip() for k in ('lineage', 'source')}
    if not all(found.values()):
        for line in re.split(r'[\n\r]+|<br\s*/?>', as_text(md.get('description', ''), '\n')):
            m = FIELD.match(strip_tags(line))
            if m and not found[_field(m.group(1))]:
                found[_field(m.group(1))] = m.group(2).strip()
    txt = next((f['name'] for f in meta.get('files', []) if f.get('format') == 'Text'), None)
    if not all(found.values()) and txt:
        with contextlib.suppress(Exception):
            lineage_from_text(fetch(f'https://archive.org/download/{identifier}/{urllib.parse.quote(txt)}'), found)
    return found


AUDIO = {'flac', 'shorten', 'vbr mp3', 'ogg vorbis', '24bit flac', 'mp3', 'wav'}


def track_titles(meta: dict[str, Any]) -> list[str]:
    """The item's track list: original audio files by track number, else numbered description lines."""
    def number(f: dict[str, Any]) -> int:
        try:
            return int(str(f.get('track', '999')).split('/')[0])
        except ValueError:
            return 999
    files = [f for f in meta.get('files', []) if f.get('format', '').lower() in AUDIO and f.get('source', '') != 'derivative']
    tracks = sorted((number(f), f.get('title', '').strip()) for f in files if f.get('title', '').strip())
    if tracks:
        return [t for _, t in tracks]
    lines = (re.sub(r'^\d+[.)]\s*', '', re.sub(r'<[^>]+>', '', line)).strip()
             for line in re.split(r'[\n\r]+|<br\s*/?>', as_text(meta.get('metadata', {}).get('description', ''), '\n')))
    return [line for line in lines if 2 < len(line) < 80]


# ─── New recordings for a band's shows ────────────────────────────────────────
def add_recordings(shows: list[Show], found: list[Found], entry: Any, skip: frozenset[str] = frozenset()) -> tuple[dict[str, list[Recording]], list[Show]]:
    """Attach archive.org items not yet known to the shows on their date; a date with no
    show gets a stub (setlist_pending, the item's track list as songs). `entry(found, meta)`
    builds the stored recording. Returns (date → recordings added to existing shows, stubs)."""
    by_date: dict[str, list[Show]] = {}
    for s in shows:
        by_date.setdefault(s['date'], []).append(s)
    known = {r['id'] for s in shows for r in s['recordings']} | skip
    added: dict[str, list[Recording]] = {}
    stubs: dict[str, Show] = {}
    for f in found:
        date = f['concert_date']
        if not date or f['id'] in known:
            continue
        stub = date not in by_date and date not in stubs
        print(f'  {date}: {"not in data — fetching track list" if stub else "fetching details"} for [{f["id"]}] ... ', end='', flush=True)
        meta = metadata(f['id'])
        rec = cast(Recording, entry(f, meta))
        if date in by_date:
            added.setdefault(date, []).append(rec)
            print('done')
        elif date in stubs:
            stubs[date]['recordings'].append(rec)
            print('done')
        else:
            stubs[date] = {'date': date, 'venue': '', 'songs': track_titles(meta), 'recordings': [rec], 'setlist_pending': True}
            print(f'{len(stubs[date]["songs"])} track(s)')
        known.add(f['id'])
        time.sleep(0.1)
    for date, recs in added.items():
        for s in by_date[date]:
            s['recordings'].extend(recs)
    return added, list(stubs.values())


def basic_entry(f: Found, meta: dict[str, Any]) -> Recording:
    d = describe(f['id'], meta)
    return {'id': f['id'], 'url': f['url'], 'title': f['title'], 'lineage': d['lineage'] or 'unknown', 'source': d['source'] or 'unknown'}


class Removed(TypedDict):
    date: str
    venue: str
    id: str


def prune(shows: list[Show]) -> list[Removed]:
    """Drop recordings whose page 404s; returns what was removed."""
    removed: list[Removed] = []
    for s in shows:
        live = []
        for r in s['recordings']:
            if is_live(r['url']):
                live.append(r)
            else:
                removed.append({'date': s['date'], 'venue': s.get('venue', ''), 'id': r['id']})
                print(f'  - [{r["id"]}] on {s["date"]} is dead (404) — removing')
            time.sleep(0.1)
        s['recordings'] = live
    return removed
