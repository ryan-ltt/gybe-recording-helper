"""Setlist song names → canonical songs. A port of normalizeSong() in src/songs.ts:
both read songs.json, so only the clean-up regexes need keeping in step."""
from __future__ import annotations

import re
from typing import TypedDict, cast

from .common import read_json


class _Songs(TypedDict):
    canonical: list[str]
    aliases: dict[str, list[str]]


_data = cast(_Songs, read_json('songs.json'))
LOOKUP = {song.lower(): song for song in _data['canonical']} | {
    alias: song for song in _data['canonical'] for alias in _data['aliases'].get(song, [])}

_CLEAN = [(re.compile(p), r) for p, r in [
    (r'\s+thanks to\b.*', ''), (r'\s+\[.*', ''), (r'\s+note\s*:.*', ''),
    (r'\s+(order not confirmed|only the confirmed|unconfirmed).*', ''), (r'\s+".*', ''),
    (r'\(soundcheck\)|\(tape\)', ''), (r'\s*\(w/[^)]+\)', ''), (r'\s*\(aborted\)', ''), (r'\s*\(\?\)', ''),
    (r'motherfucking', 'motherfucker'),
]]


def normalize(raw: str) -> str | None:
    s = raw.lower()
    for pattern, repl in _CLEAN:
        s = pattern.sub(repl, s)
    return LOOKUP.get(s.replace('motherfucker=redeemer', 'motherfucker = redeemer', 1).strip())


def in_set(raw: str) -> str | None:
    """The canonical song for a setlist entry that is part of the set (not a soundcheck or a note)."""
    return None if re.search(r'sound ?check', raw, re.I) else normalize(raw)
