"""
A planned session as a Garmin FIT workout file (the dashboard's Export .fit).

The same steps Send to device puts on the watch (session_steps, the interval
sets folded by _fold_repeats, the same bands), written as FIT workout messages
instead of intervals.icu text. Pure -- no I/O.

Things easy to re-break:
- Every target is absolute, since nothing re-reads the zones on the way: bpm
  from the profile's LTHR (intervals.icu applies its own), watts, and m/s for a
  swim. A missing threshold means a step with no target, as in Send to device.
- FIT stores a custom heart rate as bpm + 100 and custom power as watts + 1000
  (lower values mean a percentage), and speed in mm/s.
- A repeat is a step of its own AFTER the steps it repeats: it holds the index
  of the first one and the number of reps in total.
- No pool length is written: the plan does not know it.
"""

from __future__ import annotations

import re
import struct
import unicodedata
from datetime import datetime, timezone

from fitdecode.utils import compute_crc

from app.intervals.workout import (
    RUN_HR_BANDS,
    SWIM_PACE_BANDS,
    _band,
    _fold_repeats,
    _positive,
    _zones,
    bike_watts,
    session_steps,
)

FIT_EPOCH = datetime(1989, 12, 31, tzinfo=timezone.utc)

# discipline -> FIT (sport, sub_sport): running, cycling, lap swimming, strength.
SPORT = {"run": (1, 0), "bike": (2, 0), "swim": (5, 17), "strength": (10, 20)}
INTENSITY = {"active": 0, "rest": 1, "warmup": 2, "cooldown": 3}

FILE_TYPE_WORKOUT = 5
MANUFACTURER_DEVELOPMENT = 255
DURATION_TIME = 0
DURATION_REPEAT = 6  # repeat_until_steps_cmplt
TARGET_SPEED, TARGET_HR, TARGET_OPEN, TARGET_POWER = 0, 1, 2, 4
HR_OFFSET = 100
POWER_OFFSET = 1000

# FIT base types: (base type byte, struct format).
ENUM, UINT16, UINT32, UINT32Z = (0x00, "B"), (0x84, "H"), (0x86, "I"), (0x8C, "I")
STRING = 0x07
NAME_BYTES = 64
STEP_NAME_BYTES = 32

_OPEN = (TARGET_OPEN, 0, 0)


def session_to_fit(session: dict, profile: dict, created: datetime | None = None) -> bytes:
    """The .fit workout file for one session. ValueError when it cannot be one."""
    discipline = str(session.get("discipline") or "").lower()
    if discipline not in SPORT:
        raise ValueError(f"A {discipline or 'session with no discipline'} cannot be exported as a workout.")
    rows = _step_rows(session, discipline, profile)
    sport, sub_sport = SPORT[discipline]
    name = str(session.get("title") or "").strip() or f"{discipline.capitalize()} session"
    stamp = int(((created or datetime.now(timezone.utc)) - FIT_EPOCH).total_seconds())

    data = _message(
        0,
        [
            (0, ENUM, FILE_TYPE_WORKOUT),
            (1, UINT16, MANUFACTURER_DEVELOPMENT),
            (2, UINT16, 0),
            (3, UINT32Z, stamp),  # serial number: tells two exports apart
            (4, UINT32, stamp),
        ],
    )
    data += _message(
        26,
        [
            (4, ENUM, sport),
            (11, ENUM, sub_sport),
            (6, UINT16, len(rows)),
            (8, STRING, _text(name, NAME_BYTES)),
        ],
    )
    for index, row in enumerate(rows):
        # The definition is the same for every step, so it is written once.
        data += _message(27, [(254, UINT16, index), *row], define=index == 0)

    header = struct.pack("<BBHI4s", 14, 0x10, 2100, len(data), b".FIT")
    header += struct.pack("<H", compute_crc(header))
    body = header + data
    return body + struct.pack("<H", compute_crc(body))


def fit_filename(session: dict, date: str | None) -> str:
    """"2026-12-28-vo2max-intervals-4-x-3-min.fit": ASCII, safe on every system."""
    title = unicodedata.normalize("NFKD", str(session.get("title") or "")).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:60].strip("-")
    if not slug:
        slug = f"{re.sub(r'[^a-z]', '', str(session.get('discipline') or '').lower())}-session".strip("-")
    return "-".join(part for part in (date, slug) if part) + ".fit"


def _step_rows(session: dict, discipline: str, profile: dict) -> list[list[tuple]]:
    """The workout_step messages' fields, repeats included, in file order."""
    # (name, milliseconds, target, intensity): plain tuples, so equal
    # reps compare equal and _fold_repeats folds them.
    steps = [
        (
            step.cue,
            round(step.minutes * 60) * 1000,
            _target(discipline, step.zone, step.target_power_w, profile),
            INTENSITY[step.intensity],
        )
        for step in session_steps(session)
    ]
    rows: list[list[tuple]] = []
    for block in _fold_repeats(steps):
        reps = None
        if isinstance(block[0], str):  # "5x" opens a repeat
            reps, block = int(block[0][:-1]), block[1:]
        first = len(rows)
        for cue, ms, (kind, low, high), intensity in block:
            rows.append(_step_fields(cue, DURATION_TIME, ms, kind, 0, low, high, intensity))
        if reps is not None:
            rows.append(_step_fields("", DURATION_REPEAT, first, TARGET_OPEN, reps, 0, 0, INTENSITY["active"]))
    return rows


def _step_fields(name, duration_type, duration, target_type, target, low, high, intensity) -> list[tuple]:
    return [
        (0, STRING, _text(name, STEP_NAME_BYTES)),
        (1, ENUM, duration_type),
        (2, UINT32, duration),
        (3, ENUM, target_type),
        (4, UINT32, target),  # 0 = the custom range below; reps on a repeat
        (5, UINT32, low),
        (6, UINT32, high),
        (7, ENUM, intensity),
    ]


def _target(discipline: str, zone, target_power_w, profile: dict) -> tuple[int, int, int]:
    """(target type, custom low, custom high) in FIT units; _OPEN for none."""
    zones = _zones(zone)
    if discipline == "run":
        lthr = _positive(profile.get("lthr_bpm"))
        if not zones or lthr is None:
            return _OPEN
        low, high = _band(RUN_HR_BANDS, zones)
        return TARGET_HR, round(lthr * low / 100) + HR_OFFSET, round(lthr * high / 100) + HR_OFFSET
    if discipline == "bike":
        watts = bike_watts(zones, target_power_w, _positive(profile.get("ftp_w")))
        if watts is None:
            return _OPEN
        return TARGET_POWER, watts[0] + POWER_OFFSET, watts[1] + POWER_OFFSET
    if discipline == "swim":
        css = _positive(profile.get("css_sec_100m"))
        if not zones or css is None:
            return _OPEN
        fast, slow = _band(SWIM_PACE_BANDS, zones)
        return TARGET_SPEED, round(100_000 / (css * slow)), round(100_000 / (css * fast))
    return _OPEN  # strength: time only


def _text(value: str, size: int) -> bytes:
    """A null-terminated UTF-8 string of exactly `size` bytes, never cut mid-character."""
    raw = value.encode("utf-8")[: size - 1].decode("utf-8", "ignore").encode("utf-8")
    return raw.ljust(size, b"\0")


def _message(number: int, fields: list[tuple], define: bool = True) -> bytes:
    """One data message (local type 0), after its definition when `define` is set."""
    out = b""
    if define:
        out += struct.pack("<BBBHB", 0x40, 0, 0, number, len(fields))
        for field, kind, value in fields:
            size, base = (len(value), STRING) if kind == STRING else (struct.calcsize(kind[1]), kind[0])
            out += struct.pack("<BBB", field, size, base)
    out += b"\0"
    for _, kind, value in fields:
        out += value if kind == STRING else struct.pack("<" + kind[1], value)
    return out
