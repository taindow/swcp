"""Read the SWCP activities straight out of the Strava bulk-export zip."""

from __future__ import annotations

import csv
import gzip
import io
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path

import fitdecode
import numpy as np

NAME_RE = re.compile(r"^SWCP Day (\d+)(?: Part (\d+))?\s*$", re.IGNORECASE)
SEMICIRCLE = 180 / 2**31


@dataclass
class Activity:
    id: str
    day: int
    part: int
    name: str
    description: str
    filename: str
    strava_distance_m: float
    strava_ascent_m: float
    strava_moving_s: float
    strava_elapsed_s: float


@dataclass
class Track:
    """Raw 1 Hz-ish track from a FIT file. Times are UTC epoch seconds."""

    t: np.ndarray
    lat: np.ndarray
    lon: np.ndarray
    ele: np.ndarray  # metres, NaN where missing


def _float(s: str) -> float:
    s = (s or "").replace(",", "").strip()
    return float(s) if s else 0.0


def read_activities(zip_path: Path) -> list[Activity]:
    """Return the SWCP activities, sorted by (day, part).

    Strava's activities.csv repeats some column names (e.g. "Distance" appears once
    in km and once in metres). The *last* occurrence holds the precise, SI-unit value,
    so we index columns by their last position.
    """
    with zipfile.ZipFile(zip_path) as z:
        text = z.read("activities.csv").decode("utf-8")
    reader = csv.reader(io.StringIO(text))
    header = next(reader)
    col = {name: i for i, name in enumerate(header)}  # later duplicates win

    acts = []
    for row in reader:
        m = NAME_RE.match(row[col["Activity Name"]])
        if not m:
            continue
        acts.append(
            Activity(
                id=row[col["Activity ID"]],
                day=int(m.group(1)),
                part=int(m.group(2) or 1),
                name=row[col["Activity Name"]].strip(),
                description=row[col["Activity Description"]].strip(),
                filename=row[col["Filename"]],
                strava_distance_m=_float(row[col["Distance"]]),
                strava_ascent_m=_float(row[col["Elevation Gain"]]),
                strava_moving_s=_float(row[col["Moving Time"]]),
                strava_elapsed_s=_float(row[col["Elapsed Time"]]),
            )
        )
    acts.sort(key=lambda a: (a.day, a.part))
    return acts


def read_track(zip_path: Path, filename: str) -> Track:
    with zipfile.ZipFile(zip_path) as z:
        raw = z.read(filename)
    if filename.endswith(".gz"):
        raw = gzip.decompress(raw)
    if not filename.removesuffix(".gz").endswith(".fit"):
        raise ValueError(f"Only FIT files are supported for now: {filename}")

    t, lat, lon, ele = [], [], [], []
    with fitdecode.FitReader(io.BytesIO(raw)) as fit:
        for frame in fit:
            if not isinstance(frame, fitdecode.FitDataMessage) or frame.name != "record":
                continue
            la = frame.get_value("position_lat", fallback=None)
            lo = frame.get_value("position_long", fallback=None)
            ts = frame.get_value("timestamp", fallback=None)
            if la is None or lo is None or ts is None:
                continue
            alt = frame.get_value("enhanced_altitude", fallback=None)
            if alt is None:
                alt = frame.get_value("altitude", fallback=None)
            t.append(ts.timestamp())
            lat.append(la * SEMICIRCLE)
            lon.append(lo * SEMICIRCLE)
            ele.append(np.nan if alt is None else float(alt))

    order = np.argsort(t, kind="stable")
    return Track(
        t=np.asarray(t)[order],
        lat=np.asarray(lat)[order],
        lon=np.asarray(lon)[order],
        ele=np.asarray(ele, dtype=float)[order],
    )
