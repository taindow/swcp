# SWCP Webmap: Plan

A good-looking, personal webmap of my South West Coast Path walk (summer 2026), hosted on GitHub Pages.

## What we know about the data

- Strava bulk export: `data/raw/strava/export_48246601.zip` (947 MB, 1,727 activities in total).
- The walk is **52 activities named `SWCP Day 1` … `SWCP Day 47`**, from 13 Jun to 1 Aug 2026.
  - Some days are split into parts (Day 3, 10, 13, 22). Merge them into one day.
  - Rest days fall where dates are missing (e.g. 24 Jun, 10 Jul, 21 Jul).
  - Direction: **anti-clockwise**, from South Haven Point (Poole) to Minehead.
  - About **1,132 km** and **36.8 km of ascent** (Strava figures, to be re-checked from the traces).
- Tracks are `.fit.gz` files with 1 s recording (about 8k points per day), timestamps in UTC.
- Every day has a **diary description** in `activities.csv`. That text drives the story.
- Strava-attached media (194 items) has **no EXIF** and is downscaled, so it is **not used**.
- Photos: a **curated set of Android JPEGs** with GPS EXIF, which I'll add later.

## Decisions

| Area | Choice |
|---|---|
| Experience | Full-screen map plus a **day-by-day story** (Day 1 → 47) with diary text, stats and photos. The camera flies along the coast. |
| Base map | **MapLibre GL**, a muted custom vector style, **hillshade and 3D terrain** |
| Tiles | [OpenFreeMap](https://openfreemap.org) vector tiles (free, no key) and AWS/Mapterhorn Terrarium DEM tiles (free, no key). MapTiler (with a key) is the fallback if quality or limits disappoint. |
| Extras | Elevation profile, journey stats, animated route draw, photo lightbox |
| Stack | **Python (uv)** data pipeline producing static JSON/GeoJSON, read by a **Vite + TypeScript** frontend, deployed by a **GitHub Action** to Pages |
| Privacy | Publish as-is: full traces, diary text, photos |

## Repository layout (target)

```
data/raw/            # Strava export (gitignored)
data/photos/         # original phone JPEGs (gitignored)
src/swcp/            # Python pipeline (CLI: `uv run swcp ...`)
  tracks.py          #   FIT → cleaned, merged, simplified day tracks
  photos.py          #   EXIF → geolocated, resized web images
  build.py           #   writes everything into web/public/data
web/                 # Vite + TS app
  public/data/       # generated, committed: days.geojson, days.json, profile.json, photos.json
  public/photos/     # generated, committed: resized WebP (thumb + large)
  src/
.github/workflows/pages.yml
```

Raw data stays local. Only processed, web-sized output is committed. Size budget: Pages allows about 1 GB, and we aim for under 200 MB.

---

## Phases

Each phase ends with something visible to check before moving on.

### Phase 0: Housekeeping ✅
- [x] `data/`, `web/node_modules`, `web/dist` gitignored.
- [x] Python deps through uv: `fitdecode`, `numpy`, `shapely`, `pyproj`, `Pillow`, `pyyaml`.
- [x] CLI: `uv run swcp tracks` (later: `photos`, `build`).
- [x] Initial commit.

### Phase 1: Track pipeline ✅
`uv run swcp tracks` (~35 s) reads the Strava zip directly and writes `web/public/data/`:

| File | Contents | Size |
|---|---|---|
| `route.geojson` | One LineString per segment, `{day, kind: walk/ferry/gap, seq}`, DP-simplified at 5 m | 360 KB |
| `days.json` | Per day: date, diary text, Strava stats, our stats, start/end, bearing, bbox, km range | 32 KB |
| `profile.json` | Elevation, lon, lat every 100 m of walked distance, plus day km ranges | 255 KB |
| `stats.json` | Totals, rest days, highest point, longest and hilliest day | <1 KB |

Findings:
- Distances agree with Strava within about 1% per day (1,132.6 vs 1,132.2 km total).
- **Ascent from the barometric track comes to 28.4 km, against Strava's 36.8 km.** Strava corrects with a DEM. **Show the Strava figures in the UI**; ours drive the profile shape only.
- Gaps (watch paused) drawn dashed: Day 3 has a 14 km transfer between the parts (Lulworth ranges?), Day 10 the Exmouth→Starcross ferry, Day 22 St Mawes→Falmouth.
- Ferries detected by speed: Cremyll (Day 16) and Rock→Padstow (Day 35). The short crossings (Dart, Salcombe, Fowey, Helford…) were slow enough to read as walking, so they draw as solid lines over the water. They could be hand-flagged later.
- GPS dropouts under 600 m are folded into walking.
- Rest days: 24 Jun, 10 Jul, 21 Jul.

TODO, carried forward:
- [ ] Start/end place names per day (e.g. "South Haven Point → Swanage"), from hand-written `content/days.yaml`, possibly seeded by reverse geocoding.

### Phase 2: Frontend skeleton ✅
- [x] `web/`: Vite 8 + TypeScript 7 + MapLibre GL 6 (pinned to releases at least two weeks old).
  - MapLibre 6 loads its worker from a separate file, so it's imported with `?url` and passed to `setWorkerUrl()`.
- [x] OpenFreeMap Positron base, plus Mapterhorn DEM (terrarium, 512 px WebP) → multidirectional hillshade, 3D terrain (×1.4), sky/fog.
- [x] Route from `route.geojson`: solid walk line with a light casing; ferry, bus and gap segments dashed grey.
- [x] Title card from `stats.json`. URL hash keeps the camera (`#map=zoom/lat/lon/bearing/pitch`).
- [x] Day 3 bus (Corfe → Wareham → Wool → Lulworth) drawn from `content/transfers.geojson`. That file holds hand-made routes, each matched to a day's gap by its endpoints.
- [x] Checked with headless-Chrome screenshots: overview, Purbeck/bus, tilted Exmoor coast.

### Phase 3: Design pass ✅
- [x] Custom style in `web/src/basemap.ts` over OpenFreeMap vector tiles:
  - warm paper land with faint wood, heath and sand tints;
  - quiet white roads, footpaths dotted from z12.5;
  - few labels: uppercase letter-spaced towns and cities, italic water names, peaks with heights from z11.5.
- [x] Sea: a pale shallow fill plus **real depth shading** from AWS Terrain Tiles bathymetry (a `color-relief` layer, transparent at the shore and deepening offshore).
  - We first tried blurred coastline strokes, but OpenMapTiles splits ocean polygons along a grid, so they drew seams.
- [x] Hillshade (Mapterhorn, multidirectional, warm shadows) sits *below* the sea fill. Mapterhorn has no sea tiles, which otherwise left streaks in 3D. AWS terrain was tried for 3D and was worse (seams in its seabed data).
- [x] Route in a **single colour** (`#d24e2a`): soft glow, then cream casing, then crisp core. Transfers are dotted in the same colour, with a "Bus"/"Ferry" label along the line.
- [x] Numbered day beads (from z7.5, labels from z9.5) and START / FINISH markers.
- [x] Fraunces (headings, numbers) and Inter (UI) via Google Fonts. Map labels use Noto Sans (the only glyphs OpenFreeMap serves).
- [x] Sky/fog tuned to the palette, a paper-toned vignette, restyled controls, collapsed attribution, favicon.
- [x] Review round 1:
  - title all upright;
  - **miles and feet** everywhere (`units.ts`; imperial scale bar; peak heights from `ele_ft`);
  - **satellite toggle** (Esri World Imagery under a translucent sea tint; roads, paths and buildings hidden; bluer sky);
  - **3D terrain only when tilted** (≥10° on, <6° off) so the flat view draws a crisp line;
  - `dem://` protocol fills Mapterhorn's empty sea tiles with flat sea level (no false slopes at sea in 3D).
- [x] Follow-ups:
  - terrain to z16 (Mapterhorn, ~1 m lidar detail along the route);
  - **route drawn as a true 3D screen-space line** (`web/src/routeLayer.ts`, a MapLibre custom WebGL layer): crisp at any tilt, zoom or basemap, never stretched. A stencil mask means it only draws where terrain is drawn (nothing floats in the sky). The lift above the ground scales with zoom, and the width tapers slightly with distance. Bus/ferry transfers use the same layer as round dots;
  - **satellite is the default view**; the toggle remembers the viewer's choice (localStorage).
- [ ] Further owner review.

### Phase 4: Story mode ✅ (awaiting review)
- [x] Layout: map full-bleed. Story panel on the left (desktop) or a draggable bottom sheet (mobile: drag to snap, tap the handle to cycle sizes).
- [x] Intro (title, dates, headline stats), one section per day (Strava caption, miles / ft / moving time / start time, Strava links), rest-day interstitials, finale ("Minehead. I made it!!" plus longest/hilliest day, Everests climbed).
- [x] Scroll-driven (IntersectionObserver, line 30% down the panel): the active day flies the camera to its bbox, tilted 62°, bearing = walking direction + 90° so you look in from the sea at the cliffs. The intro shows the whole route flat; the finale tilted.
- [x] Route draws in up to the current day and animates the day's walk when stepping forward. Unwalked route is a faint ghost, other days thinner and paler (opaque colour mix in the shader, no beading). Day beads highlight the active day.
- [x] "Play journey" auto-advances (5 s per day, 2.4 s per rest day); any scroll, touch or map drag stops it.
- [x] Day strip (bars scaled by ascent) to jump to any day; click any section in the panel to go to it; ↑/↓ (or j/k) step day by day. Deep links: `#day-23`, `#rest-2026-07-10`, `#finish`. `#map=z/lat/lng/bearing/pitch` still works for exact views.
- [x] Place names: `uv run swcp places` drafts `content/days.yaml` (nearest OSM town/village per start/end, one cached Overpass query). Hand edits are kept; `title:` overrides the "Start to End" heading.
- [x] Check: every day and rest day jumped to via the strip with no errors; desktop and phone screenshots.
- [ ] Owner review: check and correct the drafted place names in `content/days.yaml` (some are hamlets or parishes), then `uv run swcp tracks`.

### Phase 5: Stats and route exploring ✅ (awaiting review)
Decision: no elevation chart. A floating card took too much map, and inside the story it made the narrative busy and Strava-like; the audience is people following the journey, not gradients. Climbing shows as each day's "ft climbed" and the finale's fun facts. `profile.json` stays in the pipeline (cheap, possibly useful later).
- [x] Hover the route on the map → "Day 12 · Brixham to Strete"; click/tap it → fly to that day's story (`web/src/routeHover.ts`, snapping to the nearest 100 m profile point on screen, since the route is a custom WebGL layer).
- [x] Finale "By the numbers": Everests (4.2×), hours on the move, average day, longest/hilliest day, highest point; clickable per-day bars for miles and feet.
- [x] Desktop: the « button folds the story panel to a small rail (▶ and ») to free up the map; open by default.
- [x] Check: numbers checked against stats.json (36,798 m / 8,849 m = 4.2; 875,472 s ≈ 243 h; 1,132 km / 47 ≈ 15.0 mi a day). Highest point (988 ft) is barometric, a little under the OS figure for Great Hangman (318 m).

### Phase 6: Photos ✅ (awaiting review)
- Source: every `data/raw/photos/*.zip` (Google Photos album download; currently one zip, 416 JPGs + 23 MP4s from a Samsung S20). Read straight from the zips. **Videos and screenshots are skipped** (owner's choice). A second zip, if Google split the album, is picked up automatically.
- Findings: only 128 of 416 photos have GPS; all have `DateTimeOriginal` + `OffsetTimeOriginal` (trust the offset: 13 photos are `+02:00` and correct). Time-matching to the watch track: median 12 m error on photos that do have GPS.
- [x] `uv run swcp photos` (`src/swcp/photos.py`): EXIF time/GPS/orientation; placed by (1) the watch track when within 2 min of a track point (324), (2) phone GPS (52), else (3) unplaced (38: story strip only). Phone GPS > 300 m from the track is reported (6 photos; track wins). Day = walking day taken on, else the most recent one (evenings, rest days).
- [x] Similar-photo groups: consecutive shots ≤ 45 s apart, or ≤ 5 min apart and alike (64-bit dHash, Hamming ≤ 20). 81 groups covering 226 photos. Timing does most of the work (same-scene dHash distances vary widely).
- [x] `uv run swcp pick` (`src/swcp/pick.py`): local page (127.0.0.1 only) showing one group at a time; click (or number key) keeps one, ⌘/Ctrl/Shift-click + Enter keeps several, A keeps all, N/0 keeps none, ←/→ to revisit. Saves to `content/photos.yaml` as you go. Once round 1 is done, a looser round 2 groups the kept photos taken close together (≤ 400 m steps within 600 m, or alike within 45 min); worked out once and stored as `groups2` in `photos.yaml`.
- [x] `content/photos.yaml`: `hide`, `reviewed`, `place` (id: [lon, lat]), `captions`.
- [x] WebP: thumb 480 px (q72) and large 1920 px (q80), EXIF stripped; only photos not hidden are published, stale files removed. `photos.json`: id, day, time, w/h, lon/lat, caption.
- [x] Map: only the current day's photos, as orange camera teardrop pins on the route (none in the overview, on rest days or on other days), so the route stays the focus; click a dot for the speech-bubble popup (larger photo, day and time, ‹ › through that day's photos, click to enlarge). Replaced earlier camera pins/clusters, which cluttered the coast.
- [x] Story: a scrollable strip of each day's photos; clicking one flies to where it was taken and opens its popup (unplaced photos open the viewer).
- [x] Viewer (PhotoSwipe 5.4.4) as a framed box over the map beside the story panel (above the sheet on phones), page dimmed around it, click outside or Esc to close; swipe through all photos in trip order; caption shows day, date, time (+ caption); "show on map" flies there.
- [x] Owner: run `uv run swcp pick`, then `uv run swcp photos`, then commit `web/public/photos/` (published images are committed only after picking, to keep deleted duplicates out of git history).

### Phase 7: Polish
- [x] Loading screen (paper, title, the route line drawing itself) that lifts once the first view has drawn (5 s at most); friendly messages instead of a blank page if WebGL is off, the data fails to load or the GL context is lost.
- [x] Performance: pixel ratio capped at 2 (3x phones drew 2.25x the pixels); 3D terrain only while tilted (already). `prefers-reduced-motion`: no fly-overs (jumps instead), no loader/pin animations.
- [x] Keyboard: ←/→ and j/k between days (already); visible focus rings. Contrast: small orange text uses a deeper `--accent-ink` (#b8411f, 5:1 on paper; the route keeps #d24e2a); muted text is 4.5:1.
- [x] Attribution: compact ⓘ bottom-right (already), lists OpenFreeMap/OSM, imagery, Mapterhorn/terrain tiles.
- [x] Favicon (route squiggle), apple-touch-icon, meta description, theme colour, Open Graph/Twitter card with `og.jpg` (route on satellite with the title). **Phase 8:** `og:image` must become an absolute URL once the Pages address is known.

### Phase 8: Deploy (prepared locally; **the owner pushes manually**, see CLAUDE.md)
- [x] `.github/workflows/pages.yml`: on push to main (or by hand), `npm ci && npm run build` in `web/`, then deploys `web/dist` with the official Pages actions. Generated data and photos are committed, so CI needs no Python or raw data.
- [x] Base path and site URL worked out in CI from the repo name (`/<repo>/`, `https://<owner>.github.io/<repo>/`; a `<owner>.github.io` repo is served at `/`). `vite.config.ts` fills `%SITE_URL%` in index.html for the absolute `og:url`/`og:image`.
- [x] Checked locally: a `/swcp/` build served by `vite preview` loads data, photos, worker and pins on desktop and phone. Repo is ~99 MB, largest file 1 MB.
- [ ] Hand over: the owner creates the repo, pushes and sets Settings → Pages → Source to "GitHub Actions". **Agents never push.**
- [ ] Check: the live site works on desktop and phone, and a shared link shows the preview card.

### After launch: review (performance, cleanup, security)
- [x] Route layer: rebuilding geometry after a height update took ~45 ms (per-vertex array allocations); now precomputed mercator positions and in-place writes, ~4 ms. Height re-sampling after each move runs in ~4 ms slices across frames instead of a 10–50 ms block (twice per gesture). This was the hitch at the end of every drag/rotate.
- [x] Story panel: no `backdrop-filter` blur (re-blurring the moving map every frame); 96% opaque paper instead.
- [x] Satellite mode hides the hillshade (it was drawn, and its DEM tiles loaded, under the opaque imagery). 3D terrain source capped at z14 (hillshade keeps z16).
- [x] Route hover: screen positions cached per camera position instead of re-projected on every mouse move.
- [x] Clicking the route selects the day in the story but keeps the camera; only the story panel moves the camera.
- [x] Phone sheet: drag from the handle or the top bar, follows the finger via transform (no relayout per move), flick to the next size; map controls hidden at full height.
- [x] Phone sheet jumps fixed: no height animation after the slide (it sprang to full height and back); a cancelled gesture (sideways swipe on the day strip) or a tap on the bar no longer resizes it (only a tap on the handle cycles); sizes in px from the tallest viewport so the address bar can't resize it; the day strip scrolls itself, not the page; the page can't scroll or bounce; the camera only re-frames on real resizes.
- [x] Phone sheet is free-positioned: it stays wherever it's let go (between a minimum that keeps the bar visible and 90% of the screen), no snapping or flick; tapping the handle tucks it down and back.
- [x] Security: picker server checks Host (DNS rebinding), Origin + JSON content type for writes (CSRF), rejects unknown groups. Workflow checkout without persisted credentials. No secrets in the repo; published WebP photos carry no EXIF/GPS; Strava text is escaped before insertion.

---

## Open items / to decide later
- Site title and any intro text I want to write.
- Include the 23 album videos (MP4s, timestamped so they can be placed)? Probably skip for v1; maybe add a few as short clips later.
- Is the album split across more zips (`…-1-002.zip`)? The first is exactly ~2.0 GB, which is Google's split size.
- Should the "official" SWCP route (OSM relation) show faintly underneath for context?
