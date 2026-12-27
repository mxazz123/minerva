import { invoke } from "@tauri-apps/api/core";
import { byId } from "./dom";
import { rate, whole } from "./figures";
import type { Character } from "./exp-tracking";

type Row = {
  id: string;
  map: string;
  job: string | null;
  level: number | null;
  party: boolean;
  day: number;
  blocks: number;
  exp: number;
  runs: number;
};

export type MapExp = {
  map: string | null;
  party: boolean;
  seconds: number;
  exp: number;
  perHour: number | null;
  revision: number;
  rows: Row[];
};

const clock = (s: number) => Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s";
const panel = byId("map-exp");
const history = byId("map-log");
const best = byId("best-maps");
let revision = -1;

function entry(row: Row) {
  const line = document.createElement("li");
  const name = document.createElement("strong");
  const pace = document.createElement("b");
  const detail = document.createElement("small");
  name.textContent = row.map;
  name.title = row.map;
  pace.textContent = rate(row.exp * 12 / row.blocks) + "/h";
  const date = new Date(row.day * 86_400_000).toISOString().slice(5, 10);
  detail.textContent = [date, row.level && "Lv " + row.level, row.job, row.party ? "Party" : "Solo", row.blocks * 5 + "m"]
    .filter(Boolean).join(" · ");
  detail.title = whole(row.exp) + " EXP · " + row.runs + " complete 15 min runs · UTC date";
  line.append(name, pace, detail);
  return line;
}

export function renderMapExp(data: MapExp | undefined, character: Character | null) {
  panel.hidden = !data;
  if (!data) return;
  byId("map-pace").textContent = data.perHour === null ? "–" : rate(data.perHour) + " EXP/h";
  byId("map-name").textContent = data.map ?? "Waiting for a confirmed map";
  byId("map-run").textContent = !data.map ? "Keep the minimap title visible."
    : [data.party ? "Party" : "Solo", clock(data.seconds), whole(data.exp) + " EXP"].join(" · ");
  byId("map-progress").textContent = data.seconds
    ? "Next log in " + clock(300 - data.seconds % 300) + " · " + Math.floor(data.seconds / 900) + " × 15m"
    : "A 15s break restarts the timer.";
  if (revision !== data.revision) {
    history.replaceChildren(...data.rows.map(entry));
    byId("map-empty").hidden = data.rows.length > 0;
    revision = data.revision;
  }
  best.onclick = () => invoke("open_best_maps", {
    job: character?.job ?? null, level: character?.level ?? null, solo: !data.party,
  });
}
