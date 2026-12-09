"""What setlists.json gets on top of the scraped data, recomputed before every write:

  recording.length       seconds of show audio in the archive.org item
  recording.taper / .mastered_by   credits read from archive.org, corrected by tapers.json
  show.length            the preferred recording's length (best-recordings.json), else the longest
  show.song_lengths      per setlist song, only from human timings (human-song-lengths.csv)

human-song-lengths.csv is an export of the timings sheet: Show, Source, then "Song N
length" columns in m:ss, where song N is the Nth setlist song (soundchecks and notes
like "[pause]" don't count)."""
from __future__ import annotations

import csv
import posixpath
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any, TypedDict, cast

from . import songs
from .common import ROOT, Recording, Show, as_text, fetch_json, read_json, strip_tags

# ─── Recording lengths ────────────────────────────────────────────────────────
AUDIO_FORMATS = {'flac', 'shorten', 'vbr mp3', 'ogg vorbis', '24bit flac', 'mp3', 'wav', 'aiff', 'apple lossless audio'}
AUDIO_EXTS = ('.flac', '.shn', '.mp3', '.wav', '.aif', '.aiff', '.m4a', '.ogg')
LOSSLESS_FIRST = {'.flac': 0, '.shn': 1, '.wav': 2, '.aiff': 2, '.aif': 2, '.m4a': 3, '.ogg': 4, '.mp3': 5}
NOT_THE_SHOW = re.compile(r'\b(sound ?check|bonus|filler|hidden track|opening act|support act|dj set)\b', re.I)


def seconds(v: object) -> float | None:
    """'1:02:03', '62:03', '3723.5' → seconds."""
    if v is None or v == '':
        return None
    try:
        total = 0.0
        for part in str(v).strip().split(':'):
            total = total * 60 + float(part)
        return total
    except ValueError:
        return None


def recording_length(meta: dict[str, Any]) -> int | None:
    """Seconds of show audio in an item. Items often hold one set of tracks per format
    (flac16 + flac24, flac + mp3): count the largest set, lossless first on a tie."""
    files = cast(list[dict[str, Any]], meta.get('files', []))
    groups: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for f in files:
        name: str = f['name']
        if f.get('source') == 'original' and (f.get('format', '').lower() in AUDIO_FORMATS or name.lower().endswith(AUDIO_EXTS)):
            groups.setdefault((posixpath.dirname(name), posixpath.splitext(name)[1].lower()), []).append(f)
    if not groups:
        return None
    best = min(groups.items(), key=lambda kv: (-len(kv[1]), LOSSLESS_FIRST.get(kv[0][1], 9)))[1]
    # originals sometimes lack a length; their derivatives usually carry one
    derived = {f['original']: seconds(f['length']) for f in files if f.get('original') and f.get('length')}
    total = sum(seconds(f.get('length')) or derived.get(f['name']) or 0 for f in best
                if not NOT_THE_SHOW.search(f'{f.get("title") or ""} {posixpath.basename(f["name"])}'))
    return round(total) or None


# ─── Human song timings ───────────────────────────────────────────────────────
Timing = tuple[str, str, list[int | None]]   # (date, source recording id, seconds per setlist song)


def load_timings() -> list[Timing]:
    path = ROOT / 'human-song-lengths.csv'
    if not path.exists():
        return []
    rows: list[Timing] = []
    with path.open(encoding='utf-8-sig', newline='') as f:
        for row in csv.DictReader(f):
            cols = sorted((k for k in row if k and re.match(r'Song \d+ length', k)), key=lambda k: int(k.split()[1]))
            vals = [(row[k] or '').strip() for k in cols]
            while vals and not vals[-1]:
                vals.pop()
            if vals:
                rows.append(((row.get('Show') or '').strip(), (row.get('Source') or '').strip().rstrip('/').split('/')[-1],
                             [round(s) if (s := seconds(v)) else None for v in vals]))
    return rows


def apply_timings(shows: list[Show], rows: list[Timing]) -> list[str]:
    """Set song_lengths from human timings; returns the sheet rows that don't fit."""
    by_date: dict[str, list[Show]] = {}
    for s in shows:
        by_date.setdefault(s['date'][:10], []).append(s)
        s.pop('song_lengths', None)
    problems = []
    for date, source, secs in rows:
        cands = by_date.get(date, [])
        if not cands:
            problems.append(f'{date}: no show with this date')
            continue
        # two shows on one date (early/late): the source recording tells them apart
        show = next((s for s in cands if any(r['id'] == source for r in s['recordings'])), cands[0])
        slots = [j for j, raw in enumerate(show['songs']) if songs.in_set(raw)]
        if len(secs) < len(slots):
            problems.append(f'{date}: {len(secs)} timings for {len(slots)} setlist songs; not used')
            continue
        if len(secs) > len(slots):
            problems.append(f'{date}: {len(secs)} timings for {len(slots)} setlist songs; extra ones at the end ignored')
        lengths: list[int | None] = [None] * len(show['songs'])
        for j, sec in zip(slots, secs, strict=False):   # extra timings were reported above
            lengths[j] = sec
        if any(lengths):
            show['song_lengths'] = lengths
    return problems


def apply_show_lengths(shows: list[Show]) -> None:
    best = cast(dict[str, str], read_json('best-recordings.json', {}))
    for s in shows:
        s.pop('length', None)
        recs = [r for r in s['recordings'] if r.get('length')]
        if recs:
            pick = next((r for r in recs if r['id'] == best.get(s['date'])), None) or max(recs, key=lambda r: r.get('length', 0))
            s['length'] = pick.get('length', 0)


# ─── Taper credits ────────────────────────────────────────────────────────────
# words that end a name in free text ("Taped by Bart, mastering by Nico")
_STOP = r'(?:mastering|mastered|remastered|mixed|mixing|location|source|lineage|runtime|running|setlist|tracklist|notes?|equipment|edited|transfer)\b'
_NOT_PEOPLE = {'adobe', 'audition', 'izotope', 'ozone', 'audacity', 'reaper', 'logic', 'me', 'myself', 'the', 'a', 'by',
               'unknown', 'anonymous', 'anon', 'n/a', 'none', '?'}
_EMAIL = r'<?[\w.+-]+(?:@|\[at\])[\w-]+(?:(?:\.|\[dot\])[\w-]+)+>?'   # "x@y.com", "mmuzik[AT]gmx[DOT]net"
TAPED = [r'tapers?\s*\d*\s*:\s*(.+)', r'taped\s+by\s*:?\s+(.+)', r'recorded\s+(?:and|&)\s+(?:mastered|edited)\s+by\s+(.+)',
         r'recorded\s+by\s*:?\s+(.+)', r'recording\s+by\s*:?\s+(.+)', r'thanks\s+to\s+(\S+)\s+for\s+taping']
MASTERED = [r'(?:re)?master(?:ed|ing)?\s+by\s*:?\s+(.+)', r'mastering\s*:\s*(.+)']


def _person(s: str) -> bool:
    low = s.lower()
    return (bool(s) and len(s) <= 48 and len(s.split()) <= 5
            and not ('@' in s or '[at]' in low or '>' in s or 'http' in low)   # emails, lineage chains, links
            and low not in _NOT_PEOPLE and low.split()[0] not in _NOT_PEOPLE
            and not re.search(r'(?i)\bby\b', s)                                 # "finishing touches by X"
            and not re.fullmatch(r'[\d\W_]+', s))


def split_names(text: str) -> list[str]:
    """'Taper 1: A Taper 2: B' / 'A, B' / 'A; B' / 'A & B' → ['A', 'B']."""
    text = re.sub(r'(?i)' + _EMAIL, '', text)
    text = re.sub(r'https?://(?:[^/\s]+/)*', '', text)   # "http://db.etree.org/tris1979" → "tris1979"
    text = re.sub(r'\([^)]*\)?', '', text)               # "unknown (if anyone knows, thanks)" → "unknown"
    text = re.sub(r'(?i)\btapers?\s*\d*\s*:', ';', text)
    names = (re.split(r'\s*\(', re.sub(r'\s+', ' ', p).strip(' .:;-–—|*'))[0].strip() for p in re.split(r'\s*(?:[;,/&]|\band\b)\s*', text))  # noqa: RUF001
    return [n for n in names if _person(n)]


def _credited(lines: list[str], patterns: list[str]) -> list[str]:
    """Names from every line that credits someone (multi-source items have one line per taper)."""
    found: list[str] = []
    for line in lines:
        for pat in patterns:
            m = re.search(r'(?i)(?<![a-z])' + pat, line)
            if not m:
                continue
            captured = re.split(r'(?i)\s*\b' + _STOP, m.group(1))[0]
            captured = re.split(r'[.!?](?:\s|$)', captured)[0]   # one sentence
            captured = re.split(r'\)|:', captured)[0]            # "(taped by mzelner): AT825 > …" → "mzelner"
            names = [] if '>' in captured else [n for n in split_names(captured) if len(n.split()) <= 3]
            if names:
                found += names
                break
    return list(dict.fromkeys(found))


def credits(md: dict[str, Any]) -> tuple[list[str], list[str]]:
    """(tapers, mastered by) from an item's metadata: its taper field, else its description."""
    field = re.sub(r'(?i)' + _EMAIL, '', as_text(md.get('taper', ''), '; '))
    desc = re.sub(r'(?i)<br\s*/?>|</(?:p|div|li)>', '\n', as_text(md.get('description', ''), '\n'))
    lines = [line.strip() for line in strip_tags(desc).splitlines() if line.strip()]
    tapers = split_names(field) if field and '>' not in field else []
    return tapers or _credited(lines, TAPED), _credited(lines, MASTERED)


class _Tapers(TypedDict):
    aliases: dict[str, str]
    recordings: dict[str, dict[str, list[str]]]
    self_mastering: list[str]


def apply_tapers(shows: list[Show]) -> None:
    """tapers.json: spelling variants of one person, per-recording fixes, and tapers who master their own tapes."""
    cfg = cast(_Tapers, read_json('tapers.json', {'aliases': {}, 'recordings': {}}))
    aliases = {k.lower(): v for k, v in cfg.get('aliases', {}).items()}
    fixes = cfg.get('recordings', {})
    self_mastering = set(cfg.get('self_mastering', []))
    for rec in (r for s in shows for r in s['recordings']):
        fix = fixes.get(rec['id'], {})
        for key in ('taper', 'mastered_by'):
            names = list(dict.fromkeys(aliases.get(n.lower(), n) for n in fix.get(key, cast(list[str], rec.get(key, [])))))
            if key == 'mastered_by' and 'mastered_by' not in fix:  # an explicit fix wins
                names += [n for n in rec.get('taper', []) if n in self_mastering and n not in names]
            if names:
                rec[key] = names
            else:
                rec.pop(key, None)  # type: ignore[misc]


def finalize(shows: list[Show]) -> list[str]:
    """Recompute everything derived; call before writing setlists.json. Returns timing-sheet problems."""
    apply_show_lengths(shows)
    problems = apply_timings(shows, load_timings())
    apply_tapers(shows)
    return problems


def report(shows: list[Show], problems: list[str]) -> None:
    timed = [s for s in shows if s.get('song_lengths')]
    print(f'shows with human song timings: {len(timed)} ({sum(1 for s in timed for x in s.get("song_lengths", []) if x)} songs)')
    print(f'shows with a show length:      {sum(1 for s in shows if s.get("length"))}')
    for p in problems:
        print('  sheet:', p)


# ─── Backfills (network) ──────────────────────────────────────────────────────
def _parallel(recs: list[Recording], path: str) -> list[tuple[Recording, Any]]:
    def work(r: Recording) -> tuple[Recording, Any]:
        try:
            return r, fetch_json(f'https://archive.org/metadata/{r["id"]}{path}', timeout=30)
        except Exception as e:
            print(f'  [{r["id"]}] metadata fetch error: {e}')
            return r, None
    with ThreadPoolExecutor(6) as ex:
        return list(ex.map(work, recs))


def backfill_lengths(shows: list[Show]) -> None:
    todo = [r for s in shows for r in s['recordings'] if 'length' not in r]
    print(f'Fetching lengths for {len(todo)} recording(s)...')
    for r, meta in _parallel(todo, ''):
        if meta and (n := recording_length(meta)):
            r['length'] = n


def backfill_credits(shows: list[Show], years: tuple[str, str] | None, refetch: bool) -> None:
    """Credits for archive.org recordings in `years` (inclusive; None for all)."""
    todo = [r for s in shows if years is None or years[0] <= s['date'][:4] <= years[1] for r in s['recordings']
            if 'archive.org' in r['url'] and (refetch or ('taper' not in r and 'mastered_by' not in r))]
    print(f'Fetching credits for {len(todo)} recording(s)...')
    for r, meta in _parallel(todo, '/metadata'):
        if meta is None:
            continue
        r.pop('taper', None)
        r.pop('mastered_by', None)
        tapers, mastered = credits(meta.get('result', {}))
        if tapers:
            r['taper'] = tapers
        if mastered:
            r['mastered_by'] = mastered
    print(f'  taper found for {sum("taper" in r for r in todo)} of {len(todo)}')


def backfill_youtube(shows: list[Show], refetch: bool) -> None:
    """YouTube recordings' lengths via yt-dlp (pip install yt-dlp); a playlist's videos add up."""
    import yt_dlp  # noqa: PLC0415  # optional, only for this

    def length(url: str) -> int | None:
        with yt_dlp.YoutubeDL({'quiet': True, 'no_warnings': True, 'skip_download': True, 'extract_flat': 'in_playlist'}) as ydl:
            info = cast(dict[str, Any], ydl.extract_info(url, download=False))
        durs = [e.get('duration') for e in info.get('entries') or []] if info.get('_type') == 'playlist' else [info.get('duration')]
        known = [float(d) for d in durs if d is not None]
        return round(sum(known)) or None if known and len(known) == len(durs) else None

    todo = [(s, r) for s in shows for r in s['recordings']
            if ('youtube.com' in r['url'] or 'youtu.be' in r['url']) and (refetch or not r.get('length'))]
    print(f'Fetching lengths for {len(todo)} YouTube recording(s)...')
    for s, r in todo:
        try:
            n = length(r['url'])
        except Exception as e:
            print(f'  {s["date"]} [{r["id"]}] error: {e}')
            continue
        print(f'  {s["date"]} [{r["id"]}] {n if n else "no duration found"}')
        if n:
            r['length'] = n


def unknown_report(shows: list[Show]) -> None:
    """Recordings whose lineage and/or source couldn't be found."""
    groups: dict[str, list[str]] = {'lineage only': [], 'source only': [], 'both': []}
    for s in shows:
        for r in s['recordings']:
            lin, src = r.get('lineage') == 'unknown', r.get('source') == 'unknown'
            if lin or src:
                groups['both' if lin and src else 'lineage only' if lin else 'source only'].append(f'  {s["date"]}  [{r["id"]}]')
    for name, items in groups.items():
        print(f'\nUnknown {name} ({len(items)}):', *items, sep='\n')
    print(f'\nTotal affected: {sum(map(len, groups.values()))}')
