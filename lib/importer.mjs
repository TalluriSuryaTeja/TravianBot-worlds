// Days TravianBot kept in its own database before this archive began (README.md,
// "Imported days"), merged into a world's history and state. Pure: the tests check it.
//
// An import file (import/<host>.json.gz):
//   { version, source, host,
//     pop: [{ day, pop: { <uid>: pop } }], events: [{ day, events: [event] }],
//     villages: { day, data: { <vid>: tuple } } | null,      // TravianBot's last snapshot
//     players: { day, players: { <uid>: track } } | null }   // its no-growth summary on that day

import {
  NATARS_ID, alliancePopulation, applySnapshot, dayNum, dayTotals, diffSnapshots, numDay, pushRecent, recentDay,
} from "./history.mjs";

/** A snapshot's villages as map rows (what the totals functions take). */
const rowsOf = (snap) => Object.values(snap).map((s) => ({ playerId: s[2], population: s[5], alliance: s[6] }));

/** A day known only by its population: the players and their population, nothing about villages or alliances. */
export function popTotals(day, pop) {
  let players = 0;
  let total = 0;
  for (const id in pop) {
    if (Number(id) === NATARS_ID) continue;
    players++;
    total += pop[id];
  }
  return { day, players, pop: total };
}

/**
 * The history days an import adds: every day before `before` (the archive's first
 * day; null when the world was never archived), oldest first. A day with the
 * snapshot has full totals and alliances; the others only players and population.
 */
export function importedEntries(imp, before) {
  const days = new Map();
  for (const d of imp.pop || []) days.set(d.day, { day: d.day, imported: true, pop: d.pop });
  const snap = imp.villages;
  if (snap && !days.has(snap.day)) {
    const pop = {};
    for (const s of Object.values(snap.data)) if (s[2]) pop[s[2]] = (pop[s[2]] || 0) + s[5];
    days.set(snap.day, { day: snap.day, imported: true, pop });
  }
  const events = new Map((imp.events || []).map((d) => [d.day, d.events]));
  const out = [];
  for (const e of [...days.values()].sort((a, b) => a.day.localeCompare(b.day))) {
    if (before && e.day >= before) continue;
    if (snap && snap.day === e.day) {
      const rows = rowsOf(snap.data);
      e.totals = { day: e.day, ...dayTotals(rows) };
      e.apop = alliancePopulation(rows);
    } else e.totals = popTotals(e.day, e.pop);
    e.events = events.get(e.day) || [];
    out.push({ day: e.day, imported: true, totals: e.totals, pop: e.pop, ...(e.apop ? { apop: e.apop } : {}), events: e.events });
  }
  return out;
}

/** One month's history with imported days added: the archive's own days win; `fill` gives a day without events its events. */
export function mergeHistory(hist, entries, fill = null) {
  const byDay = new Map((hist || []).map((d) => [d.day, d]));
  for (const e of entries) if (!byDay.has(e.day)) byDay.set(e.day, e);
  const f = fill && byDay.get(fill.day);
  if (f && !f.events.length) f.events = fill.events;
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * A world's state with the imported days added (`state` null: a live world not
 * archived yet, made from the import alone). The no-growth summary
 * starts from TravianBot's and replays the kept days after it, so a player's
 * "tracked since" goes back as far as TravianBot's did.
 * Returns null when the import adds nothing.
 */
export function importWorld({ state, before, imp, keepDays }) {
  const entries = importedEntries(imp, before);
  // The archive's first day had no day before it to compare with: TravianBot's events for it fill the gap.
  // TravianBot's events for that day if it has them, else its last snapshot (the day before) against the archive's first map.
  const firstEvents = state && before ? (imp.events || []).find((d) => d.day === before) : null;
  let fill = firstEvents && firstEvents.events.length ? { day: before, events: firstEvents.events } : null;
  const snap = imp.villages;
  if (!fill && state && state.day === before && snap && snap.day === numDay(dayNum(before) - 1)) {
    const events = diffSnapshots(snap.data, state.villages, before);
    if (events.length) fill = { day: before, events };
  }
  if (!entries.length && !fill) return null;
  const last = entries[entries.length - 1];
  const base = state
    ? { ...state }
    : {
        version: 1,
        host: imp.host,
        day: last.day,
        villages: imp.villages && imp.villages.day === last.day ? imp.villages.data : {},
        players: {},
        totals: [],
        recent: null,
        apop: [],
        events: [],
      };
  const byDay = (a, b) => a.day.localeCompare(b.day);
  const missing = (list) => {
    const have = new Set((list || []).map((d) => d.day));
    return (d) => !have.has(d.day);
  };
  base.totals = [...(base.totals || []), ...entries.map((e) => e.totals).filter(missing(base.totals))].sort(byDay);

  let recent = base.recent;
  for (const e of entries) if (!recent || !recent.days.includes(e.day)) recent = pushRecent(recent, e.day, e.pop, keepDays);
  base.recent = recent;

  const keepSince = numDay(dayNum(base.day) - keepDays);
  const kept = (d) => d.day > keepSince;
  const apop = entries.filter((e) => e.apop).map((e) => ({ day: e.day, pop: e.apop }));
  base.apop = [...(base.apop || []), ...apop.filter(missing(base.apop))].filter(kept).sort(byDay);
  const events = entries.filter((e) => e.events.length).map((e) => ({ day: e.day, events: e.events }));
  if (fill) events.push(fill);
  base.events = [...(base.events || []), ...events.filter(missing(base.events))].filter(kept).sort(byDay);

  // The summary: TravianBot's (or none), then every kept day after it, up to the state's day.
  let track = imp.players ? { day: imp.players.day, players: imp.players.players } : null;
  for (const day of recent.days) {
    if (day > base.day) break;
    if (!track || day > track.day) track = applySnapshot(track, day, recentDay(recent, day));
  }
  if (track && track.day === base.day) base.players = track.players;

  return { state: base, entries, fill };
}
