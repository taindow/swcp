# SWCP

A webmap of my South West Coast Path walk (Poole → Minehead, 13 Jun – 1 Aug 2026).

See [PLAN.md](PLAN.md) for the roadmap.

## Data pipeline

Raw inputs live in `data/raw/` (gitignored):

- `data/raw/strava/export_*.zip`: Strava bulk export
- `data/raw/photos/*.zip`: Google Photos album download

```sh
uv run swcp tracks   # → web/public/data/{route.geojson,days.json,profile.json,stats.json}
```
