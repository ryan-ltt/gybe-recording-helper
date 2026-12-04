#!/usr/bin/env python3
# tapers.py
# Taper / mastering credits for archive.org recordings.
#
# update-shows.py calls extract_credits() on each new recording's metadata and
# apply() before every write of setlists.json. tapers.json holds the hand-made
# parts: name aliases (spelling variants of one person), per-recording fixes
# where archive.org's metadata is wrong or missing, and the taper → site
# account links shown on the site.
#
# Usage:
#   python tapers.py                     # re-apply tapers.json to setlists.json (no network)
#   python tapers.py --backfill 2024 2026  # fetch credits for recordings from those years (inclusive)
#   python tapers.py --backfill all        # fetch credits for every recording
#   python tapers.py --backfill ... --refetch   # also re-fetch recordings that already have credits

import concurrent.futures
import html as html_mod
import json
import os
import re
import sys
import urllib.request

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
TAPERS_PATH = os.path.join(SCRIPT_DIR, 'tapers.json')
JSON_PATH = os.path.join(SCRIPT_DIR, 'setlists.json')

# Words that end a name captured from free text ("Taped by Bart, mastering by Nico").
_STOP = r'(?:mastering|mastered|remastered|mixed|mixing|location|source|lineage|runtime|running|setlist|tracklist|notes?|equipment|edited|transfer)\b'
# Things that show up after "mastered by" / "Mastering:" that aren't people.
_NOT_PEOPLE = {'adobe', 'audition', 'izotope', 'ozone', 'audacity', 'reaper', 'logic', 'me', 'myself', 'the', 'a', 'by',
               'unknown', 'anonymous', 'anon', 'n/a', 'none', '?'}
# "Chris Bellew <x@y.com>", "mmuzik[AT]gmx[DOT]net"
_EMAIL = r'<?[\w.+-]+(?:@|\[at\])[\w-]+(?:(?:\.|\[dot\])[\w-]+)+>?'

_TAPER_PATTERNS = [
    r'tapers?\s*\d*\s*:\s*(.+)',
    r'taped\s+by\s*:?\s+(.+)',
    r'recorded\s+(?:and|&)\s+(?:mastered|edited)\s+by\s+(.+)',
    r'recorded\s+by\s*:?\s+(.+)',
    r'recording\s+by\s*:?\s+(.+)',
    r'thanks\s+to\s+(\S+)\s+for\s+taping',
]
_MASTER_PATTERNS = [
    r'(?:re)?master(?:ed|ing)?\s+by\s*:?\s+(.+)',
    r'mastering\s*:\s*(.+)',
]


def load_config():
    if not os.path.exists(TAPERS_PATH):
        return {'aliases': {}, 'recordings': {}, 'accounts': {}}
    with open(TAPERS_PATH, encoding='utf-8') as f:
        cfg = json.load(f)
    cfg.setdefault('aliases', {})
    cfg.setdefault('recordings', {})
    cfg.setdefault('accounts', {})
    return cfg


def _clean_name(s):
    s = re.sub(r'\s+', ' ', s).strip(' .:;-–—|*')
    s = re.split(r'\s*\(', s)[0].strip()          # "Nico (mthrfckrrdmr)" → "Nico"
    return s


def _looks_like_person(s):
    if not s or len(s) > 48 or len(s.split()) > 5:
        return False
    if '@' in s or '[at]' in s.lower() or '>' in s or 'http' in s.lower():
        return False                                 # emails, lineage chains, links
    if s.lower() in _NOT_PEOPLE or s.lower().split()[0] in _NOT_PEOPLE:
        return False
    if re.search(r'(?i)\bby\b', s):
        return False                                 # "finishing touches by X"
    if re.fullmatch(r'[\d\W_]+', s):
        return False
    return True


def split_names(text):
    """'Taper 1: A Taper 2: B' / 'A, B' / 'A; B' / 'A & B' → ['A', 'B']."""
    text = re.sub(r'(?i)' + _EMAIL, '', text)
    text = re.sub(r'https?://(?:[^/\s]+/)*', '', text)   # "http://db.etree.org/tris1979" → "tris1979"
    text = re.sub(r'\([^)]*\)?', '', text)               # "unknown (if anyone knows, thanks)" → "unknown"
    text = re.sub(r'(?i)\btapers?\s*\d*\s*:', ';', text)
    parts = re.split(r'\s*(?:[;,/&]|\band\b)\s*', text)
    names = [_clean_name(p) for p in parts]
    return [n for n in names if _looks_like_person(n)]


def _desc_lines(meta):
    desc = meta.get('description', '')
    if isinstance(desc, list):
        desc = '\n'.join(desc)
    desc = re.sub(r'(?i)<br\s*/?>|</(?:p|div|li)>', '\n', desc)
    desc = html_mod.unescape(re.sub(r'<[^>]+>', '', desc))
    return [l.strip() for l in desc.splitlines() if l.strip()]


def _names_from_lines(lines, patterns):
    """Names from every line that credits someone: multi-source items have one line per taper."""
    found = []
    for line in lines:
        for pat in patterns:
            m = re.search(r'(?i)(?<![a-z])' + pat, line)
            if not m:
                continue
            captured = re.split(r'(?i)\s*\b' + _STOP, m.group(1))[0]
            captured = re.split(r'[.!?](?:\s|$)', captured)[0]    # one sentence
            captured = re.split(r'\)|:', captured)[0]   # "(taped by mzelner): AT825 > …" → "mzelner"
            if '>' in captured:
                continue                             # a lineage chain, not a person
            # free text: a handle or a short real name, not a phrase
            names = [n for n in split_names(captured) if len(n.split()) <= 3]
            if names:
                found += names
                break                                # one pattern per line
    return list(dict.fromkeys(found))


def extract_credits(meta):
    """From an archive.org item's `metadata` dict, return (tapers, mastered_by), both lists."""
    field = meta.get('taper', '')
    if isinstance(field, list):
        field = '; '.join(field)
    field = re.sub(r'(?i)' + _EMAIL, '', field or '')
    tapers =split_names(field) if field and '>' not in field else []
    lines = _desc_lines(meta)
    if not tapers:
        tapers = _names_from_lines(lines, _TAPER_PATTERNS)
    mastered = _names_from_lines(lines, _MASTER_PATTERNS)
    return tapers, mastered


def _canon(name, aliases):
    return aliases.get(name.lower(), name)


def apply(shows, cfg=None):
    """Apply aliases and per-recording fixes from tapers.json. No network; idempotent."""
    cfg = cfg or load_config()
    aliases = {k.lower(): v for k, v in cfg['aliases'].items()}
    fixes = cfg['recordings']
    for show in shows:
        for rec in show.get('recordings', []):
            fix = fixes.get(rec['id'], {})
            for key in ('taper', 'mastered_by'):
                names = fix[key] if key in fix else rec.get(key, [])
                names = list(dict.fromkeys(_canon(n, aliases) for n in names))
                if names:
                    rec[key] = names
                else:
                    rec.pop(key, None)
    return shows


def fetch_metadata(identifier):
    req = urllib.request.Request(f'https://archive.org/metadata/{identifier}/metadata',
                                 headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode('utf-8', errors='replace')).get('result', {})


def set_credits(rec, meta):
    tapers, mastered = extract_credits(meta)
    if tapers:
        rec['taper'] = tapers
    if mastered:
        rec['mastered_by'] = mastered


def backfill(shows, years=None, refetch=False):
    """Fetch credits for recordings in `years` (a (first, last) pair, or None for all)."""
    todo = [
        rec for show in shows
        if years is None or years[0] <= show['date'][:4] <= years[1]
        for rec in show.get('recordings', [])
        if 'archive.org' in rec.get('url', '') and (refetch or ('taper' not in rec and 'mastered_by' not in rec))
    ]
    print(f'Fetching credits for {len(todo)} recording(s)...')

    def work(rec):
        try:
            return rec, fetch_metadata(rec['id'])
        except Exception as e:
            print(f'  [{rec["id"]}] metadata fetch error: {e}')
            return rec, None

    found = 0
    with concurrent.futures.ThreadPoolExecutor(6) as ex:
        for rec, meta in ex.map(work, todo):
            if meta is None:
                continue
            rec.pop('taper', None)
            rec.pop('mastered_by', None)
            set_credits(rec, meta)
            found += 'taper' in rec
    print(f'  taper found for {found} of {len(todo)}')
    return shows


def main():
    args = sys.argv[1:]
    with open(JSON_PATH, encoding='utf-8') as f:
        shows = json.load(f)
    if '--backfill' in args:
        rest = [a for a in args if a not in ('--backfill', '--refetch')]
        if rest == ['all']:
            years = None
        elif len(rest) in (1, 2) and all(re.fullmatch(r'\d{4}', y) for y in rest):
            years = (rest[0], rest[-1])
        else:
            sys.exit('usage: python tapers.py --backfill (all | YEAR [YEAR]) [--refetch]')
        backfill(shows, years, refetch='--refetch' in args)
    apply(shows)
    with open(JSON_PATH, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(shows, f, indent=2)
    print('Wrote setlists.json')


if __name__ == '__main__':
    main()
