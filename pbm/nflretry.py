"""Retry every nflverse download (2026-12-01).

nflverse re-uploads its data files (schedules, players, play-by-play, injuries...) on GitHub several times a day.
Grabbing a file mid-upload returns a broken parquet ("File out of specification: must end with PAR1") and used to
fail the whole engine run (Nov 30 players.parquet, Dec 1 games.parquet). Importing this module wraps every
nflreadpy load_* function so it waits and tries again before giving up.
"""
import functools
import time

import nflreadpy as nfl

TRIES, WAIT_S = 4, 45


def _wrap(fn):
    if getattr(fn, "_pbm_retry", False):
        return fn

    @functools.wraps(fn)
    def inner(*a, **k):
        for i in range(TRIES):
            try:
                return fn(*a, **k)
            except Exception as e:  # network blips and half-uploaded files
                if i == TRIES - 1:
                    raise
                print(f"nflverse {fn.__name__} failed (try {i + 1}/{TRIES}): {e} - retrying in {WAIT_S}s", flush=True)
                time.sleep(WAIT_S)

    inner._pbm_retry = True
    return inner


for _name in dir(nfl):
    if _name.startswith("load_") and callable(getattr(nfl, _name)):
        setattr(nfl, _name, _wrap(getattr(nfl, _name)))
