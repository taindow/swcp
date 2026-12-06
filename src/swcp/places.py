"""Per-day place names in content/days.yaml.

`swcp places` drafts start/end names for any day that doesn't have them yet, by reverse
matching each day's start and end point to the nearest OpenStreetMap settlement (one
Overpass query, cached in data/cache/). Existing entries are never overwritten, so hand edits are safe.
`swcp tracks` then merges the file into days.json.

    1:
      start: South Haven Point
      end: Swanage
      title: optional headline for the day (shown instead of "Start to End")
"""

from __future__ import annotations

import json
import urllib.parse
import urllib.request

import yaml

from . import paths
from .geo import haversine

DAYS_YAML = paths.CONTENT / "days.yaml"
OVERPASS = "https://overpass-api.de/api/interpreter"
USER_AGENT = "swcp-webmap/0.1 (personal walking map)"
CACHE = paths.ROOT / "data" / "cache" / "osm_places.json"
# Every named settlement along the South West coast, fetched once and cached.
QUERY = """[out:json][timeout:120];
node["place"~"^(city|town|village|hamlet)$"]["name"](49.85,-5.85,51.35,-1.80);
out;"""
# Bigger places win unless a smaller one is much closer: effective distance = metres / weight.
WEIGHT = {"city": 4.0, "town": 3.0, "village": 1.6, "hamlet": 0.45}

HEADER = """\
# Per-day text for the story. Edit freely: `uv run swcp places` only fills in missing names,
# and `uv run swcp tracks` merges this file into web/public/data/days.json.
#   start / end: place names for the day's start and finish
#   title: optional headline, shown instead of "Start to End"
"""


def load() -> dict[int, dict]:
    if not DAYS_YAML.exists():
        return {}
    data = yaml.safe_load(DAYS_YAML.read_text(encoding="utf-8")) or {}
    return {int(k): (v or {}) for k, v in data.items()}


def save(entries: dict[int, dict]) -> None:
    lines = [HEADER]
    for day in sorted(entries):
        lines.append(f"{day}:")
        for key in ("start", "end", "title"):
            if entries[day].get(key):
                lines.append(f"  {key}: {json.dumps(entries[day][key], ensure_ascii=False)}")
        lines.append("")
    DAYS_YAML.write_text("\n".join(lines), encoding="utf-8")


def _osm_places() -> list[dict]:
    if not CACHE.exists():
        print("  fetching OSM place names (Overpass) …")
        body = urllib.parse.urlencode({"data": QUERY}).encode()
        req = urllib.request.Request(OVERPASS, data=body, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=180) as res:
            data = json.load(res)
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        CACHE.write_text(json.dumps(data["elements"]), encoding="utf-8")
    return json.loads(CACHE.read_text(encoding="utf-8"))


def nearest_place(lon: float, lat: float, places: list[dict]) -> str | None:
    best, best_score = None, float("inf")
    for p in places:
        d = haversine(lat, lon, p["lat"], p["lon"])
        if d > 6000:
            continue
        score = d / WEIGHT.get(p["tags"]["place"], 1.0)
        if score < best_score:
            best, best_score = p["tags"]["name"], score
    return best


def draft_places() -> None:
    days = json.loads((paths.WEB_DATA / "days.json").read_text(encoding="utf-8"))
    entries = load()
    places = _osm_places()

    def name(pt: list[float]) -> str | None:
        return nearest_place(pt[0], pt[1], places)

    prev_end: str | None = None
    for d in days:
        e = entries.setdefault(d["day"], {})
        if not e.get("start"):
            # Usually where the previous day finished.
            e["start"] = prev_end if prev_end and _near(d["start"], days[d["day"] - 2]["end"]) else name(d["start"])
        if not e.get("end"):
            e["end"] = name(d["end"])
        prev_end = e["end"]
    save(entries)
    print(f"  wrote {DAYS_YAML.relative_to(paths.ROOT)}")


def _near(a: list[float], b: list[float], tol: float = 0.01) -> bool:
    return abs(a[0] - b[0]) < tol and abs(a[1] - b[1]) < tol
