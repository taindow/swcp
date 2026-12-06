"""`swcp pick`: a local page for choosing one photo from each group of similar shots.

Runs a tiny server on 127.0.0.1 only and opens it in your browser. Choices are saved to
content/photos.yaml as you go (`hide` for the photos you didn't keep, `reviewed` for the
groups you've been through). Run `uv run swcp photos` afterwards to publish the result.
"""

from __future__ import annotations

import json
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import photos as ph

PORT = 8765

PAGE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Pick photos</title><link rel="icon" href="data:,">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --ink:#2f2b25; --muted:#776f62; --paper:#f8f4ec; --line:#e2d9c8; --accent:#d24e2a; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.4 Inter, system-ui, sans-serif; color:var(--ink); background:#f1ece1; }
  header { position:sticky; top:0; display:flex; flex-wrap:wrap; gap:10px 18px; align-items:center;
    padding:14px 22px; background:var(--paper); border-bottom:1px solid var(--line); z-index:2; }
  h1 { margin:0; font:500 1.25rem Georgia, serif; }
  .meta { color:var(--muted); }
  .bar { flex:1; min-width:120px; height:6px; background:var(--line); border-radius:3px; overflow:hidden; }
  .bar span { display:block; height:100%; background:var(--accent); }
  button { font:inherit; padding:7px 13px; border:1px solid var(--line); border-radius:8px; background:#fff; cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  button:disabled { opacity:.4; cursor:default; }
  main { padding:22px; }
  .grid { display:flex; flex-wrap:wrap; gap:14px; }
  figure { position:relative; margin:0; cursor:pointer; border-radius:10px; overflow:hidden;
    outline:3px solid transparent; transition:outline-color .12s, opacity .12s, transform .12s; background:#ddd; }
  figure:hover { transform:translateY(-2px); }
  figure img { display:block; height:min(42vh, 360px); width:auto; }
  figure .n { position:absolute; top:8px; left:8px; width:26px; height:26px; display:grid; place-items:center;
    border-radius:50%; background:rgb(0 0 0 / .55); color:#fff; font-weight:600; font-size:.85rem; }
  figure .t { position:absolute; bottom:6px; right:8px; color:#fff; font-size:.75rem; text-shadow:0 1px 3px #000; }
  figure.sel { outline-color:var(--accent); }
  figure.kept { outline-color:#3a8a4f; }
  figure.hidden { opacity:.35; }
  .help { margin-top:18px; color:var(--muted); font-size:.85rem; }
  kbd { padding:1px 6px; border:1px solid var(--line); border-bottom-width:2px; border-radius:5px; background:#fff; font-size:.8rem; }
  .done { max-width:560px; margin:12vh auto; text-align:center; }
  .done code { background:#fff; padding:3px 8px; border-radius:6px; }
</style></head>
<body>
<header>
  <h1>Pick photos</h1>
  <span class="meta" id="where"></span>
  <div class="bar"><span id="progress"></span></div>
  <button id="prev" title="Previous group (←)">←</button>
  <button id="next" title="Next group (→)">→</button>
  <button id="none" title="Hide every photo in this group (N or 0)">Keep none</button>
  <button id="all" title="Keep every photo in this group (A)">Keep all</button>
  <button id="several" class="primary" title="Keep the selected photos (Enter)" disabled>Keep selected</button>
</header>
<main id="main"></main>
<script>
let groups = [], i = 0, sel = new Set();
const $ = (s) => document.querySelector(s);

async function load() {
  groups = await (await fetch("/api/groups")).json();
  i = groups.findIndex((g) => !g.reviewed);
  if (i < 0) i = groups.length; // all done
  render();
}

function render() {
  sel.clear();
  const reviewed = groups.filter((g) => g.reviewed).length;
  $("#progress").style.width = (100 * reviewed / groups.length) + "%";
  $("#prev").disabled = i <= 0;
  $("#next").disabled = i >= groups.length;
  $("#several").disabled = true;
  if (i >= groups.length) {
    $("#where").textContent = `${reviewed} of ${groups.length} groups reviewed`;
    $("#all").disabled = true;
    $("#none").disabled = true;
    $("#main").innerHTML = `<div class="done"><h2>All done 🎉</h2>
      <p>Your choices are saved in <code>content/photos.yaml</code>. You can close this tab and stop the server (Ctrl+C),
      then run <code>uv run swcp photos</code> to publish them.</p>
      <p>Use ← to go back and change any group.</p></div>`;
    return;
  }
  $("#all").disabled = false;
  $("#none").disabled = false;
  const g = groups[i];
  $("#where").textContent = `${g.round === 2 ? "Round 2 · " : ""}Group ${i + 1} of ${groups.length} · Day ${g.day} · ${g.when} · ${g.photos.length} photos${g.reviewed ? " · reviewed" : ""}`;
  $("#main").innerHTML = `<div class="grid">${g.photos.map((p, k) => `
      <figure data-id="${p.id}" class="${g.reviewed ? (p.hidden ? "hidden" : "kept") : ""}">
        <img src="/thumb/${p.id}.webp" alt="">
        <span class="n">${k + 1}</span><span class="t">${p.time}</span>
      </figure>`).join("")}</div>
    <p class="help">Click the photo to keep (or press its number). Hold <kbd>⌘</kbd>/<kbd>Ctrl</kbd>/<kbd>Shift</kbd> and click
    to keep several, then <kbd>Enter</kbd>. <kbd>A</kbd> keeps all, <kbd>N</kbd> or <kbd>0</kbd> keeps none. <kbd>←</kbd> <kbd>→</kbd> move between groups.</p>`;
}

async function choose(keep) {
  const g = groups[i];
  await fetch("/api/choose", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ group: g.id, keep }) });
  g.reviewed = true;
  for (const p of g.photos) p.hidden = !keep.includes(p.id);
  i++;
  render();
}

$("#main").addEventListener("click", (e) => {
  const f = e.target.closest("figure");
  if (!f) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey) {
    sel.has(f.dataset.id) ? sel.delete(f.dataset.id) : sel.add(f.dataset.id);
    f.classList.toggle("sel");
    $("#several").disabled = sel.size === 0;
  } else choose([f.dataset.id]);
});
$("#all").onclick = () => choose(groups[i].photos.map((p) => p.id));
$("#none").onclick = () => choose([]);
$("#several").onclick = () => sel.size && choose([...sel]);
$("#prev").onclick = () => { if (i > 0) { i--; render(); } };
$("#next").onclick = () => { if (i < groups.length) { i++; render(); } };
addEventListener("keydown", (e) => {
  if (i < groups.length) {
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= groups[i].photos.length) return choose([groups[i].photos[n - 1].id]);
    if (e.key === "a" || e.key === "A") return $("#all").click();
    if (e.key === "n" || e.key === "N" || e.key === "0") return $("#none").click();
    if (e.key === "Enter") return $("#several").click();
  }
  if (e.key === "ArrowLeft") $("#prev").click();
  if (e.key === "ArrowRight") $("#next").click();
});
load();
</script></body></html>
"""


def _groups() -> list[dict]:
    choices = ph.load_choices()
    hidden, reviewed = set(choices["hide"]), set(choices["reviewed"])
    photos = {p.id: p for p in ph.load_meta()}
    out = []
    for gid, ids in ph.all_groups(list(photos.values()), choices).items():
        ps = [photos[i] for i in ids if i in photos]
        if len(ps) < 2:
            continue
        out.append(
            {
                "id": gid,
                "round": 2 if gid.startswith("r2-") else 1,
                "day": ps[0].day,
                "when": ps[0].local[5:16].replace("T", " "),
                "reviewed": gid in reviewed,
                "photos": [{"id": p.id, "time": p.local[11:19], "hidden": p.id in hidden} for p in ps],
            }
        )
    return sorted(out, key=lambda g: (g["round"], g["id"].removeprefix("r2-")))


ALLOWED_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # quiet
        pass

    def _trusted(self, write: bool = False) -> bool:
        """Only this page may use the server: the Host check blocks DNS-rebinding, and for
        writes the Origin + JSON content type stop other websites posting to it (CSRF)."""
        if self.headers.get("Host") not in ALLOWED_HOSTS:
            return False
        if write:
            origin = self.headers.get("Origin")
            if origin is not None and origin.removeprefix("http://") not in ALLOWED_HOSTS:
                return False
            if not (self.headers.get("Content-Type") or "").startswith("application/json"):
                return False
        return True

    def _send(self, body: bytes, ctype: str, status: int = 200):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self._trusted():
            return self._send(b"forbidden", "text/plain", 403)
        if self.path == "/":
            return self._send(PAGE.encode(), "text/html; charset=utf-8")
        if self.path == "/api/groups":
            return self._send(json.dumps(_groups()).encode(), "application/json")
        if self.path.startswith("/thumb/"):
            name = self.path.removeprefix("/thumb/")
            f = ph.CACHE / "thumb" / name
            if "/" in name or ".." in name or not f.is_file():
                return self._send(b"not found", "text/plain", 404)
            return self._send(f.read_bytes(), "image/webp")
        self._send(b"not found", "text/plain", 404)

    def do_POST(self):
        if not self._trusted(write=True):
            return self._send(b"forbidden", "text/plain", 403)
        if self.path != "/api/choose":
            return self._send(b"not found", "text/plain", 404)
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        c = ph.load_choices()
        members = set(ph.all_groups(ph.load_meta(), c).get(data["group"], []))
        if not members:
            return self._send(b"unknown group", "text/plain", 404)
        keep = set(data["keep"]) & members
        c["hide"] = sorted((set(c["hide"]) - members) | (members - keep))
        c["reviewed"] = sorted(set(c["reviewed"]) | {data["group"]})
        ph.save_choices(c)
        self._send(b"{}", "application/json")


def serve() -> None:
    if not ph.META.exists():
        print("Scanning photos first …")
        ph.report(ph.scan())
    c = ph.load_choices()
    round1 = {p.group for p in ph.load_meta() if p.group}
    if not c["groups2"] and round1 <= set(c["reviewed"]):
        # Round 1 done: work out the looser round-2 groups once and keep them.
        c["groups2"] = ph.round2_groups(ph.load_meta(), set(c["hide"]))
        ph.save_choices(c)
        print(f"Round 2: {len(c['groups2'])} groups of photos taken close together")
    url = f"http://127.0.0.1:{PORT}/"
    server = ThreadingHTTPServer(("127.0.0.1", PORT), _Handler)
    print(f"Pick photos at {url}  (Ctrl+C to stop; choices save as you go)")
    threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped. Run `uv run swcp photos` to publish your choices.")
