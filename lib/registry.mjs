// The list of every world we know (state/worlds.json): what Travian's lists say,
// each world's own info, and where its archive stands. Pure: the tests check it.

import { dayNum } from "./history.mjs";
import { hostMeta } from "./sources.mjs";

/** Days off Travian's status list, or of failed maps, before a world counts as ended. */
export const END_AFTER_DAYS = 3;

export function emptyRegistry() {
  return { version: 1, worlds: {} };
}

function entryFor(reg, host, today) {
  let w = reg.worlds[host];
  if (!w) {
    const meta = hostMeta(host);
    w = reg.worlds[host] = { host, name: host, region: meta.region, speed: meta.speed, type: "normal", status: "live", firstSeen: today };
  }
  return w;
}

/**
 * Today's lists onto the registry. `status` / `calendar` are null when that
 * source didn't answer: then nothing counts as missing from it.
 */
export function mergeDiscovery(reg, status, calendar, today, nowSec) {
  const listed = new Set();
  for (const s of status || []) {
    const w = entryFor(reg, s.host, today);
    listed.add(s.host);
    w.listedDay = today;
    if (!w.calendarName && s.name && w.name === w.host) w.name = s.name;
  }
  const inCalendar = new Set();
  for (const c of calendar || []) {
    const w = entryFor(reg, c.host, today);
    inCalendar.add(c.host);
    w.calendarDay = today;
    w.name = c.name;
    w.calendarName = true;
    if (c.region) w.region = c.region;
    if (c.type) w.type = c.type;
    if (c.speed) w.speed = c.speed;
    if (c.start) {
      w.start = c.start;
      w.startExact = true;
    }
    if (c.end) w.end = c.end;
    // The world's own info is newer and wins; the calendar fills in before it answers.
    if (!w.infoDay) {
      if (c.artefactsDate) w.artefactsDate = c.artefactsDate;
      if (c.constructionPlansDate) w.constructionPlansDate = c.constructionPlansDate;
      if (c.tribes && c.tribes.length) w.tribes = c.tribes;
    }
  }
  for (const w of Object.values(reg.worlds)) {
    if (w.status === "upcoming" && w.start && w.start <= nowSec) w.status = "live";
    if (w.status !== "ended" && w.start && w.start > nowSec) w.status = "upcoming";
    if (status && w.status === "live") {
      if (listed.has(w.host) || inCalendar.has(w.host)) w.missingDays = 0;
      else if (w.lastMissingDay !== today) {
        w.missingDays = (w.missingDays || 0) + 1;
        w.lastMissingDay = today;
      }
      if ((w.missingDays || 0) >= END_AFTER_DAYS) endWorld(w, today, "gone from Travian's server list");
    }
  }
  return reg;
}

export function endWorld(w, today, reason) {
  if (w.status === "ended") return;
  w.status = "ended";
  w.endedDay = today;
  w.endedReason = reason;
}

/** A failed map download. 404/410, or failing while off Travian's list, ends the world after END_AFTER_DAYS days. */
export function recordFailure(w, today, message, { notFound = false } = {}) {
  w.lastError = message;
  if (w.lastFailDay !== today) {
    w.failDays = (w.failDays || 0) + 1;
    w.lastFailDay = today;
  }
  const unlisted = w.listedDay !== today && w.calendarDay !== today;
  if (w.failDays >= END_AFTER_DAYS && (notFound || unlisted)) endWorld(w, today, notFound ? "map.sql not found" : "map.sql failing and off Travian's list");
}

/** A day archived: failures and "ended" are over. */
export function recordSuccess(w, today, { hash, size, totals }) {
  w.hash = hash;
  w.size = size;
  w.lastDay = today;
  if (!w.firstDay) w.firstDay = today;
  w.days = (w.days || 0) + 1;
  w.totals = totals;
  w.failDays = 0;
  delete w.lastError;
  if (w.status === "ended") {
    w.status = "live";
    delete w.endedDay;
    delete w.endedReason;
  }
}

/** The world's own /api/v1/info. Without an exact start (not in the calendar), the age gives the day. */
export function applyInfo(w, info, today) {
  w.infoDay = today;
  for (const k of ["playersCount", "ageInDays", "speed", "mapWidth", "artefactsDate", "constructionPlansDate", "wwLevel", "tribes", "features", "allianceUnionMax"]) {
    if (info[k] !== undefined) w[k] = info[k];
  }
  if (!w.startExact && info.ageInDays !== undefined) w.start = (dayNum(today) - info.ageInDays) * 86_400;
}

/** The public part of an entry (site/worlds.json). */
export function publicEntry(w) {
  const keep = [
    "host", "name", "region", "type", "speed", "status", "start", "startExact", "end", "artefactsDate",
    "constructionPlansDate", "wwLevel", "playersCount", "ageInDays", "mapWidth", "tribes", "features",
    "allianceUnionMax", "firstDay", "lastDay", "days", "importedDays", "totals", "endedDay", "endedReason",
  ];
  const out = {};
  for (const k of keep) if (w[k] !== undefined) out[k] = w[k];
  return out;
}
