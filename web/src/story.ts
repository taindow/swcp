// Story mode: a scrolling panel (left on desktop, a draggable bottom sheet on phones) with an
// intro, one section per day (rest days in between) and a finale. Whichever section crosses
// a line near the top of the panel is "active": the camera flies to it, the route draws in up to that
// day, and the day is highlighted.

import type { LngLatBoundsLike, Map, PaddingOptions } from "maplibre-gl";

import type { DayRecord, PhotoRecord, Stats } from "./data";
import { thumbUrl } from "./photos";
import { feet, kmToMiles, miles, mToFeet, UNIT } from "./units";

export interface StoryRoute {
  setStory(reveal: number, active: number): void;
}

type Section =
  | { kind: "intro"; id: string; el: HTMLElement }
  | { kind: "day"; id: string; el: HTMLElement; day: DayRecord }
  | { kind: "rest"; id: string; el: HTMLElement; after: DayRecord; date: string }
  | { kind: "finale"; id: string; el: HTMLElement };

const MOBILE = window.matchMedia("(max-width: 720px)");
const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");
const ACTIVE_LINE = 0.3; // fraction of the panel height
const FLY_MS = 2600;
const DRAW_MS = 3200;
const PLAY_DAY_MS = 5000;
const PLAY_REST_MS = 2400;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const longDate = (iso: string, weekday = true) =>
  new Date(iso + "T12:00:00").toLocaleDateString("en-GB", {
    weekday: weekday ? "long" : undefined,
    day: "numeric",
    month: "long",
  });

function duration(s: number) {
  const total = Math.round(s / 60); // round once, so 3h 59m 40s reads "4h 00m", not "3h 60m"
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/**
 * Camera bearing that looks in from the sea. The walk went anti-clockwise, so the sea was
 * always on the left: facing 90° right of the walking direction puts the sea behind the
 * camera and the cliffs in front of it.
 */
const inlandBearing = (d: DayRecord) => (d.bearing + 90) % 360;

const dayTitle = (d: DayRecord) =>
  d.headline ?? (d.start_name && d.end_name ? `${d.start_name} to ${d.end_name}` : d.title);

function paragraphs(text: string) {
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export class Story {
  private sections: Section[] = [];
  private active?: Section;
  private reveal = Infinity;
  private drawAnim = 0;
  private playTimer = 0;
  private playing = false;
  private observer?: IntersectionObserver;
  private root: HTMLElement;
  private scroller: HTMLElement;
  private timeline: HTMLElement;
  private playBtn: HTMLButtonElement;
  private suppressCamera: boolean;
  private photos: PhotoRecord[];
  private openPhoto?: (index: number) => void;
  private programmatic = false;
  private programmaticTimer = 0;

  constructor(
    private map: Map,
    private route: StoryRoute[],
    private days: DayRecord[],
    private stats: Stats,
    private overview: LngLatBoundsLike,
    private onActiveDay: (day: number) => void,
    opts: { keepCamera?: boolean; photos?: PhotoRecord[]; openPhoto?: (index: number) => void } = {},
  ) {
    this.root = document.getElementById("story")!;
    this.scroller = this.root.querySelector(".story-scroll")!;
    this.timeline = this.root.querySelector(".timeline")!;
    this.playBtn = this.root.querySelector(".play")!;
    this.suppressCamera = !!opts.keepCamera;
    this.photos = opts.photos ?? [];
    this.openPhoto = opts.openPhoto;
    this.build();
    this.buildTimeline();
    this.setupSheet();
    this.setupCollapse();
    this.playBtn.addEventListener("click", () => (this.playing ? this.stop() : this.play()));
    for (const ev of ["wheel", "touchstart", "keydown"]) {
      this.scroller.addEventListener(ev, () => this.stop(), { passive: true });
    }
    this.map.getCanvas().addEventListener("pointerdown", () => this.stop());
    window.addEventListener("hashchange", () => this.jumpToHash(true));
    // Re-frame on real resizes; a phone's address bar showing/hiding only nudges the height.
    let lastW = window.innerWidth;
    let lastH = window.innerHeight;
    window.addEventListener("resize", () => {
      const big = window.innerWidth !== lastW || Math.abs(window.innerHeight - lastH) > 150;
      lastW = window.innerWidth;
      lastH = window.innerHeight;
      if (big && this.active) this.frame(this.active, false);
    });
    this.root.hidden = false;

    this.setupClicks();
    this.jumpToHash(false);
    this.observe();
  }

  // ------------------------------------------------------------------ content

  private build() {
    const s = this.stats;
    const rest = new Set(s.rest_days);
    const intro = document.createElement("section");
    intro.className = "chapter intro";
    intro.id = "start";
    intro.innerHTML = `
      <p class="eyebrow">Poole to Minehead</p>
      <h1>South West Coast Path</h1>
      <p class="dates">${longDate(s.start_date, false)} – ${longDate(s.end_date, false)} 2026 · ${s.calendar_days} days</p>
      <dl class="stats">
        <div><dt>${UNIT.distanceLong}</dt><dd>${miles(s.strava_distance_km)}</dd></div>
        <div><dt>${UNIT.elevation} climbed</dt><dd>${feet(s.strava_ascent_m)}</dd></div>
        <div><dt>days walking</dt><dd>${s.walking_days}</dd></div>
      </dl>
      <p class="hint">Scroll to walk it day by day, or <button type="button" class="link play-inline">play the journey</button>.</p>`;
    intro.querySelector(".play-inline")!.addEventListener("click", () => this.play());
    this.add({ kind: "intro", id: "start", el: intro });

    for (let i = 0; i < this.days.length; i++) {
      const d = this.days[i];
      this.add({ kind: "day", id: `day-${d.day}`, el: this.dayEl(d), day: d });
      // Rest days between this walk and the next.
      const next = this.days[i + 1];
      if (!next) continue;
      // UTC noon, so stepping by 24 h and reading the date back works in any viewer time zone.
      for (let t = new Date(d.date + "T12:00:00Z"); ; ) {
        t = new Date(t.getTime() + 86_400_000);
        const iso = t.toISOString().slice(0, 10);
        if (iso >= next.date) break;
        if (!rest.has(iso)) continue;
        const el = document.createElement("section");
        el.className = "chapter rest";
        el.id = `rest-${iso}`;
        el.innerHTML = `<p><span class="rest-mark" aria-hidden="true"></span>Rest day${d.end_name ? ` in ${esc(d.end_name)}` : ""} · ${longDate(iso)}</p>`;
        this.add({ kind: "rest", id: el.id, el, after: d, date: iso });
      }
    }

    const finale = document.createElement("section");
    finale.className = "chapter finale";
    finale.id = "finish";
    finale.innerHTML = `
      <p class="eyebrow">${longDate(s.end_date)}</p>
      <h2>Minehead. I made it!!</h2>
      <p>${miles(s.strava_distance_km)} ${UNIT.distanceLong} and ${feet(s.strava_ascent_m)} ${UNIT.elevationLong} of climbing
      over ${s.walking_days} walking days, from South Haven Point to the sculpture on Minehead seafront.</p>
      <h3>By the numbers</h3>
      <dl class="facts">
        <div><dt>Everest</dt><dd>${(s.strava_ascent_m / 8849).toFixed(1)}×</dd><p>its height, climbed</p></div>
        <div><dt>On the move</dt><dd>${Math.round(s.strava_moving_s / 3600)} h</dd><p>${duration(s.strava_moving_s / s.walking_days)} a day</p></div>
        <div><dt>Average day</dt><dd>${miles(s.strava_distance_km / s.walking_days)} ${UNIT.distance}</dd><p>${feet(s.strava_ascent_m / s.walking_days)} ${UNIT.elevation} up</p></div>
        <div><dt>Longest day</dt><dd>${miles(s.longest_day.km)} ${UNIT.distance}</dd><p>Day ${s.longest_day.day}</p></div>
        <div><dt>Hilliest day</dt><dd>${feet(s.hilliest_day.ascent_m)} ${UNIT.elevation}</dd><p>Day ${s.hilliest_day.day}</p></div>
        <div><dt>Highest point</dt><dd>${feet(s.highest.ele_m)} ${UNIT.elevation}</dd><p>Day ${s.highest.day}</p></div>
      </dl>
      ${this.dayBars("Miles each day", (d) => kmToMiles(d.strava.distance_km), (v) => `${v.toFixed(1)} ${UNIT.distance}`)}
      ${this.dayBars("Feet climbed each day", (d) => mToFeet(d.strava.ascent_m), (v) => `${Math.round(v).toLocaleString("en-GB")} ${UNIT.elevation}`)}
      <button type="button" class="link restart">Back to the start ↑</button>`;
    finale.querySelector(".restart")!.addEventListener("click", () => this.goTo("start", true));
    finale.addEventListener("click", (e) => {
      const bar = (e.target as Element).closest<SVGElement>("[data-day]");
      if (bar) this.goTo(`day-${bar.dataset.day}`, true);
    });
    this.add({ kind: "finale", id: "finish", el: finale });

    const spacer = document.createElement("div");
    spacer.className = "story-end-spacer";
    this.scroller.append(spacer);
  }

  /** Small multiple: one bar per walking day; click a bar to go to that day. */
  private dayBars(label: string, value: (d: DayRecord) => number, fmt: (v: number) => string) {
    const vals = this.days.map(value);
    const max = Math.max(...vals);
    const n = this.days.length;
    const W = 100 / n;
    const bars = this.days
      .map((d, i) => {
        const h = (vals[i] / max) * 100;
        return `<rect data-day="${d.day}" x="${(i * W + W * 0.12).toFixed(3)}" y="${(100 - h).toFixed(2)}" width="${(W * 0.76).toFixed(3)}" height="${h.toFixed(2)}"><title>Day ${d.day}: ${fmt(vals[i])}</title></rect>`;
      })
      .join("");
    const peak = vals.indexOf(max);
    return `<figure class="bars">
      <figcaption><span>${label}</span><span>max ${fmt(max)} (Day ${this.days[peak].day})</span></figcaption>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="${label}">${bars}</svg>
      <div class="bars-axis"><span>Day 1</span><span>Day ${this.days[n - 1].day}</span></div>
    </figure>`;
  }

  /** A row of the day's photos; tap one to fly to where it was taken. */
  private photoStrip(day: number) {
    const items = this.photos.map((p, i) => [p, i] as const).filter(([p]) => p.day === day);
    if (!items.length) return "";
    return `<div class="strip" role="list" aria-label="Photos from this day">${items
      .map(
        ([p, i]) =>
          `<button type="button" role="listitem" data-photo="${i}" aria-label="Photo ${new Date(p.time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" })}, show on the map" style="aspect-ratio:${p.w}/${p.h}"><img src="${thumbUrl(p)}" alt="" loading="lazy"></button>`,
      )
      .join("")}</div>`;
  }

  private dayEl(d: DayRecord) {
    const el = document.createElement("section");
    el.className = "chapter day";
    el.id = `day-${d.day}`;
    const strava = d.strava_ids
      .map((id, i) => `<a href="https://www.strava.com/activities/${id}" target="_blank" rel="noopener">Strava${d.strava_ids.length > 1 ? ` (part ${i + 1})` : ""} ↗</a>`)
      .join(" ");
    el.innerHTML = `
      <p class="eyebrow">Day ${d.day} · ${longDate(d.date)}</p>
      <h2>${esc(dayTitle(d))}</h2>
      <dl class="stats small">
        <div><dt>${UNIT.distanceLong}</dt><dd>${miles(d.strava.distance_km)}</dd></div>
        <div><dt>${UNIT.elevation} climbed</dt><dd>${feet(d.strava.ascent_m)}</dd></div>
        <div><dt>moving</dt><dd>${duration(d.strava.moving_s)}</dd></div>
        <div><dt>set off</dt><dd>${d.start_time}</dd></div>
      </dl>
      ${d.description ? `<div class="caption">${paragraphs(d.description)}</div>` : ""}
      ${this.photoStrip(d.day)}
      <p class="links">${strava}</p>`;
    el.querySelector(".strip")?.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("[data-photo]");
      if (b) this.openPhoto?.(Number(b.dataset.photo));
    });
    return el;
  }

  private add(s: Section) {
    s.el.dataset.section = s.id;
    this.sections.push(s);
    this.scroller.insertBefore(s.el, this.scroller.querySelector(".story-end-spacer"));
  }

  private buildTimeline() {
    const maxUp = Math.max(...this.days.map((d) => d.strava.ascent_m));
    for (const s of this.sections) {
      if (s.kind !== "day" && s.kind !== "rest") continue;
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.target = s.id;
      if (s.kind === "day") {
        b.className = "tick";
        b.title = `Day ${s.day.day}: ${dayTitle(s.day)}`;
        b.style.setProperty("--h", String(0.3 + (0.7 * s.day.strava.ascent_m) / maxUp));
      } else {
        b.className = "tick rest";
        b.title = `Rest day, ${longDate(s.date)}`;
      }
      b.setAttribute("aria-label", b.title);
      b.addEventListener("click", () => {
        this.stop();
        this.goTo(s.id, true);
      });
      this.timeline.append(b);
    }
  }

  // ------------------------------------------------------------------ scrolling

  private observe() {
    // Active = the section crossing a line 30% down the scroll area.
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          if (this.programmatic) continue; // goTo() already chose the section
          const s = this.sections.find((x) => x.el === e.target);
          if (s && s !== this.active) this.activate(s);
        }
      },
      { root: this.scroller, rootMargin: `-${ACTIVE_LINE * 100}% 0px -${(1 - ACTIVE_LINE) * 100}% 0px`, threshold: 0 },
    );
    for (const s of this.sections) this.observer.observe(s.el);
  }

  /** Go to a day from outside the panel (e.g. clicking the route on the map, which keeps the camera). */
  selectDay(day: number, moveCamera = true) {
    this.stop();
    this.goTo(`day-${day}`, true, moveCamera);
  }

  /**
   * Select a section directly (Play, the day strip, clicks), then scroll the panel to it.
   * Selecting doesn't depend on the scroll, so it works with the panel folded away, and the
   * sections scrolled past on the way don't each fly the camera.
   */
  private goTo(id: string, smooth: boolean, moveCamera = true) {
    const s = this.sections.find((x) => x.id === id);
    if (!s) return;
    if (s !== this.active) this.activate(s, !smooth, moveCamera);
    this.programmatic = true;
    clearTimeout(this.programmaticTimer);
    const done = () => {
      this.programmatic = false;
      clearTimeout(this.programmaticTimer);
      this.scroller.removeEventListener("scrollend", done);
    };
    this.scroller.addEventListener("scrollend", done);
    this.programmaticTimer = window.setTimeout(done, smooth ? 1500 : 150); // no scrollend if hidden / not moved
    // offsetTop is measured from the panel, so take off where the scroll area starts.
    const top = s.el.offsetTop - this.scroller.offsetTop - this.scroller.clientHeight * ACTIVE_LINE + Math.min(s.el.offsetHeight / 2, 24);
    this.scroller.scrollTo({ top: Math.max(0, top), behavior: smooth && !REDUCED_MOTION.matches ? "smooth" : "auto" });
  }

  /** Click a section to go to it; ↑/↓ (or j/k) step through the days. */
  private setupClicks() {
    this.scroller.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("a, button")) return; // links and buttons inside a section keep working
      const el = target.closest<HTMLElement>(".chapter");
      if (!el || el.classList.contains("is-active") || getSelection()?.toString()) return;
      this.stop();
      this.goTo(el.dataset.section!, true);
    });
    window.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea")) return;
      if (document.querySelector(".pswp")) return; // the photo viewer has its own keys
      const step = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      this.stop();
      this.step(step);
    });
  }

  /** Move to the next (+1) or previous (-1) section. */
  step(dir: number) {
    const i = this.active ? this.sections.indexOf(this.active) : 0;
    const next = this.sections[Math.min(this.sections.length - 1, Math.max(0, i + dir))];
    this.goTo(next.id, true);
  }

  private jumpToHash(smooth: boolean) {
    const id = location.hash.slice(1);
    const s = this.sections.find((x) => x.id === id);
    if (!s) return;
    if (!smooth) this.activate(s, true);
    this.goTo(id, smooth);
    // Web fonts arriving later reflow the panel; land on the section again once they have.
    if (!smooth) document.fonts?.ready.then(() => this.active === s && this.goTo(id, false));
  }

  // ------------------------------------------------------------------ state

  private activate(s: Section, instant = false, moveCamera = true) {
    this.active = s;
    for (const x of this.sections) x.el.classList.toggle("is-active", x === s);
    for (const b of this.timeline.querySelectorAll<HTMLElement>(".tick")) {
      b.classList.toggle("is-active", b.dataset.target === s.id);
      const t = this.sections.find((x) => x.id === b.dataset.target);
      b.classList.toggle("is-done", !!t && this.sections.indexOf(t) < this.sections.indexOf(s));
    }
    // Centre the active tick by scrolling the timeline only (scrollIntoView can also scroll the
    // page and the panel, which on phones jolts the sheet and the address bar).
    const tick = this.timeline.querySelector<HTMLElement>(".is-active");
    if (tick) {
      const left = tick.offsetLeft - this.timeline.offsetLeft - (this.timeline.clientWidth - tick.offsetWidth) / 2;
      this.timeline.scrollTo({ left, behavior: REDUCED_MOTION.matches ? "auto" : "smooth" });
    }

    if (!this.suppressCamera) {
      const hash = s.kind === "intro" ? " " : `#${s.id}`;
      history.replaceState(null, "", hash === " " ? location.pathname + location.search : hash);
    }

    // Route: drawn up to the end of this day (animated when stepping forward one day).
    cancelAnimationFrame(this.drawAnim);
    if (s.kind === "day") {
      const d = s.day.day;
      // Stepping forward from the previous day (or a rest day after it): walk the day in.
      const stepping = !instant && Math.abs(this.reveal - d) < 0.01;
      if (stepping && !REDUCED_MOTION.matches) this.animateReveal(d, d + 1, d);
      else this.setRoute(d + 1, d);
      this.onActiveDay(d);
    } else if (s.kind === "rest") {
      this.setRoute(s.after.day + 1, 0);
      this.onActiveDay(0);
    } else {
      this.setRoute(Infinity, 0);
      this.onActiveDay(0);
    }

    if (this.suppressCamera) {
      this.suppressCamera = false; // dev links (#map=…) keep their camera until the first scroll
      return;
    }
    if (moveCamera) this.frame(s, !instant);
  }

  private setRoute(reveal: number, active: number) {
    this.reveal = reveal;
    for (const r of this.route) r.setStory(reveal, active);
  }

  private animateReveal(from: number, to: number, active: number) {
    const t0 = performance.now() + FLY_MS * 0.35; // let the camera get going first
    this.setRoute(from, active);
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - t0) / DRAW_MS));
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      this.setRoute(from + (to - from) * e, active);
      if (t < 1) this.drawAnim = requestAnimationFrame(tick);
    };
    this.drawAnim = requestAnimationFrame(tick);
  }

  // ------------------------------------------------------------------ camera

  private padding(): PaddingOptions {
    if (MOBILE.matches) {
      // Keep at least ~120 px of map to frame the day in (padding taller than the map makes
      // MapLibre give up on the fit).
      const top = 70;
      const bottom = Math.min(this.root.getBoundingClientRect().height + 20, window.innerHeight - top - 120);
      return { top, right: 50, left: 30, bottom: Math.max(0, bottom) };
    }
    return { top: 60, right: 70, bottom: 50, left: this.root.getBoundingClientRect().right + 40 };
  }

  /** Desktop: fold the panel down to a small rail (and back), reframing the map either way. */
  private setupCollapse() {
    const btn = this.root.querySelector<HTMLButtonElement>(".collapse")!;
    btn.addEventListener("click", () => {
      const collapsed = this.root.classList.toggle("is-collapsed");
      btn.title = collapsed ? "Show the story" : "Hide the story";
      btn.setAttribute("aria-label", btn.title);
      btn.setAttribute("aria-expanded", String(!collapsed));
      // Reframe once the panel has finished resizing.
      window.setTimeout(() => this.active && this.frame(this.active, true), 280);
    });
  }

  private frame(s: Section, animate: boolean) {
    // Phone sheet pulled nearly to the top: too little map left to frame anything in. Lowering
    // the sheet re-frames.
    if (MOBILE.matches && this.root.getBoundingClientRect().top < 220) return;
    const padding = this.padding();
    let target: Parameters<Map["jumpTo"]>[0];
    if (s.kind === "day") {
      const bearing = inlandBearing(s.day);
      const pitch = 62;
      const cam = this.map.cameraForBounds(s.day.bbox, { padding, bearing, pitch, absolutePadding: true, maxZoom: 14.2 });
      target = { ...cam, bearing, pitch, padding };
    } else if (s.kind === "rest") {
      target = { center: s.after.end, zoom: 12.6, bearing: inlandBearing(s.after), pitch: 60, padding };
    } else {
      const pitch = s.kind === "finale" ? 40 : 0;
      const cam = this.map.cameraForBounds(this.overview, { padding, bearing: 0, pitch, absolutePadding: true });
      target = { ...cam, bearing: 0, pitch, padding };
    }
    if (!animate || REDUCED_MOTION.matches) this.map.jumpTo(target);
    else this.map.flyTo({ ...target, duration: FLY_MS, curve: 1.3, essential: false });
  }

  // ------------------------------------------------------------------ play

  play() {
    if (this.playing) return;
    this.playing = true;
    this.playBtn.classList.add("is-playing");
    this.playBtn.setAttribute("aria-label", "Pause journey");
    this.playBtn.title = "Pause journey";
    const step = () => {
      if (!this.playing) return;
      const i = this.active ? this.sections.indexOf(this.active) : 0;
      const next = this.sections[i + 1];
      if (!next || this.active?.kind === "finale") return this.stop();
      this.goTo(next.id, true);
      this.playTimer = window.setTimeout(step, next.kind === "rest" ? PLAY_REST_MS : PLAY_DAY_MS);
    };
    // From the intro or the finale, start at Day 1.
    if (!this.active || this.active.kind === "intro" || this.active.kind === "finale") {
      this.goTo("day-1", true);
      this.playTimer = window.setTimeout(step, PLAY_DAY_MS);
    } else step();
  }

  stop() {
    if (!this.playing) return;
    this.playing = false;
    clearTimeout(this.playTimer);
    this.playBtn.classList.remove("is-playing");
    this.playBtn.setAttribute("aria-label", "Play journey");
    this.playBtn.title = "Play journey";
  }

  // ------------------------------------------------------------------ mobile sheet

  /**
   * Phone bottom sheet: drag the handle or the top bar (not its buttons) and it stays where
   * you leave it, between a minimum (the bar stays visible) and ~90% of the screen. Tapping
   * the handle tucks it down to the minimum and back. While dragging it slides with
   * transform only (no relayout of the story per finger move); the height is committed on release.
   */
  private setupSheet() {
    const root = this.root;
    const handle = root.querySelector<HTMLElement>(".sheet-handle")!;
    const bar = root.querySelector<HTMLElement>(".story-bar")!;
    // Heights in px from the *largest* viewport height seen, so the address bar showing or
    // hiding doesn't resize the sheet.
    let vh = window.innerHeight;
    const minH = () => Math.max(110, Math.round(0.16 * vh));
    const maxH = () => Math.round(0.9 * vh);
    const clamp = (h: number) => Math.min(maxH(), Math.max(minH(), h));
    let frac = 0.48; // sheet height as a fraction of the viewport
    let restoreFrac = frac; // where a tap on the handle brings it back to
    const height = () => clamp(frac * vh);
    const apply = () => {
      // On the root so the map controls can sit above the sheet too.
      document.documentElement.style.setProperty("--sheet-h", `${height()}px`);
      // Near full height there's no room left for the map controls.
      document.documentElement.classList.toggle("sheet-tall", height() > 0.62 * vh);
    };
    apply();
    window.addEventListener("resize", () => {
      // Grow with the viewport; only shrink for a real resize (rotation, window size).
      if (window.innerHeight > vh || window.innerHeight < vh - 150) {
        vh = window.innerHeight;
        apply();
      }
    });

    const settle = (from: number, to: number, hi: number) => {
      const commit = () => {
        root.classList.remove("is-settling");
        root.style.height = "";
        root.style.transform = "";
        apply();
        if (Math.abs(to - from) > 40 && this.active) this.frame(this.active, true);
      };
      if (REDUCED_MOTION.matches || Math.abs(to - from) < 1) return commit();
      root.classList.add("is-settling");
      requestAnimationFrame(() => {
        root.style.transform = `translateY(${hi - to}px)`;
        let done = false;
        const once = () => {
          if (done) return;
          done = true;
          commit();
        };
        root.addEventListener("transitionend", once, { once: true });
        setTimeout(once, 400); // in case transitionend never fires
      });
    };

    let drag: { id: number; el: HTMLElement; y0: number; h0: number; hi: number; h: number; moved: boolean } | null = null;

    const onDown = (e: PointerEvent) => {
      if (!MOBILE.matches || drag || (e.target as HTMLElement).closest("button, a")) return;
      const el = e.currentTarget as HTMLElement;
      const h0 = height();
      const hi = maxH();
      drag = { id: e.pointerId, el, y0: e.clientY, h0, hi, h: h0, moved: false };
      el.setPointerCapture(e.pointerId);
      root.classList.remove("is-settling");
      root.classList.add("is-dragging");
      // Full height once, then slide it down so its top edge stays under the finger.
      root.style.height = `${hi}px`;
      root.style.transform = `translateY(${hi - h0}px)`;
    };
    const onMove = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag.h = clamp(drag.h0 + drag.y0 - e.clientY);
      drag.moved ||= Math.abs(e.clientY - drag.y0) > 8;
      if (drag.moved) root.style.transform = `translateY(${drag.hi - drag.h}px)`;
    };
    const onEnd = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      root.classList.remove("is-dragging");
      let to = d.h0;
      if (e.type === "pointercancel") {
        // The browser took the gesture (e.g. a sideways swipe on the day strip): stay put.
        to = d.h0;
      } else if (d.moved) {
        to = d.h; // stays exactly where it was let go
        if (to > minH() + 20) restoreFrac = to / vh;
      } else if (d.el === handle) {
        // Tap on the handle: tuck down to the minimum, or back up to where it was.
        to = d.h0 > minH() + 20 ? minH() : clamp(restoreFrac * vh);
        if (d.h0 > minH() + 20) restoreFrac = d.h0 / vh;
      }
      frac = to / vh;
      settle(d.moved ? d.h : d.h0, to, d.hi);
    };
    for (const el of [handle, bar]) {
      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onEnd);
      el.addEventListener("pointercancel", onEnd);
    }
  }



}
