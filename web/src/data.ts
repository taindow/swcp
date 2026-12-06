// Types and loaders for the files written by `uv run swcp tracks`.

import type { FeatureCollection, LineString } from "geojson";

export type SegmentKind = "walk" | "ferry" | "bus" | "gap";

export interface RouteProps {
  day: number;
  kind: SegmentKind;
  seq: number;
  label?: string;
}

export type Route = FeatureCollection<LineString, RouteProps>;

export interface DayRecord {
  day: number;
  date: string;
  title: string;
  parts: number;
  strava_ids: string[];
  description: string;
  start_time: string;
  end_time: string;
  strava: { distance_km: number; ascent_m: number; moving_s: number; elapsed_s: number };
  walked_km: number;
  ferry_km: number;
  ascent_m: number;
  descent_m: number;
  max_ele_m: number;
  max_ele_at: [number, number];
  km_start: number;
  km_end: number;
  start: [number, number];
  end: [number, number];
  bearing: number;
  bbox: [number, number, number, number];
  /** From content/days.yaml. */
  start_name?: string | null;
  end_name?: string | null;
  headline?: string;
}

export interface Profile {
  step_m: number;
  ele: number[];
  lon: number[];
  lat: number[];
  days: { day: number; km_start: number; km_end: number }[];
}

export interface PhotoRecord {
  id: string;
  day: number;
  time: string; // ISO, local
  w: number;
  h: number;
  lon?: number;
  lat?: number;
  caption?: string;
}

export interface Stats {
  start_date: string;
  end_date: string;
  walking_days: number;
  calendar_days: number;
  rest_days: string[];
  strava_distance_km: number;
  strava_ascent_m: number;
  strava_moving_s: number;
  walked_km: number;
  ferry_km: number;
  ascent_m: number;
  highest: { ele_m: number; at: [number, number]; day: number };
  longest_day: { day: number; km: number };
  hilliest_day: { day: number; ascent_m: number };
}

const url = (name: string) => `${import.meta.env.BASE_URL}data/${name}`;

async function getJSON<T>(name: string): Promise<T> {
  const res = await fetch(url(name));
  if (!res.ok) throw new Error(`Failed to load ${name}: ${res.status}`);
  return res.json() as Promise<T>;
}

export const loadRoute = () => getJSON<Route>("route.geojson");
export const loadDays = () => getJSON<DayRecord[]>("days.json");
export const loadProfile = () => getJSON<Profile>("profile.json");
export const loadStats = () => getJSON<Stats>("stats.json");
/** Empty until `uv run swcp photos` has been run. */
export const loadPhotos = () => getJSON<PhotoRecord[]>("photos.json").catch(() => [] as PhotoRecord[]);
