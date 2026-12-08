"""python -m pipeline COMMAND --help

  gybe [YY ...]          daily: new shows from gybecc, new recordings from archive.org
  gybe-prune             drop recordings whose archive.org page 404s
  gybe-lineage           fetch missing lineage/source (--unknown: retry 'unknown' ones)
  gybe-rescrape T ...    re-read shows from gybecc: a date, year suffixes or 'all'
  gybe-compare [T ...]   report setlists that differ from gybecc (--fix to take gybecc's)
  bands [SLUG]           daily: other bands from setlist.fm and archive.org
  add-band               add a band to bands.json and import it
  enrich                 recompute lengths and credits (no network unless a backfill is asked for)
  unknown                list recordings with unknown lineage/source"""
from __future__ import annotations

import argparse
import json
import re
from collections.abc import Callable

from . import bands, enrich, gybe
from .common import ROOT, read_shows, write_json


def run_enrich(a: argparse.Namespace) -> None:
    before = (ROOT / 'setlists.json').read_text(encoding='utf-8')
    shows = read_shows()
    if a.lengths:
        enrich.backfill_lengths(shows)
    if a.credits:
        if not (a.credits == ['all'] or all(re.fullmatch(r'\d{4}', y) for y in a.credits)):
            raise SystemExit('--credits takes "all" or one or two years')
        enrich.backfill_credits(shows, None if a.credits == ['all'] else (a.credits[0], a.credits[-1]), a.refetch)
    if a.youtube:
        enrich.backfill_youtube(shows, a.refetch)
    enrich.report(shows, enrich.finalize(shows))
    if json.dumps(shows, indent=2) == before:
        print('setlists.json unchanged')
    elif a.dry_run:
        print('[dry run] not written')
    else:
        write_json('setlists.json', shows)
        print('Wrote setlists.json')


def run_bands(a: argparse.Namespace) -> None:
    failed = []
    for band in [bands.band(a.slug)] if a.slug else [x for x in bands.bands() if x['managed_by'] != 'legacy']:
        try:
            bands.update(band, not a.no_setlists, a.all, a.page, a.dry_run)
        except Exception as err:   # one band failing mustn't stop the others
            print(f'{band["slug"]} failed: {err}')
            failed.append(band['slug'])
    if failed:
        raise SystemExit(f'failed: {", ".join(failed)}')


def main() -> None:
    p = argparse.ArgumentParser(prog='python -m pipeline', description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest='cmd', required=True)
    dry = argparse.ArgumentParser(add_help=False)
    dry.add_argument('--dry-run', action='store_true', help="don't write files")

    g = sub.add_parser('gybe', parents=[dry])
    g.add_argument('years', nargs='*', help='two-digit years (default: next, this and last); also limits pruning')
    g.add_argument('--all-recordings', action='store_true', help='every archive.org recording, not just recent uploads')
    g.add_argument('--skip-prune', action='store_true')
    sub.add_parser('gybe-prune', parents=[dry])
    sub.add_parser('gybe-lineage', parents=[dry]).add_argument('--unknown', action='store_true')
    sub.add_parser('gybe-rescrape').add_argument('targets', nargs='+')
    c = sub.add_parser('gybe-compare')
    c.add_argument('targets', nargs='*')
    c.add_argument('--fix', action='store_true')
    c.add_argument('--verbose', action='store_true')

    b = sub.add_parser('bands', parents=[dry])
    b.add_argument('slug', nargs='?', help='one band (default: all but GY!BE)')
    b.add_argument('--all', action='store_true', help='every setlist.fm page and archive.org recording')
    b.add_argument('--page', type=int, default=1, help='first setlist.fm listing page')
    b.add_argument('--no-setlists', action='store_true', help='recordings only')
    sub.add_parser('add-band')

    e = sub.add_parser('enrich', parents=[dry])
    e.add_argument('--lengths', action='store_true', help='fetch lengths for recordings without one')
    e.add_argument('--credits', nargs='+', metavar='all|YEAR', help='fetch taper credits (years inclusive)')
    e.add_argument('--youtube', action='store_true', help='YouTube lengths via yt-dlp')
    e.add_argument('--refetch', action='store_true', help='also refetch credits/YouTube lengths already known')
    sub.add_parser('unknown')

    a = p.parse_args()
    commands: dict[str, Callable[[], None]] = {
        'gybe': lambda: gybe.update(a.years or None, a.all_recordings, a.skip_prune, a.dry_run),
        'gybe-prune': lambda: gybe.prune_all(a.dry_run),
        'gybe-lineage': lambda: gybe.refetch_lineage(a.unknown, a.dry_run),
        'gybe-rescrape': lambda: gybe.rescrape(a.targets),
        'gybe-compare': lambda: gybe.compare(a.targets, a.fix, a.verbose),
        'bands': lambda: run_bands(a),
        'add-band': bands.add_band,
        'enrich': lambda: run_enrich(a),
        'unknown': lambda: enrich.unknown_report(read_shows()),
    }
    commands[a.cmd]()


if __name__ == '__main__':
    main()
