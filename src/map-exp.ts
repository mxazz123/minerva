import { invoke } from "@tauri-apps/api/core";
import { byId } from "./dom";
import { whole } from "./figures";

export type MapContext = {
  shown: boolean;
  mapName: string | null;
  job: string | null;
  level: number | null;
  party: boolean;
};

type Rate = { map: string; exp_hr: number; players: number };
type Entry = { expires: number; rates?: Rate[] | null };
const cache = new Map<string, Entry>();
const row = byId("map-median");
const rate = byId("median-rate");
const best = byId("best-maps");
let current: MapContext | undefined;
let refresh: number | undefined;
let refreshAt = 0;

best.addEventListener("click", () => {
  if (!current) return;
  const { job, level, party } = current;
  void invoke("open_best_maps", { job, level, party });
});

const mapKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

function show(value: string, title: string) {
  if (rate.textContent !== value) rate.textContent = value;
  if (row.title !== title) row.title = title;
}

// One request covers every map in this group. Rerender against the latest
// view on completion so an old reply cannot replace another map's figure.
async function load(entry: Entry, job: string, level: number, party: boolean) {
  try {
    entry.rates = await invoke<Rate[]>("community_rates", { job, level, party });
  } catch {
    entry.rates = null;
  }
  entry.expires = Date.now() + (entry.rates ? 15 : 5) * 60_000;
  if (current) renderMedian(current);
}

export function renderMedian(view: MapContext) {
  current = view;
  if (!view.shown) {
    window.clearTimeout(refresh);
    refreshAt = 0;
    return;
  }
  const { mapName, job, level, party } = view;
  best.title = "Find other maps on mcwo.app" + (job && level ? " · Lv " + level + " " + job : "");
  if (!mapName || !job || !level) return show("–", "Waiting for the map, class and level");
  const key = JSON.stringify([job, level, party]);
  let entry = cache.get(key);
  if (!entry || entry.expires <= Date.now()) {
    entry = { expires: Infinity };
    cache.set(key, entry);
    void load(entry, job, level, party);
  }
  if (entry.rates === undefined) return show("…", "Checking mcwo.app");
  if (entry.expires !== refreshAt) {
    window.clearTimeout(refresh);
    refreshAt = entry.expires;
    refresh = window.setTimeout(() => current && renderMedian(current), Math.max(1, refreshAt - Date.now()));
  }
  if (entry.rates === null) return show("Offline", "Could not reach mcwo.app. Retrying in 5 minutes.");
  const group = [mapName, "Lv " + level, job + " path", party ? "Party" : "Solo"].join(" · ");
  const match = entry.rates.find(r => mapKey(r.map) === mapKey(mapName));
  if (!match) return show("No data", group + " · No exact level data on mcwo.app");
  show(whole(match.exp_hr) + " EXP/h", group + " · " + match.players +
    (match.players === 1 ? " player" : " players") + " · Median from mcwo.app");
}
