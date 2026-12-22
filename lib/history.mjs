// What one day's map adds to a world's history. Pure functions: the tests check them.
//
// snapshotOf / diffSnapshots copy TravianBot's server/worldEvents.ts, and
// worldPopulation / applySnapshot copy server/statsStore.ts, so the events and the
// no-growth summary mean exactly what the portal already shows. Keep them in step.

const DAY_MS = 86_400_000;
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
export const dayNum = (day) => Math.round(Date.parse(day + "T00:00:00Z") / DAY_MS);
export const numDay = (n) => utcDay(n * DAY_MS);

/** Village id -> [x, y, player id, player, village, population, alliance]. */
export function snapshotOf(rows) {
  const out = {};
  for (const r of rows) {
    const id = String(r.villageId ?? r.fieldId ?? `${r.x}|${r.y}`);
    out[id] = [r.x, r.y, r.playerId || 0, r.playerName || "", r.villageName || "", r.population || 0, r.alliance || ""];
  }
  return out;
}

/** New, destroyed, conquered and renamed villages, and players who changed alliance. */
export function diffSnapshots(before, after, day) {
  const events = [];
  const ev = (type, s, extra = {}) => ({
    type, day, x: s[0], y: s[1], village: s[4], player: s[3], alliance: s[6] || undefined, population: s[5], ...extra,
  });
  for (const [id, s] of Object.entries(after)) {
    const p = before[id];
    if (!p) events.push(ev("new", s));
    else if (p[2] !== s[2]) events.push(ev("conquered", s, { from: p[3], fromAlliance: p[6] || "" }));
    else if (p[4] !== s[4]) events.push(ev("renamed", s, { from: p[4] }));
  }
  for (const [id, p] of Object.entries(before)) if (!after[id]) events.push(ev("destroyed", p));
  // Players who changed alliance: once per player, at their biggest village.
  const allianceOf = (snap) => {
    const m = new Map();
    for (const s of Object.values(snap)) {
      if (!s[2]) continue;
      const cur = m.get(s[2]);
      if (!cur || s[5] > cur.s[5]) m.set(s[2], { alliance: s[6], s });
    }
    return m;
  };
  const was = allianceOf(before);
  for (const [pid, now] of allianceOf(after)) {
    const prev = was.get(pid);
    if (prev && prev.alliance !== now.alliance) events.push(ev("alliance", now.s, { from: prev.alliance, to: now.alliance }));
  }
  return events;
}

/** Player id -> total population. */
export function worldPopulation(rows) {
  const pop = {};
  for (const r of rows) {
    if (!r.playerId) continue;
    pop[r.playerId] = (pop[r.playerId] || 0) + (r.population || 0);
  }
  return pop;
}

/**
 * The no-growth summary, per player: [streak start, tracked since (days since
 * 1970), population then, latest population]. A rise starts the streak again; a
 * player missing the day before starts fresh; gone players drop out.
 */
export function applySnapshot(state, day, pop) {
  if (state && state.day >= day) return state;
  const d = dayNum(day);
  const players = {};
  for (const id in pop) {
    const p = pop[id];
    const was = state && state.players[id];
    if (!was) players[id] = [d, d, p, p];
    else players[id] = [p > was[3] ? d : was[0], was[1], was[2], p];
  }
  return { day, players };
}

/** Natars, the game's own player: always id 1. Left out of totals and top lists (worldPopulation keeps them, as the server does). */
export const NATARS_ID = 1;
const isPlayer = (id) => !!id && id !== NATARS_ID;

/** Alliance tag -> total population ("" = no alliance is left out). Tags stay exactly as written. */
export function alliancePopulation(rows) {
  const out = {};
  for (const r of rows) if (isPlayer(r.playerId) && r.alliance) out[r.alliance] = (out[r.alliance] || 0) + (r.population || 0);
  return out;
}

/** The day's world totals (players' villages only: no Natars). */
export function dayTotals(rows) {
  const players = new Set();
  const alliances = new Set();
  let villages = 0;
  let pop = 0;
  for (const r of rows) {
    if (!isPlayer(r.playerId)) continue;
    villages++;
    pop += r.population || 0;
    players.add(r.playerId);
    if (r.alliance) alliances.add(r.alliance);
  }
  return { players: players.size, villages, pop, alliances: alliances.size };
}

/** Each player's name, alliance, villages and population today (from a snapshot). */
export function playersOf(snap) {
  const out = new Map();
  for (const s of Object.values(snap)) {
    if (!isPlayer(s[2])) continue;
    const p = out.get(s[2]) || { id: s[2], name: s[3], alliance: "", villages: 0, pop: 0, biggest: -1 };
    p.villages++;
    p.pop += s[5];
    if (s[5] > p.biggest) {
      p.biggest = s[5];
      p.alliance = s[6];
    }
    out.set(s[2], p);
  }
  return out;
}

/** Top `n` players and alliances by population. */
export function topLists(snap, n = 10) {
  const players = [...playersOf(snap).values()];
  const byAlliance = new Map();
  for (const p of players) {
    if (!p.alliance) continue;
    const a = byAlliance.get(p.alliance) || { tag: p.alliance, players: 0, villages: 0, pop: 0 };
    a.players++;
    a.villages += p.villages;
    a.pop += p.pop;
    byAlliance.set(p.alliance, a);
  }
  const top = (list) => list.sort((a, b) => b.pop - a.pop).slice(0, n);
  return {
    players: top(players).map(({ id, name, alliance, villages, pop }) => ({ id, name, alliance, villages, pop })),
    alliances: top([...byAlliance.values()]),
  };
}

/**
 * Who grew and shrank most between two days' populations (`then` may be null:
 * nothing to compare). Players new since `then` aren't movers.
 */
export function movers(now, then, n = 10) {
  if (!then) return { up: [], down: [] };
  const deltas = [];
  for (const id in now) if (then[id] !== undefined) deltas.push({ id, from: then[id], to: now[id], change: now[id] - then[id] });
  const up = deltas.filter((d) => d.change > 0).sort((a, b) => b.change - a.change).slice(0, n);
  const down = deltas.filter((d) => d.change < 0).sort((a, b) => a.change - b.change).slice(0, n);
  return { up, down };
}

/**
 * The last `keep` days of every player's population, stored by column: one id
 * list, and per day the populations in the same order (null = not on the map).
 * Ten thousand players over 30 days stays about a megabyte.
 */
export function pushRecent(recent, day, pop, keep) {
  const days = recent ? recent.days.slice() : [];
  const ids = recent ? recent.ids.slice() : [];
  const old = recent ? recent.pops : [];
  const index = new Map(ids.map((id, i) => [id, i]));
  for (const id in pop) if (!index.has(id)) index.set(id, ids.push(id) - 1);
  const pops = old.map((col) => ids.map((_, i) => (i < col.length ? col[i] : null)));
  const today = ids.map((id) => (pop[id] === undefined ? null : pop[id]));
  const at = days.indexOf(day);
  if (at >= 0) pops[at] = today;
  else {
    days.push(day);
    pops.push(today);
  }
  // Oldest first; keep the newest `keep` days, then drop ids no day still has.
  const order = days.map((d, i) => [d, i]).sort((a, b) => a[0].localeCompare(b[0])).slice(-keep);
  const keptDays = order.map(([d]) => d);
  const keptPops = order.map(([, i]) => pops[i]);
  const live = ids.map((_, i) => keptPops.some((col) => col[i] !== null));
  return {
    days: keptDays,
    ids: ids.filter((_, i) => live[i]),
    pops: keptPops.map((col) => col.filter((_, i) => live[i])),
  };
}

/** One day's populations back out of the column store (null if the day isn't kept). */
export function recentDay(recent, day) {
  const at = recent ? recent.days.indexOf(day) : -1;
  if (at < 0) return null;
  const pop = {};
  recent.ids.forEach((id, i) => {
    const v = recent.pops[at][i];
    if (v !== null) pop[id] = v;
  });
  return pop;
}
