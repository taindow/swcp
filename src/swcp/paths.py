"""Project paths. Everything is resolved relative to the repo root."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

RAW = ROOT / "data" / "raw"
STRAVA_DIR = RAW / "strava"
PHOTOS_DIR = RAW / "photos"

CONTENT = ROOT / "content"  # hand-written, committed (titles, place names, overrides)

WEB_DATA = ROOT / "web" / "public" / "data"
WEB_PHOTOS = ROOT / "web" / "public" / "photos"


def strava_zip() -> Path:
    zips = sorted(STRAVA_DIR.glob("export_*.zip"))
    if not zips:
        raise FileNotFoundError(f"No Strava export_*.zip found in {STRAVA_DIR}")
    return zips[-1]
