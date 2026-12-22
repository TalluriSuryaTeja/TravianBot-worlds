// The GitHub Pages files, rebuilt each run from the registry and the world states
// (README.md, "Pages files"). Pure apart from writing the files.

import path from "node:path";
import { writeJson } from "./files.mjs";
import { publicEntry } from "./registry.mjs";
import { NATARS_ID, dayNum, movers, numDay, playersOf, recentDay, topLists } from "./history.mjs";

export const FORMAT_VERSION = 1;
export const SUMMARY_EVENT_DAYS = 14;
export const SUMMARY_EVENT_CAP = 400;
export const MOVER_DAYS = 7;

const ORDER = { live: 0, upcoming: 1, ended: 2 };

/** Live worlds by players, then upcoming by start, then ended by end day. */
export function sortWorlds(list) {
  return list.slice().sort((a, b) => {
    if (a.status !== b.status) return (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3);
    if (a.status === "upcoming") return (a.start || 0) - (b.start || 0);
    if (a.status === "ended") return String(b.endedDay || "").localeCompare(String(a.endedDay || ""));
    return (b.playersCount || b.totals?.players || 0) - (a.playersCount || a.totals?.players || 0);
  });
}

/** The day `days` before the state's day, if it's still in the recent window (else the oldest kept). */
function compareDay(state, days) {
  const want = numDay(dayNum(state.day) - days);
  const kept = state.recent?.days || [];
  if (kept.includes(want)) return want;
  return kept.length > 1 ? kept[0] : null;
}

/** site/w/<host>.json: what the world page shows. */
export function worldSummary(w, state) {
  const base = { version: FORMAT_VERSION, host: w.host, world: publicEntry(w) };
  if (!state) return { ...base, day: null };
  const people = playersOf(state.villages);
  const named = (list) =>
    list.filter((m) => Number(m.id) !== NATARS_ID).map((m) => {
      const p = people.get(Number(m.id));
      return { ...m, id: Number(m.id), name: p ? p.name : "", alliance: p ? p.alliance : "" };
    });
  const thenDay = compareDay(state, MOVER_DAYS);
  const playerMoves = movers(recentDay(state.recent, state.day) || {}, thenDay ? recentDay(state.recent, thenDay) : null);
  const apopNow = state.apop?.find((d) => d.day === state.day)?.pop || {};
  const apopThen = thenDay ? state.apop?.find((d) => d.day === thenDay)?.pop || null : null;
  const allianceMoves = movers(apopNow, apopThen);
  const since = numDay(dayNum(state.day) - SUMMARY_EVENT_DAYS);
  const events = (state.events || [])
    .filter((d) => d.day > since)
    .flatMap((d) => d.events)
    .sort((a, b) => b.day.localeCompare(a.day))
    .slice(0, SUMMARY_EVENT_CAP);
  const eventCounts = (state.events || []).map((d) => {
    const c = { day: d.day, new: 0, conquered: 0, destroyed: 0, renamed: 0, alliance: 0 };
    for (const e of d.events) c[e.type] = (c[e.type] || 0) + 1;
    return c;
  });
  return {
    ...base,
    day: state.day,
    totals: state.totals || [],
    top: topLists(state.villages),
    movers: {
      since: thenDay,
      players: { up: named(playerMoves.up), down: named(playerMoves.down) },
      alliances: allianceMoves,
    },
    events,
    eventCounts,
  };
}

/** site/w/<host>.recent.json: what the portal's server reads (inactives, movers, area news). */
export function worldRecent(w, state) {
  if (!state) return { version: FORMAT_VERSION, host: w.host, day: null };
  return {
    version: FORMAT_VERSION,
    host: w.host,
    day: state.day,
    summary: { day: state.day, players: state.players },
    recent: state.recent,
    events: state.events || [],
  };
}

/** Writes the whole site into `dir`. `states(host)` gives a world's state (or null). */
export function buildSite(dir, reg, states, generatedAt) {
  const worlds = sortWorlds(Object.values(reg.worlds));
  writeJson(path.join(dir, "worlds.json"), { version: FORMAT_VERSION, generatedAt, worlds: worlds.map(publicEntry) });
  let bytes = 0;
  for (const w of worlds) {
    const state = states(w.host);
    bytes += writeJson(path.join(dir, "w", `${w.host}.json`), worldSummary(w, state));
    if (state) bytes += writeJson(path.join(dir, "w", `${w.host}.recent.json`), worldRecent(w, state));
  }
  return { worlds: worlds.length, bytes };
}
