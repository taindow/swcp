"""Photos: read the Google Photos zips, place each photo on the route, find similar-photo
groups, and write web-sized images plus web/public/data/photos.json.

    uv run swcp photos   # build (only photos not hidden in content/photos.yaml are published)
    uv run swcp pick     # local page to choose one photo from each group of similar shots

Placement, best first: (1) the watch track at the photo's timestamp, when within
TRACK_MATCH_S of a track point; (2) the phone's own GPS; (3) unplaced (story only).
"""

from __future__ import annotations

import io
import json
import zipfile
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import yaml
from PIL import Image, ImageOps

from . import paths
from .geo import haversine
from .tracks import LOCAL_TZ, load_days

TRACK_MATCH_S = 120
CACHE = paths.ROOT / "data" / "cache" / "photos"
META = CACHE / "meta.json"
PHOTOS_YAML = paths.CONTENT / "photos.yaml"
THUMB_PX = 480
LARGE_PX = 1920

# Similar-photo groups: consecutive shots this close in time are "the same moment" …
GROUP_ALWAYS_S = 45
# … and up to this far apart if they also look alike (dHash Hamming distance, 0–64).
GROUP_MAX_S = 300
GROUP_HASH = 20

# Round 2 (looser, over the photos kept after round 1): same day and taken close together
# on the ground (each step within ROUND2_STEP_M, the whole group within ROUND2_SPAN_M of its
# first photo, up to 2 h apart), or looking alike within ROUND2_ALIKE_S and 1.5 km.
# Unplaced photos chain by time (15 min) or likeness.
ROUND2_STEP_M = 400
ROUND2_SPAN_M = 600
ROUND2_HASH = 26
ROUND2_ALIKE_S = 2700

EXIF_IFD, GPS_IFD = 0x8769, 0x8825
DATETIME_ORIGINAL, OFFSET_TIME_ORIGINAL = 36867, 36881

PHOTOS_HEADER = """\
# Photos. `uv run swcp pick` fills in `hide` and `reviewed` for you; edit freely.
#   hide:     photo ids not shown on the site
#   reviewed: groups of similar photos you've been through (keyed by the group's first photo)
#   place:    id: [lon, lat] to set a photo's location by hand
#   captions: id: "caption" shown with the photo
#   groups2:  round-2 groups (looser: photos close together), worked out once and kept here
"""


@dataclass
class Photo:
    id: str
    zip: str
    name: str
    time: float  # unix seconds
    local: str  # ISO local time
    w: int
    h: int
    gps: list[float] | None  # [lon, lat] from the phone
    lonlat: list[float] | None = None  # final position
    source: str = "none"  # track | gps | manual | none
    day: int | None = None
    gps_vs_track_m: float | None = None
    dhash: str = ""
    group: str | None = None  # id of the group's first photo, if in a group of 2+
    extra: dict = field(default_factory=dict)


# ---------------------------------------------------------------- reading


def _zips() -> list[Path]:
    return sorted(paths.PHOTOS_DIR.glob("*.zip"))


def _rational(v) -> float:
    return float(v[0]) / float(v[1]) if isinstance(v, tuple) else float(v)


def _gps(exif) -> list[float] | None:
    g = exif.get_ifd(GPS_IFD)
    if not g or 2 not in g or 4 not in g:
        return None
    dms = lambda x: _rational(x[0]) + _rational(x[1]) / 60 + _rational(x[2]) / 3600  # noqa: E731
    lat = dms(g[2]) * (-1 if g.get(1) == "S" else 1)
    lon = dms(g[4]) * (-1 if g.get(3) == "W" else 1)
    if lat == 0 and lon == 0:
        return None
    return [round(lon, 6), round(lat, 6)]


def _time(exif) -> tuple[float, str] | None:
    e = exif.get_ifd(EXIF_IFD)
    dt = e.get(DATETIME_ORIGINAL)
    if not dt:
        return None
    off = e.get(OFFSET_TIME_ORIGINAL)  # trust it (see PLAN.md): some photos are +02:00
    naive = datetime.strptime(dt, "%Y:%m:%d %H:%M:%S")
    if off:
        sign = -1 if off.startswith("-") else 1
        hh, mm = off[1:].split(":")
        aware = naive.replace(tzinfo=timezone(sign * timedelta(hours=int(hh), minutes=int(mm))))
    else:
        aware = naive.replace(tzinfo=LOCAL_TZ)
    local = aware.astimezone(LOCAL_TZ)
    return aware.timestamp(), local.isoformat(timespec="seconds")


def _dhash(img: Image.Image) -> str:
    """64-bit difference hash: compares neighbouring pixels of a 9×8 greyscale thumbnail."""
    g = np.asarray(img.convert("L").resize((9, 8), Image.Resampling.LANCZOS), dtype=np.int16)
    bits = (g[:, 1:] > g[:, :-1]).flatten()
    return f"{int(''.join('1' if b else '0' for b in bits), 2):016x}"


def hamming(a: str, b: str) -> int:
    return bin(int(a, 16) ^ int(b, 16)).count("1")


def _read_all() -> list[Photo]:
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / "thumb").mkdir(exist_ok=True)
    photos: dict[str, Photo] = {}
    for zp in _zips():
        with zipfile.ZipFile(zp) as z:
            for info in z.infolist():
                name = info.filename
                base = Path(name).name
                if not base.lower().endswith((".jpg", ".jpeg")) or base.startswith("Screenshot"):
                    continue
                pid = Path(base).stem
                if pid in photos:
                    continue  # the same photo in two zips
                with z.open(info) as f:
                    img = Image.open(io.BytesIO(f.read()))
                exif = img.getexif()
                t = _time(exif)
                if not t:
                    print(f"  skip {base}: no timestamp")
                    continue
                img.draft("RGB", (THUMB_PX * 2, THUMB_PX * 2))  # fast JPEG downscale on decode
                img = ImageOps.exif_transpose(img)
                thumb = img.copy()
                thumb.thumbnail((THUMB_PX, THUMB_PX), Image.Resampling.LANCZOS)
                thumb.convert("RGB").save(CACHE / "thumb" / f"{pid}.webp", quality=72)
                w, h = Image.open(io.BytesIO(z.read(info))).size
                o = exif.get(274, 1)
                if o in (5, 6, 7, 8):
                    w, h = h, w
                photos[pid] = Photo(
                    id=pid, zip=zp.name, name=name, time=t[0], local=t[1], w=w, h=h, gps=_gps(exif), dhash=_dhash(thumb)
                )
    return sorted(photos.values(), key=lambda p: p.time)


# ---------------------------------------------------------------- placing


def _track_points():
    days = load_days(paths.strava_zip())
    t, lat, lon, day = [], [], [], []
    for d in days:
        for s in d.segments:
            if s.kind != "walk":
                continue
            t.append(s.t)
            lat.append(s.lat)
            lon.append(s.lon)
            day.append(np.full(len(s.t), d.day))
    t = np.concatenate(t)
    order = np.argsort(t)
    walk_dates = {d.date: d.day for d in days}
    return t[order], np.concatenate(lat)[order], np.concatenate(lon)[order], np.concatenate(day)[order], walk_dates


def _place(photos: list[Photo], manual: dict) -> None:
    t, lat, lon, day, walk_dates = _track_points()
    for p in photos:
        i = int(np.clip(np.searchsorted(t, p.time), 1, len(t) - 1))
        j = i - 1 if abs(t[i - 1] - p.time) < abs(t[i] - p.time) else i
        if abs(t[j] - p.time) <= TRACK_MATCH_S:
            # Interpolate between the two track points either side of the photo.
            a, b = (i - 1, i)
            f = 0.0 if t[b] == t[a] else float(np.clip((p.time - t[a]) / (t[b] - t[a]), 0, 1))
            p.lonlat = [round(float(lon[a] + (lon[b] - lon[a]) * f), 6), round(float(lat[a] + (lat[b] - lat[a]) * f), 6)]
            p.source = "track"
            p.day = int(day[j])
            if p.gps:
                p.gps_vs_track_m = round(haversine(p.gps[1], p.gps[0], p.lonlat[1], p.lonlat[0]))
        elif p.gps:
            p.lonlat, p.source = p.gps, "gps"
        # Day: the walking day it was taken on, else the most recent one (evenings, rest days).
        if p.day is None:
            date = datetime.fromisoformat(p.local).date()
            earlier = [d for dt, d in walk_dates.items() if dt <= date]
            p.day = walk_dates.get(date) or (max(earlier) if earlier else 1)
        if p.id in manual:
            p.lonlat, p.source = [float(x) for x in manual[p.id]], "manual"


# ---------------------------------------------------------------- grouping


def _group(photos: list[Photo]) -> None:
    """Chain consecutive shots of the same moment into groups (2+ photos)."""
    current: list[Photo] = []

    def close() -> None:
        if len(current) > 1:
            for p in current:
                p.group = current[0].id

    for p in photos:
        if current:
            prev = current[-1]
            dt = p.time - prev.time
            same = dt <= GROUP_ALWAYS_S or (dt <= GROUP_MAX_S and hamming(p.dhash, prev.dhash) <= GROUP_HASH)
            if not same:
                close()
                current = []
        current.append(p)
    close()


def round2_groups(photos: list[Photo], hidden: set[str]) -> dict[str, list[str]]:
    """Looser groups over the visible photos: {"r2-<first id>": [ids]}."""
    from .geo import haversine

    def metres(a: Photo, b: Photo) -> float:
        return float(haversine(a.lonlat[1], a.lonlat[0], b.lonlat[1], b.lonlat[0]))

    out: dict[str, list[str]] = {}
    current: list[Photo] = []

    def close() -> None:
        if len(current) > 1:
            out[f"r2-{current[0].id}"] = [p.id for p in current]

    for p in (p for p in photos if p.id not in hidden):
        same = False
        if current:
            prev, first = current[-1], current[0]
            dt = p.time - prev.time
            if p.day == prev.day:
                alike = dt <= ROUND2_ALIKE_S and hamming(p.dhash, prev.dhash) <= ROUND2_HASH
                if p.lonlat and prev.lonlat:
                    d = metres(p, prev)
                    near = d <= ROUND2_STEP_M and dt <= 7200 and (not first.lonlat or metres(p, first) <= ROUND2_SPAN_M)
                    same = near or (alike and d <= 1500)
                else:
                    same = dt <= 900 or alike
        if not same:
            close()
            current = []
        current.append(p)
    close()
    return out


def all_groups(photos: list[Photo], choices: dict) -> dict[str, list[str]]:
    """Round-1 groups (from scan) then round-2 groups (from photos.yaml), in pick order."""
    groups: dict[str, list[str]] = {}
    for p in photos:
        if p.group:
            groups.setdefault(p.group, []).append(p.id)
    return groups | choices["groups2"]


# ---------------------------------------------------------------- choices file


def load_choices() -> dict:
    data = yaml.safe_load(PHOTOS_YAML.read_text(encoding="utf-8")) if PHOTOS_YAML.exists() else None
    data = data or {}
    return {
        "hide": list(data.get("hide") or []),
        "reviewed": list(data.get("reviewed") or []),
        "place": dict(data.get("place") or {}),
        "captions": dict(data.get("captions") or {}),
        "groups2": dict(data.get("groups2") or {}),
    }


def save_choices(c: dict) -> None:
    out = {
        "hide": sorted(set(c["hide"])),
        "reviewed": sorted(set(c["reviewed"])),
        "place": c["place"],
        "captions": c["captions"],
    }
    if c.get("groups2"):
        out["groups2"] = c["groups2"]
    body = yaml.safe_dump(out, sort_keys=False, allow_unicode=True, default_flow_style=None, width=100)
    PHOTOS_YAML.write_text(PHOTOS_HEADER + body, encoding="utf-8")


# ---------------------------------------------------------------- build


def scan(force: bool = False) -> list[Photo]:
    """Read, place and group every photo. Reading the zips is slow, so the result is cached
    in data/cache/photos/meta.json until a zip changes; placing and grouping always rerun."""
    zips = _zips()
    fresh = META.exists() and all(META.stat().st_mtime > z.stat().st_mtime for z in zips)
    photos = load_meta() if fresh and not force else _read_all()
    _place(photos, load_choices()["place"])
    _group(photos)
    META.write_text(json.dumps([asdict(p) for p in photos]), encoding="utf-8")
    return photos


def load_meta() -> list[Photo]:
    return [Photo(**p) for p in json.loads(META.read_text(encoding="utf-8"))]


def report(photos: list[Photo]) -> None:
    from collections import Counter

    print(f"  {len(photos)} photos; placed by: {dict(Counter(p.source for p in photos))}")
    groups = Counter(p.group for p in photos if p.group)
    print(f"  {len(groups)} groups of similar photos covering {sum(groups.values())} photos")
    far = [p for p in photos if p.gps_vs_track_m and p.gps_vs_track_m > 300]
    for p in far:
        print(f"  note: {p.id} phone GPS is {p.gps_vs_track_m:,.0f} m from the track (track used)")


def _web_images(p: Photo) -> None:
    """thumb (from the cache) and large WebP for one photo, skipped if already there."""
    thumb = paths.WEB_PHOTOS / "thumb" / f"{p.id}.webp"
    large = paths.WEB_PHOTOS / "large" / f"{p.id}.webp"
    if not thumb.exists():
        thumb.write_bytes((CACHE / "thumb" / f"{p.id}.webp").read_bytes())
    if not large.exists():
        with zipfile.ZipFile(paths.PHOTOS_DIR / p.zip) as z:
            img = ImageOps.exif_transpose(Image.open(io.BytesIO(z.read(p.name))))
        img.thumbnail((LARGE_PX, LARGE_PX), Image.Resampling.LANCZOS)
        img.convert("RGB").save(large, quality=80, method=5)  # no EXIF carried over


def build_photos() -> None:
    print("Photos …")
    photos = scan()
    report(photos)
    choices = load_choices()
    hidden = set(choices["hide"])
    visible = [p for p in photos if p.id not in hidden]
    pending = len(set(all_groups(photos, choices)) - set(choices["reviewed"]))
    if pending:
        print(f"  {pending} groups of similar photos not reviewed yet: run `uv run swcp pick`")

    for sub in ("thumb", "large"):
        (paths.WEB_PHOTOS / sub).mkdir(parents=True, exist_ok=True)
    for k, p in enumerate(visible, 1):
        _web_images(p)
        if k % 50 == 0:
            print(f"  images {k}/{len(visible)}")
    # Remove published images of photos that are now hidden.
    keep = {p.id for p in visible}
    for f in paths.WEB_PHOTOS.glob("*/*.webp"):
        if f.stem not in keep:
            f.unlink()

    out = []
    for p in visible:
        rec = {"id": p.id, "day": p.day, "time": p.local, "w": p.w, "h": p.h}
        if p.lonlat:
            rec["lon"], rec["lat"] = p.lonlat
        if p.id in choices["captions"]:
            rec["caption"] = choices["captions"][p.id]
        out.append(rec)
    dest = paths.WEB_DATA / "photos.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size = sum(f.stat().st_size for f in paths.WEB_PHOTOS.glob("*/*.webp")) / 1e6
    print(f"  wrote {dest.relative_to(paths.ROOT)}: {len(out)} photos ({len(hidden)} hidden), images {size:,.0f} MB")
