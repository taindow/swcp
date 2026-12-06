"""SWCP webmap data pipeline.

    uv run swcp tracks    # Strava export → web/public/data/{route.geojson,days,profile,stats}.json
    uv run swcp places    # draft missing day start/end names into content/days.yaml
    uv run swcp photos    # photo zips → web/public/photos + web/public/data/photos.json
    uv run swcp pick      # local page to choose one photo from each group of similar shots
"""

import argparse


def main() -> None:
    parser = argparse.ArgumentParser(prog="swcp", description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("tracks", help="process Strava tracks into web data")
    sub.add_parser("photos", help="place photos on the route and publish the ones not hidden")
    sub.add_parser("pick", help="choose one photo from each group of similar shots (local page)")
    sub.add_parser("places", help="draft missing day place names into content/days.yaml (OSM)")
    args = parser.parse_args()

    if args.cmd == "tracks":
        from .build import build_tracks

        build_tracks()
    elif args.cmd == "places":
        from .places import draft_places

        draft_places()
    elif args.cmd == "photos":
        from .photos import build_photos

        build_photos()
    elif args.cmd == "pick":
        from .pick import serve

        serve()
