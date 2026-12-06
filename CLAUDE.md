# CLAUDE.md

Guidance for Claude Code and any other agents working in this repo.

## ⚠️ Never push. Everything stays local.

- **Do not `git push`, ever**, to any remote or branch, for any reason, even if it seems helpful.
- Do not create GitHub repos, PRs, issues, releases or Pages deployments, and do not run `gh` commands that write to GitHub.
- Do not add or change git remotes.
- Local commits are fine. The owner reviews and pushes everything manually.

## Project

A personal webmap of my South West Coast Path walk (Poole → Minehead, 13 Jun – 1 Aug 2026). The roadmap and progress are in [PLAN.md](PLAN.md). Keep it updated as phases complete.

- `src/swcp/`: Python data pipeline (`uv run swcp tracks`). Reads the Strava export zip in `data/raw/` and writes `web/public/data/`.
- `content/`: hand-maintained inputs (e.g. `transfers.geojson` for bus routes).
- `web/`: Vite + TypeScript + MapLibre GL 6 frontend (`npm run dev`, `npm run build`).
- `data/` is gitignored: raw Strava export and original photos. Never commit it. The generated `web/public/data/` *is* committed.

## Conventions

- Route is drawn in a **single accent colour** for all days (no per-day colouring).
- **Display units are miles and feet** (via `web/src/units.ts`). Data files stay metric (km, m).
- Display Strava's distance/ascent figures. Our barometric ascent is only for the profile shape.
- 3D terrain is on only when the map is tilted (`Terrain3DControl`), because draped lines stretch on steep slopes in a flat view.
- Pin npm dependencies to exact versions released at least two weeks earlier.
- MapLibre 6 needs `setWorkerUrl()` with the worker imported via `?url` (see `web/src/map.ts`).
