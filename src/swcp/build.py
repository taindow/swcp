"""Write the web-ready data files for the frontend into web/public/data."""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from . import paths
from .geo import bearing, haversine
from .places import load as load_places
from .tracks import LOCAL_TZ, Day, ascent, load_days, simplify, smooth_elevation

PROFILE_STEP_M = 100.0


def _local(ts: float) -> datetime:
    return datetime.fromtimestamp(ts, tz=timezone.utc).astimezone(LOCAL_TZ)


def _write(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  wrote {path.relative_to(paths.ROOT)}  ({path.stat().st_size / 1024:,.0f} KB)")


TRANSFER_MATCH_M = 1500.0


def _load_transfers() -> list[dict]:
    """Hand-made routes (bus, taxi, ferry…) that replace straight-line gaps."""
    path = paths.CONTENT / "transfers.geojson"
    if not path.exists():
        return []
    return json.loads(path.read_text(encoding="utf-8"))["features"]


def _match_transfer(day: int, coords: list[list[float]], transfers: list[dict]) -> dict | None:
    a, b = coords[0], coords[-1]
    for t in transfers:
        if t["properties"]["day"] != day:
            continue
        tc = t["geometry"]["coordinates"]
        if (
            haversine(a[1], a[0], tc[0][1], tc[0][0]) < TRANSFER_MATCH_M
            and haversine(b[1], b[0], tc[-1][1], tc[-1][0]) < TRANSFER_MATCH_M
        ):
            return t
    return None


def _route_geojson(days: list[Day]) -> dict:
    transfers = _load_transfers()
    used = set()
    features = []
    for d in days:
        for i, seg in enumerate(d.segments):
            coords = simplify(seg)
            if len(coords) < 2:
                continue
            props = {"day": d.day, "kind": seg.kind, "seq": i}
            if seg.kind == "gap" and (t := _match_transfer(d.day, coords, transfers)):
                used.add(id(t))
                # Pin the ends to the recorded track so the lines join seamlessly.
                coords = [coords[0], *t["geometry"]["coordinates"][1:-1], coords[-1]]
                props.update(kind=t["properties"]["kind"], label=t["properties"].get("label"))
            features.append(
                {
                    "type": "Feature",
                    "properties": props,
                    "geometry": {"type": "LineString", "coordinates": coords},
                }
            )
    for t in transfers:
        if id(t) not in used:
            print(f"  ! transfer for day {t['properties']['day']} matched no gap")
    return {"type": "FeatureCollection", "features": features}


def _profile(days: list[Day]):
    """Whole-walk elevation profile sampled every PROFILE_STEP_M of *walked* distance."""
    cum_all, ele_all, lat_all, lon_all = [], [], [], []
    day_ranges = []
    offset = 0.0
    for d in days:
        start = offset
        for seg in d.of_kind("walk"):
            if len(seg.lat) < 2:
                continue
            step = haversine(seg.lat[:-1], seg.lon[:-1], seg.lat[1:], seg.lon[1:])
            cum = offset + np.concatenate([[0.0], np.cumsum(step)])
            cum_all.append(cum)
            ele_all.append(smooth_elevation(seg.ele))
            lat_all.append(seg.lat)
            lon_all.append(seg.lon)
            offset = float(cum[-1])
        day_ranges.append((d.day, start, offset))

    cum = np.concatenate(cum_all)
    grid = np.arange(0.0, cum[-1], PROFILE_STEP_M)
    ele = np.interp(grid, cum, np.concatenate(ele_all))
    lat = np.interp(grid, cum, np.concatenate(lat_all))
    lon = np.interp(grid, cum, np.concatenate(lon_all))
    profile = {
        "step_m": PROFILE_STEP_M,
        "ele": [round(float(e), 1) for e in ele],
        "lon": [round(float(x), 5) for x in lon],
        "lat": [round(float(y), 5) for y in lat],
        "days": [
            {"day": dd, "km_start": round(a / 1000, 2), "km_end": round(b / 1000, 2)}
            for dd, a, b in day_ranges
        ],
    }
    return profile, {dd: (a, b) for dd, a, b in day_ranges}


# Strava stores @-mentions as "[strava://athletes/<id>/<name length>]Name": keep just the name.
_MENTION = re.compile(r"\[strava://athletes/\d+/\d+\]")


def _strip_mentions(text: str) -> str:
    return _MENTION.sub("", text)


def _day_record(d: Day, km_range: tuple[float, float]) -> dict:
    walk = d.of_kind("walk")
    moving = d.of_kind("walk", "ferry")
    all_lat = np.concatenate([s.lat for s in moving])
    all_lon = np.concatenate([s.lon for s in moving])

    up = down = 0.0
    max_ele, max_at = -1e9, None
    for s in walk:
        e = smooth_elevation(s.ele)
        u, dn = ascent(e)
        up += u
        down += dn
        i = int(np.argmax(e))
        if e[i] > max_ele:
            max_ele, max_at = float(e[i]), [round(float(s.lon[i]), 5), round(float(s.lat[i]), 5)]

    start = [float(walk[0].lon[0]), float(walk[0].lat[0])]
    end = [float(walk[-1].lon[-1]), float(walk[-1].lat[-1])]
    acts = d.activities
    descriptions = [_strip_mentions(a.description) for a in acts if a.description]

    return {
        "day": d.day,
        "date": d.date.isoformat(),
        "title": f"Day {d.day}",
        "parts": len(acts),
        "strava_ids": [a.id for a in acts],
        "description": "\n\n".join(descriptions),
        "start_time": _local(d.segments[0].t[0]).strftime("%H:%M"),
        "end_time": _local(d.segments[-1].t[-1]).strftime("%H:%M"),
        "strava": {
            "distance_km": round(sum(a.strava_distance_m for a in acts) / 1000, 2),
            "ascent_m": round(sum(a.strava_ascent_m for a in acts)),
            "moving_s": round(sum(a.strava_moving_s for a in acts)),
            "elapsed_s": round(sum(a.strava_elapsed_s for a in acts)),
        },
        "walked_km": round(sum(s.length_m for s in walk) / 1000, 2),
        "ferry_km": round(sum(s.length_m for s in d.of_kind("ferry")) / 1000, 2),
        "ascent_m": round(up),
        "descent_m": round(down),
        "max_ele_m": round(max_ele),
        "max_ele_at": max_at,
        "km_start": round(km_range[0] / 1000, 2),
        "km_end": round(km_range[1] / 1000, 2),
        "start": [round(x, 5) for x in start],
        "end": [round(x, 5) for x in end],
        "bearing": round(bearing(start[1], start[0], end[1], end[0])),
        "bbox": [
            round(float(all_lon.min()), 5),
            round(float(all_lat.min()), 5),
            round(float(all_lon.max()), 5),
            round(float(all_lat.max()), 5),
        ],
    }


def _stats(day_recs: list[dict], profile: dict) -> dict:
    dates = [datetime.fromisoformat(r["date"]).date() for r in day_recs]
    first, last = min(dates), max(dates)
    walked = set(dates)
    rest = [
        (first + timedelta(days=i)).isoformat()
        for i in range((last - first).days + 1)
        if first + timedelta(days=i) not in walked
    ]
    hi = max(day_recs, key=lambda r: r["max_ele_m"])
    longest = max(day_recs, key=lambda r: r["strava"]["distance_km"])
    hilliest = max(day_recs, key=lambda r: r["strava"]["ascent_m"])
    return {
        "start_date": first.isoformat(),
        "end_date": last.isoformat(),
        "walking_days": len(day_recs),
        "calendar_days": (last - first).days + 1,
        "rest_days": rest,
        "strava_distance_km": round(sum(r["strava"]["distance_km"] for r in day_recs), 1),
        "strava_ascent_m": round(sum(r["strava"]["ascent_m"] for r in day_recs)),
        "strava_moving_s": sum(r["strava"]["moving_s"] for r in day_recs),
        "walked_km": round(sum(r["walked_km"] for r in day_recs), 1),
        "ferry_km": round(sum(r["ferry_km"] for r in day_recs), 1),
        "ascent_m": round(sum(r["ascent_m"] for r in day_recs)),
        "highest": {"ele_m": hi["max_ele_m"], "at": hi["max_ele_at"], "day": hi["day"]},
        "longest_day": {"day": longest["day"], "km": longest["strava"]["distance_km"]},
        "hilliest_day": {"day": hilliest["day"], "ascent_m": hilliest["strava"]["ascent_m"]},
        "profile_km": round(len(profile["ele"]) * profile["step_m"] / 1000, 1),
    }


def build_tracks() -> None:
    zip_path = paths.strava_zip()
    print(f"Reading {zip_path.name} …")
    days = load_days(zip_path)
    print(f"  {len(days)} days from {sum(len(d.activities) for d in days)} activities")

    profile, ranges = _profile(days)
    day_recs = [_day_record(d, ranges[d.day]) for d in days]
    places = load_places()
    for r in day_recs:
        p = places.get(r["day"], {})
        r["start_name"] = p.get("start")
        r["end_name"] = p.get("end")
        if p.get("title"):
            r["headline"] = p["title"]
    stats = _stats(day_recs, profile)

    out = paths.WEB_DATA
    _write(out / "route.geojson", _route_geojson(days))
    _write(out / "days.json", day_recs)
    _write(out / "profile.json", profile)
    _write(out / "stats.json", stats)
