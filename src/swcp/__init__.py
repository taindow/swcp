"""SWCP webmap data pipeline.

    uv run swcp tracks    # Strava export → web/public/data/{route.geojson,days,profile,stats}.json
"""

import argparse


def main() -> None:
    parser = argparse.ArgumentParser(prog="swcp", description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("tracks", help="process Strava tracks into web data")
    args = parser.parse_args()

    if args.cmd == "tracks":
        from .build import build_tracks

        build_tracks()
