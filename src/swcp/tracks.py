"""Turn raw FIT tracks into clean, merged, classified, simplified day tracks.

Each day becomes a list of *segments*, each one of:
  - "walk"   – on foot
  - "ferry"  – sustained speed above walking pace (estuary ferries, water taxis, lifts)
  - "gap"    – a jump with no recording (watch paused / GPS lost / between parts)
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
from pyproj import Transformer
from shapely.geometry import LineString

from .geo import haversine
from .strava import Activity, Track, read_activities, read_track

LOCAL_TZ = ZoneInfo("Europe/London")

SPIKE_SPEED = 12.0  # m/s; in *and* out above this → GPS spike
GAP_DIST = 250.0  # m; a single step longer than this is an unrecorded jump
SHORT_GAP_DIST = 600.0  # m; jumps shorter than this are GPS dropouts and drawn as walking
FERRY_SPEED = 12 / 3.6  # m/s, sustained over the window below
FERRY_WINDOW = 60.0  # s, centred window for the speed estimate
FERRY_MIN_DIST = 300.0  # m; shorter fast stretches are ignored (a jog downhill, GPS noise)
SIMPLIFY_TOL = 5.0  # m, Douglas–Peucker on British National Grid
ASCENT_HYSTERESIS = 3.0  # m

_to_bng = Transformer.from_crs("EPSG:4326", "EPSG:27700", always_xy=True)
_from_bng = Transformer.from_crs("EPSG:27700", "EPSG:4326", always_xy=True)


@dataclass
class Segment:
    kind: str  # walk | ferry | gap
    t: np.ndarray
    lat: np.ndarray
    lon: np.ndarray
    ele: np.ndarray

    @property
    def length_m(self) -> float:
        if len(self.lat) < 2:
            return 0.0
        return float(haversine(self.lat[:-1], self.lon[:-1], self.lat[1:], self.lon[1:]).sum())


@dataclass
class Day:
    day: int
    activities: list[Activity]
    segments: list[Segment] = field(default_factory=list)

    @property
    def date(self):
        t0 = next(s.t[0] for s in self.segments if len(s.t))
        return datetime.fromtimestamp(t0, tz=timezone.utc).astimezone(LOCAL_TZ).date()

    def of_kind(self, *kinds: str) -> list[Segment]:
        return [s for s in self.segments if s.kind in kinds]


# ---------------------------------------------------------------- cleaning


def _drop_spikes(tr: Track) -> Track:
    keep = np.ones(len(tr.t), dtype=bool)
    if len(tr.t) < 3:
        return tr
    d = haversine(tr.lat[:-1], tr.lon[:-1], tr.lat[1:], tr.lon[1:])
    dt = np.maximum(np.diff(tr.t), 1.0)
    v = d / dt
    spike = (v[:-1] > SPIKE_SPEED) & (v[1:] > SPIKE_SPEED)
    keep[1:-1] = ~spike
    return Track(tr.t[keep], tr.lat[keep], tr.lon[keep], tr.ele[keep])


def _fill_elevation(ele: np.ndarray) -> np.ndarray:
    ele = ele.copy()
    bad = np.isnan(ele)
    if bad.all():
        return np.zeros_like(ele)
    if bad.any():
        idx = np.arange(len(ele))
        ele[bad] = np.interp(idx[bad], idx[~bad], ele[~bad])
    return ele


def _classify(tr: Track) -> list[Segment]:
    """Split a single activity's track into walk / ferry / gap segments."""
    n = len(tr.t)
    if n < 2:
        return []
    step = haversine(tr.lat[:-1], tr.lon[:-1], tr.lat[1:], tr.lon[1:])
    is_gap = step > GAP_DIST

    # Centred-window speed, ignoring gap steps.
    cum = np.concatenate([[0.0], np.cumsum(np.where(is_gap, 0.0, step))])
    lo = np.searchsorted(tr.t, tr.t - FERRY_WINDOW / 2, side="left")
    hi = np.minimum(np.searchsorted(tr.t, tr.t + FERRY_WINDOW / 2, side="right") - 1, n - 1)
    span = np.maximum(tr.t[hi] - tr.t[lo], 1.0)
    v = (cum[hi] - cum[lo]) / span
    fast_step = (v[:-1] > FERRY_SPEED) & (v[1:] > FERRY_SPEED) & ~is_gap

    # Label each step, then demote short fast runs back to walking.
    kind = np.where(is_gap, "gap", np.where(fast_step, "ferry", "walk")).astype(object)
    i = 0
    while i < len(kind):
        if kind[i] == "ferry":
            j = i
            while j < len(kind) and kind[j] == "ferry":
                j += 1
            if step[i:j].sum() < FERRY_MIN_DIST:
                kind[i:j] = "walk"
            i = j
        else:
            i += 1

    # Group consecutive steps of the same kind into segments (sharing endpoints).
    segs: list[Segment] = []
    i = 0
    while i < len(kind):
        j = i
        while j < len(kind) and kind[j] == kind[i]:
            j += 1
        sl = slice(i, j + 1)  # steps i..j-1 cover points i..j
        segs.append(Segment(kind[i], tr.t[sl], tr.lat[sl], tr.lon[sl], tr.ele[sl]))
        i = j
    return segs


def _join_gap(a: Segment, b: Segment) -> Segment | None:
    """A gap segment between the end of `a` and the start of `b`, if they're apart."""
    d = float(haversine(a.lat[-1], a.lon[-1], b.lat[0], b.lon[0]))
    if d <= GAP_DIST:
        return None
    return Segment(
        "gap",
        np.array([a.t[-1], b.t[0]]),
        np.array([a.lat[-1], b.lat[0]]),
        np.array([a.lon[-1], b.lon[0]]),
        np.array([a.ele[-1], b.ele[0]]),
    )


def load_days(zip_path: Path) -> list[Day]:
    acts = read_activities(zip_path)
    by_day: dict[int, list[Activity]] = {}
    for a in acts:
        by_day.setdefault(a.day, []).append(a)

    days = []
    for d, parts in sorted(by_day.items()):
        day = Day(d, parts)
        for a in parts:
            tr = _drop_spikes(read_track(zip_path, a.filename))
            tr.ele = _fill_elevation(tr.ele)
            segs = _classify(tr)
            if day.segments and segs:
                g = _join_gap(day.segments[-1], segs[0])
                if g:
                    day.segments.append(g)
            day.segments.extend(segs)
        day.segments = _absorb_short_gaps(day.segments)
        days.append(day)
    return days


def _absorb_short_gaps(segs: list[Segment]) -> list[Segment]:
    """Short gaps are GPS dropouts, not transfers: relabel as walk and merge neighbours."""
    for s in segs:
        if s.kind == "gap" and s.length_m < SHORT_GAP_DIST:
            s.kind = "walk"
    merged: list[Segment] = []
    for s in segs:
        if merged and merged[-1].kind == s.kind == "walk" and merged[-1].t[-1] <= s.t[0]:
            m = merged[-1]
            # Segments share their boundary point; drop the duplicate.
            same = m.t[-1] == s.t[0]
            sl = slice(1, None) if same else slice(None)
            merged[-1] = Segment(
                "walk",
                np.concatenate([m.t, s.t[sl]]),
                np.concatenate([m.lat, s.lat[sl]]),
                np.concatenate([m.lon, s.lon[sl]]),
                np.concatenate([m.ele, s.ele[sl]]),
            )
        else:
            merged.append(s)
    return merged


# ---------------------------------------------------------------- derived values


def simplify(seg: Segment, tol: float = SIMPLIFY_TOL) -> list[list[float]]:
    """Douglas–Peucker in metres; returns [[lon, lat], ...] rounded to ~1 m."""
    if seg.kind == "gap" or len(seg.lat) <= 2:
        coords = list(zip(seg.lon, seg.lat))
    else:
        x, y = _to_bng.transform(seg.lon, seg.lat)
        simp = LineString(np.column_stack([x, y])).simplify(tol, preserve_topology=False)
        sx, sy = np.asarray(simp.coords).T
        lon, lat = _from_bng.transform(sx, sy)
        coords = list(zip(lon, lat))
    return [[round(float(lo), 5), round(float(la), 5)] for lo, la in coords]


def smooth_elevation(ele: np.ndarray, window: int = 15) -> np.ndarray:
    if len(ele) < window:
        return ele
    k = np.ones(window) / window
    pad = window // 2
    padded = np.pad(ele, pad, mode="edge")
    return np.convolve(padded, k, mode="valid")[: len(ele)]


def ascent(ele: np.ndarray, hysteresis: float = ASCENT_HYSTERESIS) -> tuple[float, float]:
    """Total ascent/descent with a dead-band to suppress barometric noise."""
    up = down = 0.0
    ref = ele[0] if len(ele) else 0.0
    for e in ele[1:]:
        if e - ref >= hysteresis:
            up += e - ref
            ref = e
        elif ref - e >= hysteresis:
            down += ref - e
            ref = e
    return up, down
