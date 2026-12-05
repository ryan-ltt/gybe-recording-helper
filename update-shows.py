#!/usr/bin/env python3
# update-shows.py
# Incremental updater: reads setlists.json, checks only recent year pages for
# new shows, fetches only those, then checks archive.org for recordings uploaded
# recently (single query), and writes back setlists.json + setlists-data.js.
#
# Usage:
#   python update-shows.py              # check next year + current year + last year; recordings from last run
#   python update-shows.py 25 26        # check specific year suffixes for new shows
#   python update-shows.py --dry-run    # report changes without writing files
#   python update-shows.py --all-recordings      # fetch all known GYBE recordings from archive.org
#   python update-shows.py --backfill-lineage    # add lineage/source to existing recordings that lack the fields
#   python update-shows.py --retry-unknown       # re-attempt lineage/source for recordings marked as unknown
#   python update-shows.py --skip-prune          # skip dead-recording check (used in daily CI)
#   python update-shows.py --prune-only          # only check for dead recordings (used in weekly CI)
#
# New recordings get their length (archive.org file durations) stored, and show lengths
# and human song timings are reapplied on every write — see track_lengths.py.
# Taper / mastering credits are read from archive.org for new recordings, and
# tapers.json's fixes are reapplied on every write — see tapers.py.

import urllib.request
import urllib.parse
import re
import html as html_mod
import json
import time
import sys
import os
from datetime import datetime

import track_lengths
import tapers

BASE = 'https://gybecc.neocities.org/gybecc/'
MONTHS = {
    'january': '01', 'february': '02', 'march': '03', 'april': '04',
    'may': '05', 'june': '06', 'july': '07', 'august': '08',
    'september': '09', 'october': '10', 'november': '11', 'december': '12',
}
ARCHIVE_SEARCH = 'https://archive.org/advancedsearch.php'
# Blacklisted archive.org identifiers — these will never be added as recordings
BLACKLISTED_IDS = {
    'gybe-asaod-cdrip-flac',
}
ARCHIVE_META = 'https://archive.org/metadata/'
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
JSON_PATH = os.path.join(SCRIPT_DIR, 'setlists.json')
LAST_RUN_PATH = os.path.join(SCRIPT_DIR, '.last-update')
LAST_UPDATE_JS = os.path.join(SCRIPT_DIR, 'last-update.js')
CHANGELOG_PATH = os.path.join(SCRIPT_DIR, 'changelog.json')

# ─── Args ────────────────────────────────────────────────────────────────────
args = sys.argv[1:]
dry_run = '--dry-run' in args
all_recordings = '--all-recordings' in args
backfill_lineage = '--backfill-lineage' in args
retry_unknown = '--retry-unknown' in args
skip_prune = '--skip-prune' in args
prune_only = '--prune-only' in args
year_args = [a for a in args if re.match(r'^\d{2}$', a)]

def default_years():
    # next year too: tours get announced (and added to gybecc) well in advance.
    # a missing next-year page just logs an error and is skipped.
    y = datetime.now().year
    return [str(y + 1)[-2:], str(y)[-2:], str(y - 1)[-2:]]

years_to_check = year_args if year_args else default_years()

# ─── HTTP helper ─────────────────────────────────────────────────────────────
def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.read().decode('utf-8', errors='replace')

# ─── Parsing helpers (shared with scrape-gybe.py) ────────────────────────────
def strip_tags(s):
    return html_mod.unescape(re.sub(r'<[^>]+>', '', s)).strip()

def normalize_date(d):
    parts = d.split('-')
    if len(parts[0]) == 2:
        y = int(parts[0])
        parts[0] = ('19' if y >= 90 else '20') + parts[0]
    return '-'.join(parts)

def parse_year_page_table(html, year_suffix):
    """Parse shows from the year page table that don't have individual .html pages."""
    shows = []
    full_year = ('19' if int(year_suffix) >= 90 else '20') + year_suffix
    rows = re.split(r'<tr(?:\s[^>]*)?>',  html, flags=re.I)
    current_month = None
    for row in rows:
        cells = re.findall(r'<td[^>]*>([\s\S]*?)(?=<td|</tr>)', row, re.I)
        if re.search(r'COLSPAN\s*=\s*["\s]?2', row, re.I) and len(cells) >= 1:
            text = strip_tags(cells[0]).strip().lower()
            for name, num in MONTHS.items():
                if name in text:
                    ym = re.search(r'\b(19\d{2}|20\d{2})\b', text)
                    if ym:
                        full_year = ym.group(1)
                    current_month = num
                    break
            continue
        if not current_month or len(cells) < 4:
            continue
        day_text = strip_tags(cells[0]).strip()
        location  = re.sub(r'\s+', ' ', strip_tags(cells[1])).strip()
        venue_raw = cells[2]
        extra     = re.sub(r'\s+', ' ', strip_tags(cells[3])).strip()
        if '?' in day_text:
            continue
        day_digits = re.sub(r'[^\d]', '', day_text)
        if not day_digits:
            continue
        day = int(day_digits)
        if day < 1 or day > 31:
            continue
        date = f'{full_year}-{current_month}-{day:02d}'
        if re.search(r'href\s*=\s*["\s]*\d{2,4}-\d{2}-\d{2}\.html', venue_raw, re.I):
            continue
        venue = re.sub(r'\s+', ' ', strip_tags(venue_raw)).strip()
        note  = extra if extra and extra != '-' else ''
        show = {'date': date, 'venue': f'{venue}, {location}' if venue else location, 'songs': [], 'recordings': []}
        if note:
            show['note'] = note
        shows.append(show)
    return shows


def extract_show_links(html):
    links, seen = [], set()
    for m in re.finditer(r'href="((\d{2,4}-\d{2}-\d{2})\.html)"', html):
        date = normalize_date(m.group(2))
        if date not in seen:
            seen.add(date)
            links.append({'url': BASE + m.group(1), 'date': date})
    return links

def parse_show(html, date):
    venue = ''
    for vm in re.finditer(r'BGCOLOR="#000000"[^>]*>([\s\S]*?)(?=</td)', html, re.I):
        text = re.sub(r'\s+', ' ', strip_tags(vm.group(1))).strip()
        tl = text.lower()
        if not text: continue
        if 'concert chronology' in tl or 'godspeed' in tl: continue
        if re.match(r'^\d{4}-\d{2}-\d{2}$', text): continue
        if re.match(r'^\d+:\d+$', text): continue
        if tl == 'setlist': continue
        venue = text
        break
    if not venue:
        tm = re.search(r'<title[^>]*>([^<]+)</title>', html, re.I)
        if tm:
            venue = tm.group(1).strip()

    songs = []
    for m in re.finditer(r'<li[^>]*>([\s\S]*?)(?=<li|</li|<br|</td|</tr|$)', html, re.I):
        raw = m.group(1)
        text = re.sub(r'\s+', ' ', strip_tags(raw)).strip()
        text = re.sub(r'\s*back\s*$', '', text, flags=re.I).strip()
        text = re.sub(r'\s+', ' ', text).strip()
        text = re.sub(r'\s+note\s*:.*$', '', text, flags=re.I).strip()
        text = re.sub(r'\s*\[incomplete\].*$', '', text, flags=re.I).strip()
        if re.match(r'^note\s*:', text, re.I):
            continue
        if text and 1 < len(text) < 80:
            songs.append(text)
    if not songs:
        bm = re.search(r'<body[^>]*>([\s\S]*)</body>', html, re.I)
        if bm:
            for part in re.split(r'<br\s*/?>', bm.group(1), flags=re.I):
                text = re.sub(r'\s+', ' ', strip_tags(part)).strip()
                if text and 1 < len(text) < 120 and not text.startswith('['):
                    songs.append(text)

    note = parse_note(html)
    result = {'date': date, 'venue': venue, 'songs': songs, 'recordings': []}
    if note:
        result['note'] = note
    return result

def parse_note(html):
    """Extract page-level notes: 'note : ...' annotations and 'thanks to ...' credits."""
    parts = []
    m = re.search(r'(?<![a-z])note\s*:\s*([\s\S]*?)(?=</(?:em|i|p|td|li|font)\b)', html, re.I)
    if m:
        text = re.sub(r'<[^>]+>', '', m.group(1))
        text = re.sub(r'\s+', ' ', text).strip().rstrip('.')
        if text:
            parts.append('note : ' + text)
    m = re.search(r'thanks\s+to\s+([\s\S]*?)(?=</(?:font|i|td|p|li)\b)', html, re.I)
    if m:
        text = re.sub(r'<[^>]+>', '', m.group(0))
        text = re.sub(r'\s+', ' ', text).strip().rstrip('.')
        if text:
            parts.append(text)
    return '  '.join(parts)

# ─── Dead recording pruner ────────────────────────────────────────────────────
def check_recording_live(url):
    """Return True if the archive.org URL resolves (not 404)."""
    try:
        req = urllib.request.Request(url, method='HEAD', headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status < 400
    except urllib.error.HTTPError as e:
        return e.code != 404
    except Exception:
        return True  # network error — assume live, don't prune

def prune_dead_recordings(shows):
    """Remove recordings that 404 on archive.org. Returns (pruned_shows, removed_list).
    removed_list entries: {'date', 'venue', 'id'}"""
    removed = []
    for show in shows:
        live = []
        for rec in show.get('recordings', []):
            if check_recording_live(rec['url']):
                live.append(rec)
            else:
                removed.append({'date': show['date'], 'venue': show.get('venue', ''), 'id': rec['id']})
                print(f'  - [{rec["id"]}] on {show["date"]} is dead (404) — removing')
            time.sleep(0.1)
        show['recordings'] = live
    return shows, removed

# ─── Changelog ────────────────────────────────────────────────────────────────
def write_changelog(timestamp, new_shows, rec_updates, pruned, resolved_shows=None):
    """Append an entry to changelog.json."""
    entry = {'timestamp': timestamp}

    confirmed_shows = [s for s in new_shows if s.get('songs')]
    all_new_shows = confirmed_shows + (resolved_shows or [])
    if all_new_shows:
        entry['new_shows'] = [
            {'date': s['date'], 'venue': s['venue']}
            for s in all_new_shows
        ]

    # Shows dated after today with no setlist yet. Once gybecc fills in the
    # setlist they come back as resolved_shows and are logged as new shows.
    today = timestamp[:10]
    announced = [s for s in new_shows if not s.get('songs') and s['date'] > today]
    if announced:
        entry['announced_shows'] = [
            {'date': s['date'], 'venue': s['venue'], **({'note': s['note']} if s.get('note') else {})}
            for s in announced
        ]

    if rec_updates:
        entry['new_recordings'] = [
            {'show_date': r.get('show_date', date), 'venue': r.get('venue', ''), 'id': r['id'], 'title': r['title']}
            for date, recs in rec_updates.items()
            for r in recs
        ]

    if pruned:
        entry['removed_recordings'] = pruned  # already {date, venue, id}

    if len(entry) == 1:  # only 'timestamp' key — nothing to record
        return

    changelog = []
    if os.path.exists(CHANGELOG_PATH):
        with open(CHANGELOG_PATH) as f:
            changelog = json.load(f)

    changelog.append(entry)

    with open(CHANGELOG_PATH, 'w') as f:
        json.dump(changelog, f, indent=2)
    print('Wrote changelog.json')

# ─── Archive.org helpers ──────────────────────────────────────────────────────
def fetch_archive_recordings(extra_filter='', rows=500):
    """Fetch GYBE recordings from archive.org, optionally filtered (e.g. by addeddate)."""
    q = 'creator:"Godspeed You! Black Emperor" collection:etree'
    if extra_filter:
        q += f' {extra_filter}'
    url = (f'{ARCHIVE_SEARCH}?q={urllib.parse.quote(q)}'
           f'&fl[]=identifier&fl[]=title&fl[]=date&rows={rows}&output=json')
    try:
        data = fetch(url)
        results = json.loads(data)
        docs = results.get('response', {}).get('docs', [])
        recordings = []
        for doc in docs:
            identifier = doc.get('identifier', '')
            if not identifier:
                continue
            # archive.org date field is the concert date; may be YYYY, YYYY-MM, or YYYY-MM-DD
            raw_date = doc.get('date', '')
            concert_date = raw_date[:10] if len(raw_date) >= 10 else ''
            recordings.append({
                'id': identifier,
                'url': f'https://archive.org/details/{identifier}',
                'title': doc.get('title', identifier),
                'concert_date': concert_date,
            })
        return recordings
    except Exception as e:
        print(f'  archive.org fetch error: {e}')
        return []

def fetch_archive_metadata(identifier):
    """Fetch and return raw metadata dict for an archive.org item."""
    try:
        data = fetch(ARCHIVE_META + identifier)
        return json.loads(data)
    except Exception as e:
        print(f'    metadata fetch error: {e}')
        return {}

def _parse_info_txt(txt, lineage='', source=''):
    """Parse a .txt info file for Lineage/Source fields, including multi-line chain continuations."""
    lines = txt.splitlines()
    collecting = None  # 'lineage' or 'source'
    collected = []

    for line in lines:
        stripped = line.strip()
        m = re.match(r'^(lineage|source(?:\s+info)?)\s*:\s*(.*)', stripped, re.IGNORECASE)
        if m:
            field = 'source' if 'source' in m.group(1).lower() else 'lineage'
            value = m.group(2).strip()
            if field == 'lineage' and not lineage:
                collecting = 'lineage'
                collected = [value] if value else []
            elif field == 'source' and not source:
                collecting = 'source'
                collected = [value] if value else []
            else:
                collecting = None
        elif collecting:
            # Continuation: chain segment like "> CDr" or a bare value on the next line
            if stripped == '' or re.match(r'^-{4,}', stripped):
                # Blank line or separator — end of block
                result = ' '.join(collected).strip()
                if collecting == 'lineage':
                    lineage = result
                else:
                    source = result
                collecting = None
                collected = []
            elif stripped:
                collected.append(stripped)

    # Flush any trailing collected block
    if collecting and collected:
        result = ' '.join(collected).strip()
        if collecting == 'lineage':
            lineage = result
        else:
            source = result

    return lineage, source

def fetch_archive_details(identifier):
    """Fetch metadata once and return {'lineage', 'source', 'songs', 'length'}."""
    meta = fetch_archive_metadata(identifier)

    def extract_str(key):
        val = meta.get('metadata', {}).get(key, '')
        if isinstance(val, list):
            val = ' '.join(val)
        return val.strip()

    lineage = extract_str('lineage')
    source = extract_str('source')

    # Fallback: scan description lines for "Source: ..." or "Lineage: ..."
    if not lineage or not source:
        desc = meta.get('metadata', {}).get('description', '')
        if isinstance(desc, list):
            desc = '\n'.join(desc)
        for line in re.split(r'[\n\r]+|<br\s*/?>', desc):
            line_clean = html_mod.unescape(re.sub(r'<[^>]+>', '', line)).strip()
            m = re.match(r'^(lineage|source(?:\s+info)?)\s*:\s*(.*)', line_clean, re.IGNORECASE)
            if m:
                field = 'source' if 'source' in m.group(1).lower() else 'lineage'
                value = m.group(2).strip()
                if field == 'lineage' and not lineage:
                    lineage = value
                elif field == 'source' and not source:
                    source = value

    # Fallback: fetch and parse the text file attached to the item
    if not lineage or not source:
        txt_file = next((f['name'] for f in meta.get('files', []) if f.get('format') == 'Text'), None)
        if txt_file:
            try:
                txt_url = f'https://archive.org/download/{identifier}/{urllib.parse.quote(txt_file)}'
                txt = fetch(txt_url)
                lineage, source = _parse_info_txt(txt, lineage, source)
            except Exception:
                pass

    songs = []
    audio_formats = {'flac', 'shorten', 'vbr mp3', 'ogg vorbis', '24bit flac', 'mp3', 'wav'}
    tracks = []
    for f in meta.get('files', []):
        if f.get('format', '').lower() not in audio_formats:
            continue
        if f.get('source', '') == 'derivative':
            continue
        title = f.get('title', '').strip()
        if not title:
            continue
        try:
            num = int(str(f.get('track', '999')).split('/')[0])
        except ValueError:
            num = 999
        tracks.append((num, title))

    if tracks:
        tracks.sort()
        songs = [t[1] for t in tracks]
    else:
        # Fallback: parse setlist from description field
        desc = meta.get('metadata', {}).get('description', '')
        if isinstance(desc, list):
            desc = '\n'.join(desc)
        if desc:
            for line in re.split(r'[\n\r]+|<br\s*/?>', desc):
                line = re.sub(r'<[^>]+>', '', line)
                line = re.sub(r'^\d+[\.\)]\s*', '', line).strip()
                if line and 2 < len(line) < 80:
                    songs.append(line)

    taper, mastered_by = tapers.extract_credits(meta.get('metadata', {}))
    return {'lineage': lineage, 'source': source, 'songs': songs,
            'length': track_lengths.recording_length(meta),
            'taper': taper, 'mastered_by': mastered_by}

# ─── Main ────────────────────────────────────────────────────────────────────
def main():
    with open(JSON_PATH) as f:
        existing = json.load(f)
    show_by_date = {s['date']: s for s in existing}
    known_dates = set(show_by_date.keys())

    print(f'Loaded {len(existing)} existing shows.')
    print(f'Checking years: {", ".join(years_to_check)}' + ('  [dry run]' if dry_run else '') + '\n')

    # ── Step 1: New shows from gybecc ─────────────────────────────────────────
    new_shows = []

    for yr in years_to_check:
        url = BASE + yr + '.html'
        print(f'Checking {url} ... ', end='', flush=True)
        try:
            html = fetch(url)
        except Exception as e:
            print(f'ERROR: {e}')
            continue

        links = extract_show_links(html)
        new_links = [l for l in links if l['date'] not in known_dates]

        # Also check table rows for shows without individual pages
        table_shows = parse_year_page_table(html, yr)
        new_table = [s for s in table_shows if s['date'] not in known_dates]

        print(f'{len(links)} linked shows, {len(new_links)} new; {len(new_table)} new no-setlist shows')

        for link in new_links:
            date = link['date']
            print(f'  + {date} — fetching ... ', end='', flush=True)
            try:
                show_html = fetch(link['url'])
            except Exception as e:
                print(f'ERROR: {e}')
                continue
            show = parse_show(show_html, date)
            print(show['venue'] or '(no venue)')
            new_shows.append(show)
            known_dates.add(date)
            time.sleep(0.15)

        for show in new_table:
            print(f'  + {show["date"]} — {show["venue"]} (no setlist)')
            new_shows.append(show)
            known_dates.add(show['date'])

    print()

    # ── Step 1b: Retry gybecc for shows with pending setlists ────────────────
    # Includes archive.org stubs (setlist_pending) and any existing shows with no songs
    # whose year is in the years being checked.
    checked_years = {('19' if int(y) >= 90 else '20') + y for y in years_to_check}
    pending = [
        s for s in existing
        if s.get('setlist_pending') or (
            not s.get('songs') and s['date'][:4] in checked_years and s['date'] not in {n['date'] for n in new_shows}
        )
    ]
    resolved = {}  # date → {songs, venue}

    if pending:
        print(f'Retrying gybecc for {len(pending)} show(s) with no setlist...')
        for show in pending:
            date = show['date']
            # Try full-year URL first (e.g. 2026-03-10.html), then 2-digit fallback (e.g. 26-03-10.html)
            urls_to_try = [BASE + date + '.html', BASE + date[2:4] + date[4:] + '.html']
            print(f'  {date} ... ', end='', flush=True)
            show_html = None
            for gybecc_url in urls_to_try:
                try:
                    show_html = fetch(gybecc_url)
                    break
                except Exception:
                    pass
            if show_html is None:
                print('ERROR: page not found')
                time.sleep(0.15)
                continue
            try:
                parsed = parse_show(show_html, date)
                if parsed['songs']:
                    resolved[date] = {'songs': parsed['songs'], 'venue': parsed['venue']}
                    print(f'filled ({len(parsed["songs"])} songs)')
                else:
                    print('still pending')
            except Exception as e:
                print(f'ERROR: {e}')
            time.sleep(0.15)
        print()

    # ── Step 2: New recordings from archive.org ───────────────────────────────
    if all_recordings:
        print('Fetching all GYBE recordings from archive.org (single query)...')
        archive_recs = fetch_archive_recordings()
    else:
        if os.path.exists(LAST_RUN_PATH):
            with open(LAST_RUN_PATH) as f:
                cutoff = f.read().strip()
        else:
            cutoff = '2026-03-01'
        print(f'Fetching GYBE recordings added to archive.org since {cutoff}...')
        archive_recs = fetch_archive_recordings(extra_filter=f'addeddate:[{cutoff} TO *]', rows=100)
    print(f'  {len(archive_recs)} recording(s) returned\n')

    all_known_ids = {
        r['id']
        for s in existing
        for r in s.get('recordings', [])
    }
    rec_updates = {}   # date → [new recordings for existing shows]
    new_stubs = {}     # date → stub show (show not on gybecc yet)

    for rec in archive_recs:
        date = rec['concert_date']
        if not date:
            continue
        if rec['id'] in all_known_ids or rec['id'] in BLACKLISTED_IDS:
            continue

        is_new_stub = date not in show_by_date and date not in {s['date'] for s in new_shows} and date not in new_stubs
        label = 'not on gybecc — fetching track list' if is_new_stub else 'fetching details'
        print(f'  {date}: {label} for [{rec["id"]}] ... ', end='', flush=True)
        details = fetch_archive_details(rec['id'])
        print(f'{len(details["songs"])} track(s)' if is_new_stub else 'done')
        entry = {'id': rec['id'], 'url': rec['url'], 'title': rec['title']}
        entry['lineage'] = details['lineage'] or 'unknown'
        entry['source'] = details['source'] or 'unknown'
        if details['length']:
            entry['length'] = details['length']
        if details['taper']:
            entry['taper'] = details['taper']
        if details['mastered_by']:
            entry['mastered_by'] = details['mastered_by']

        if date in show_by_date or date in {s['date'] for s in new_shows}:
            rec_updates.setdefault(date, []).append(entry)
        elif date in new_stubs:
            new_stubs[date]['recordings'].append(entry)
        else:
            new_stubs[date] = {
                'date': date,
                'venue': '',
                'songs': details['songs'],
                'recordings': [entry],
                'setlist_pending': True,
            }
            time.sleep(0.1)

        all_known_ids.add(rec['id'])

    if new_stubs:
        print()

    for date, recs in sorted(rec_updates.items()):
        print(f'  {date}: {len(recs)} new recording(s):')
        for r in recs:
            print(f'    + [{r["id"]}]')
            print(f'      {r["title"]}')

    print()

    # ── Summary ───────────────────────────────────────────────────────────────
    total_new_recs = sum(len(v) for v in rec_updates.values())

    if not new_shows and not new_stubs and not rec_updates and not resolved:
        if skip_prune:
            print('Nothing new to add. (Skipping dead-recording check — run prune-recordings workflow.)')
            return
        print('Nothing new to add. Checking for dead recordings...')
        merged = sorted(existing, key=lambda s: s['date'])
        if year_args:
            full_years = {('19' if int(y) >= 90 else '20') + y for y in year_args}
            prune_targets = [s for s in merged if s['date'][:4] in full_years]
            rest = [s for s in merged if s['date'][:4] not in full_years]
            prune_targets, pruned = prune_dead_recordings(prune_targets)
            merged = sorted(rest + prune_targets, key=lambda s: s['date'])
        else:
            merged, pruned = prune_dead_recordings(merged)
        if not pruned:
            print('All recordings live. Everything is up to date.')
            return
        print(f'Removed {len(pruned)} dead recording(s)')
        track_lengths.finalize(merged)
        tapers.apply(merged)
        with open(JSON_PATH, 'w') as f:
            json.dump(merged, f, indent=2)
        print(f'Wrote setlists.json ({len(merged)} shows)')
        write_changelog(timestamp=datetime.now().strftime('%Y-%m-%d %H:%M:%S'), new_shows=[], rec_updates={}, pruned=pruned)
        return

    if new_shows:
        print(f'New shows from gybecc ({len(new_shows)}):')
        for s in new_shows:
            print(f'  {s["date"]}  {s["venue"]}  ({len(s["songs"])} songs)')
    if new_stubs:
        print(f'New show stubs from archive.org ({len(new_stubs)}):')
        for s in new_stubs.values():
            print(f'  {s["date"]}  ({len(s["songs"])} tracks, setlist pending gybecc)')
    if rec_updates:
        print(f'New recordings: {total_new_recs} across {len(rec_updates)} show(s)')
    if resolved:
        print(f'Setlists filled in from gybecc: {len(resolved)} show(s)')

    if dry_run:
        print('\n[dry run] No files written.')
        return

    # Apply recording updates to existing shows
    for date, new_recs in rec_updates.items():
        target = show_by_date.get(date)
        if target:
            target.setdefault('recordings', []).extend(new_recs)

    # Apply resolved setlists to pending stubs
    for date, update in resolved.items():
        show = show_by_date[date]
        show['songs'] = update['songs']
        if update['venue']:
            show['venue'] = update['venue']
        show.pop('setlist_pending', None)

    merged = sorted(existing + new_shows + list(new_stubs.values()), key=lambda s: s['date'])

    # ── Step 4: Prune dead recordings ─────────────────────────────────────────
    pruned = []
    if skip_prune:
        print('Skipping dead-recording check (--skip-prune).')
    else:
        print('Checking for dead recordings on archive.org...')
        if year_args:
            full_years = {('19' if int(y) >= 90 else '20') + y for y in year_args}
            prune_targets = [s for s in merged if s['date'][:4] in full_years]
            rest = [s for s in merged if s['date'][:4] not in full_years]
            prune_targets, pruned = prune_dead_recordings(prune_targets)
            merged = sorted(rest + prune_targets, key=lambda s: s['date'])
        else:
            merged, pruned = prune_dead_recordings(merged)
        if pruned:
            print(f'  Removed {len(pruned)} dead recording(s)')
        else:
            print('  All recordings live.')
    print()

    # Show/song lengths depend on the setlist and on every recording of the show,
    # so recompute after all of the above. Uses stored tracks only — no network.
    track_lengths.finalize(merged)
    tapers.apply(merged)

    with open(JSON_PATH, 'w') as f:
        json.dump(merged, f, indent=2)
    print(f'\nWrote setlists.json ({len(merged)} shows)')

    now = datetime.now()
    today = now.strftime('%Y-%m-%d')
    with open(LAST_RUN_PATH, 'w') as f:
        f.write(today)
    with open(LAST_UPDATE_JS, 'w') as f:
        f.write(f'const LAST_UPDATED = {json.dumps(today)};\n')

    # Enrich rec_updates with venue for changelog
    rec_updates_with_venue = {
        date: [dict(r, show_date=date, venue=show_by_date.get(date, {}).get('venue', '')) for r in recs]
        for date, recs in rec_updates.items()
    }
    resolved_shows = [
        {'date': date, 'venue': show_by_date[date].get('venue', '')}
        for date in resolved
    ]
    write_changelog(timestamp=now.strftime('%Y-%m-%d %H:%M:%S'), new_shows=new_shows, rec_updates=rec_updates_with_venue, pruned=pruned, resolved_shows=resolved_shows)

def do_backfill_lineage():
    with open(JSON_PATH) as f:
        shows = json.load(f)

    to_fill = [
        (show, rec)
        for show in shows
        for rec in show.get('recordings', [])
        if 'lineage' not in rec or 'source' not in rec
    ]

    print(f'Backfilling lineage/source for {len(to_fill)} recording(s) missing fields...\n')
    updated = 0

    for show, rec in to_fill:
        print(f'  {show["date"]} [{rec["id"]}] ... ', end='', flush=True)
        details = fetch_archive_details(rec['id'])
        rec['lineage'] = details['lineage'] or 'unknown'
        rec['source'] = details['source'] or 'unknown'
        if 'length' not in rec and details['length']:
            rec['length'] = details['length']
        summary = f'lineage={rec["lineage"][:50]}  source={rec["source"]}'
        print(summary)
        updated += 1
        time.sleep(0.1)

    print(f'\n{updated} recording(s) updated.')

    if dry_run:
        print('[dry run] No files written.')
        return

    track_lengths.finalize(shows)
    tapers.apply(shows)
    with open(JSON_PATH, 'w') as f:
        json.dump(shows, f, indent=2)
    print(f'Wrote setlists.json')

def do_retry_unknown():
    with open(JSON_PATH) as f:
        shows = json.load(f)

    to_retry = [
        (show, rec)
        for show in shows
        for rec in show.get('recordings', [])
        if rec.get('lineage') == 'unknown' or rec.get('source') == 'unknown'
    ]

    print(f'Retrying {len(to_retry)} recording(s) with unknown lineage/source...\n')
    updated = 0

    for show, rec in to_retry:
        print(f'  {show["date"]} [{rec["id"]}] ... ', end='', flush=True)
        details = fetch_archive_details(rec['id'])
        changed = False
        if rec.get('lineage') == 'unknown' and details['lineage']:
            rec['lineage'] = details['lineage']
            changed = True
        if rec.get('source') == 'unknown' and details['source']:
            rec['source'] = details['source']
            changed = True
        if changed:
            summary = f'lineage={rec["lineage"][:50]}  source={rec["source"]}'
            print(summary)
            updated += 1
        else:
            print('still unknown')
        time.sleep(0.1)

    print(f'\n{updated} recording(s) updated.')

    if dry_run:
        print('[dry run] No files written.')
        return

    with open(JSON_PATH, 'w') as f:
        json.dump(shows, f, indent=2)
    print(f'Wrote setlists.json')

def do_prune_only():
    with open(JSON_PATH) as f:
        shows = json.load(f)

    print(f'Checking {sum(len(s.get("recordings", [])) for s in shows)} recording(s) across {len(shows)} shows for dead links...\n')
    shows, pruned = prune_dead_recordings(shows)

    if not pruned:
        print('All recordings live. Nothing to remove.')
        return

    print(f'\nRemoved {len(pruned)} dead recording(s).')

    if dry_run:
        print('[dry run] No files written.')
        return

    track_lengths.finalize(shows)
    tapers.apply(shows)
    with open(JSON_PATH, 'w') as f:
        json.dump(shows, f, indent=2)
    print(f'Wrote setlists.json ({len(shows)} shows)')
    write_changelog(timestamp=datetime.now().strftime('%Y-%m-%d %H:%M:%S'), new_shows=[], rec_updates={}, pruned=pruned)

if __name__ == '__main__':
    if backfill_lineage:
        do_backfill_lineage()
    elif retry_unknown:
        do_retry_unknown()
    elif prune_only:
        do_prune_only()
    else:
        main()
