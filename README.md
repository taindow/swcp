# SWCP

A webmap of my South West Coast Path walk (Poole → Minehead, 13 Jun – 1 Aug 2026).

See [PLAN.md](PLAN.md) for the roadmap.

## Data pipeline

Raw inputs live in `data/raw/` (gitignored):

- `data/raw/strava/export_*.zip`: Strava bulk export
- `data/raw/photos/*.zip`: Google Photos album download

```sh
uv run swcp places   # draft missing day start/end names into content/days.yaml (edit by hand)
uv run swcp tracks   # → web/public/data/{route.geojson,days.json,profile.json,stats.json}
uv run swcp pick     # choose photos from each group of similar shots (opens a local page; a looser round 2 follows)
uv run swcp photos   # → web/public/photos/{thumb,large}/*.webp + web/public/data/photos.json
```

`content/` holds hand-maintained inputs:

- `days.yaml`: per-day place names and optional headlines for the story
- `photos.yaml`: hidden photos, reviewed groups, hand-placed locations and captions
- `transfers.geojson`: bus/taxi routes that replace straight-line gaps

Story links: `#day-23`, `#rest-2026-07-10`, `#finish`, or `#map=zoom/lat/lng/bearing/pitch` for an exact view.

## Web app

```sh
cd web
npm install
npm run dev      # http://localhost:5173
npm run build    # typecheck + production build → web/dist
```

## Deploy (GitHub Pages)

`.github/workflows/pages.yml` builds `web/` and publishes it on every push to `main`. The
generated data and photos are committed, so the build needs only Node.

One-time setup (done by the owner; agents never push):

1. Create an empty repo on GitHub, e.g. `swcp`.
2. `git remote add origin git@github.com:<you>/swcp.git && git push -u origin main`
3. On GitHub: Settings → Pages → Build and deployment → Source: **GitHub Actions**.
   If the first run failed because Pages wasn't on yet, re-run it from the Actions tab.

The site appears at `https://<you>.github.io/swcp/` (the base path follows the repo name).
To test a Pages-style build locally:

```sh
cd web && VITE_BASE=/swcp/ npm run build && VITE_BASE=/swcp/ npx vite preview
# then open http://localhost:4173/swcp/
```
