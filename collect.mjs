#!/usr/bin/env node
// Archives every Travian world's public map once a day (README.md explains the files).
//
//   node collect.mjs [--work work] [--repo owner/name] [--only host,host] [--now ISO]
//                    [--no-discover] [--map-dir dir] [--offline]
//
// --repo: the public repo whose releases hold the kept files. Files missing from
//   --work are downloaded from its releases as they're needed; without it the run
//   is purely local (tests, trying it out).
// --offline: no network at all (the tests): no lists, no world info, no releases,
//   maps only from --map-dir.
// --restart host,host: start these worlds' state over (their kept history stays).
//   Only for a world stuck on "state file missing".
// --import dir: days TravianBot kept before this archive began, one <host>.json.gz
//   per world (README.md, "Imported days"). Each world is imported once.
// Writes work/changed.txt: one line per file the workflow must upload.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { parseMapSql } from "./lib/mapsql.mjs";
import { fetchCalendar, fetchInfo, fetchStatus, politeFetch } from "./lib/sources.mjs";
import { applyInfo, emptyRegistry, mergeDiscovery, recordFailure, recordSuccess } from "./lib/registry.mjs";
import { importWorld, mergeHistory } from "./lib/importer.mjs";
import {
  alliancePopulation, applySnapshot, dayNum, dayTotals, diffSnapshots, numDay, pushRecent, snapshotOf, utcDay,
  worldPopulation,
} from "./lib/history.mjs";
import { readJson, readJsonGz, writeJson, writeJsonGz } from "./lib/files.mjs";
import { buildSite } from "./lib/site.mjs";

export const RECENT_DAYS = 30;
const CONCURRENCY = 3;
const PAUSE_MS = 1_000;

const { values: opt } = parseArgs({
  options: {
    work: { type: "string", default: "work" },
    repo: { type: "string", default: process.env.GITHUB_REPOSITORY || "" },
    only: { type: "string" },
    now: { type: "string" },
    "no-discover": { type: "boolean", default: false },
    "map-dir": { type: "string" },
    offline: { type: "boolean", default: false },
    restart: { type: "string", default: "" },
    import: { type: "string" },
  },
});
if (opt.offline) {
  opt["no-discover"] = true;
  opt.repo = "";
}

const work = path.resolve(opt.work);
const nowMs = opt.now ? Date.parse(opt.now) : Date.now();
const today = utcDay(nowMs);
const nowSec = Math.floor(nowMs / 1000);
const month = today.slice(0, 7);
const hostList = (s) => new Set(s.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean));
const only = opt.only ? hostList(opt.only) : null;
const restart = hostList(opt.restart);
const STATE_TAG = "state";
const historyTag = (m) => `history-${m}`;

const statePath = (host) => path.join(work, "state", `${host}.state.json.gz`);
const historyPath = (m, host) => path.join(work, "history", m, `${host}.json.gz`);
const registryPath = path.join(work, "state", "worlds.json");
const changed = new Set();
/** One line of changed.txt: "<release tag> <path under work, with />". */
const markChanged = (tag, file) => changed.add(`${tag} ${path.relative(work, file).split(path.sep).join("/")}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A kept file: here already, else from the repo's release (none yet = false).
 * "<name>.new" is the upload save-releases.sh hadn't renamed yet when a run stopped.
 */
async function ensureFile(file, tag) {
  if (fs.existsSync(file)) return true;
  if (!opt.repo) return false;
  for (const name of [path.basename(file), `${path.basename(file)}.new`]) {
    const res = await politeFetch(`https://github.com/${opt.repo}/releases/download/${tag}/${name}`);
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`release ${tag}/${name}: HTTP ${res.status}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    return true;
  }
  return false;
}

async function pool(items, n, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        await fn(items[next++]);
        await sleep(PAUSE_MS);
      }
    })
  );
}

/** Today's map into the world's state and this month's history. */
async function archive(w, rows, hash, size) {
  // A world archived before must still have its files: starting it over would lose its history.
  // Both are checked before anything is written, so a failure leaves the world as it was.
  const known = w.lastDay && !restart.has(w.host);
  if (!(await ensureFile(statePath(w.host), STATE_TAG)) && known) {
    throw new Error(`state file missing (last archived ${w.lastDay}); --restart ${w.host} starts it over`);
  }
  const histFile = historyPath(month, w.host);
  if (!(await ensureFile(histFile, historyTag(month))) && known && w.lastDay.startsWith(month)) {
    throw new Error(`${month} history file missing (last archived ${w.lastDay})`);
  }
  const prev = readJsonGz(statePath(w.host));
  const snap = snapshotOf(rows);
  // An imported state may have no villages (TravianBot kept only populations that day): nothing to compare.
  const events = prev && prev.day < today && Object.keys(prev.villages).length ? diffSnapshots(prev.villages, snap, today) : [];
  const pop = worldPopulation(rows);
  const apop = alliancePopulation(rows);
  const totals = { day: today, ...dayTotals(rows) };
  const keepSince = numDay(dayNum(today) - RECENT_DAYS);
  const recentOf = (list) => (list || []).filter((d) => d.day > keepSince && d.day !== today);
  const state = {
    version: 1,
    host: w.host,
    day: today,
    villages: snap,
    players: applySnapshot(prev ? { day: prev.day, players: prev.players } : null, today, pop).players,
    totals: [...(prev?.totals || []).filter((t) => t.day !== today), totals],
    recent: pushRecent(prev?.recent, today, pop, RECENT_DAYS),
    apop: [...recentOf(prev?.apop), { day: today, pop: apop }],
    events: [...recentOf(prev?.events), ...(events.length ? [{ day: today, events }] : [])],
  };
  const stateBytes = writeJsonGz(statePath(w.host), state);
  markChanged(STATE_TAG, statePath(w.host));

  const hist = (readJsonGz(histFile) || []).filter((d) => d.day !== today);
  hist.push({ day: today, totals, pop, apop, events });
  const histBytes = writeJsonGz(histFile, hist);
  markChanged(historyTag(month), histFile);

  const { day: _d, ...counts } = totals;
  recordSuccess(w, today, { hash, size, totals: counts });
  return `${rows.length} villages, ${events.length} events, state ${kb(stateBytes)}, ${month} ${kb(histBytes)}`;
}

/**
 * The days TravianBot kept before this archive began, into the history and the
 * state. Live worlds only, once each: `importedDays` in the registry marks it
 * done, so a run with the same files again changes nothing. Returns log lines.
 */
async function importDays(reg, dir) {
  const lines = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json.gz")).sort()) {
    const imp = readJsonGz(path.join(dir, file));
    const host = String(imp.host || "").toLowerCase();
    const w = reg.worlds[host];
    if (!host || (w && w.importedDays !== undefined)) continue;
    // Only worlds still running: an ended (or unknown) world's old days aren't wanted.
    if (!w || w.status === "ended") {
      lines.push(`  ${host}: import skipped, not a live world`);
      continue;
    }
    if (w.lastDay && !(await ensureFile(statePath(host), STATE_TAG))) {
      lines.push(`  ${host}: import skipped, state file missing`);
      continue;
    }
    const state = w.lastDay ? readJsonGz(statePath(host)) : null;
    // An archived world takes the days before its first; one not archived yet, the days before today (today is its map's).
    const r = importWorld({ state, before: state ? w.firstDay : today, imp, keepDays: RECENT_DAYS });
    w.importedDays = r ? r.entries.length : 0;
    if (!r) {
      lines.push(`  ${host}: nothing to import`);
      continue;
    }
    const months = new Map();
    for (const e of r.entries) months.set(e.day.slice(0, 7), [...(months.get(e.day.slice(0, 7)) || []), e]);
    if (r.fill && !months.has(r.fill.day.slice(0, 7))) months.set(r.fill.day.slice(0, 7), []);
    for (const [m, entries] of months) {
      const file = historyPath(m, host);
      await ensureFile(file, historyTag(m));
      writeJsonGz(file, mergeHistory(readJsonGz(file), entries, r.fill));
      markChanged(historyTag(m), file);
    }
    writeJsonGz(statePath(host), r.state);
    markChanged(STATE_TAG, statePath(host));
    if (r.entries.length) {
      w.firstDay = w.firstDay && w.firstDay < r.entries[0].day ? w.firstDay : r.entries[0].day;
      w.days = (w.days || 0) + r.entries.length;
    }
    if (!w.lastDay) {
      const { day, ...counts } = r.entries[r.entries.length - 1].totals;
      w.lastDay = day;
      w.totals = counts;
    }
    lines.push(`  ${host}: imported ${r.entries.length} days (${w.firstDay}..), first-day events ${r.fill ? "filled" : "-"}`);
  }
  return lines;
}

const kb = (n) => `${Math.round(n / 1024)} KB`;
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const yesterday = numDay(dayNum(today) - 1);

/** One world: its info once a day, then today's map if it changed. Returns a log line. */
async function visit(w) {
  if (w.infoDay !== today && !opt.offline) {
    const info = await fetchInfo(w.host).catch((err) => {
      console.warn(`  ${w.host}: info failed (${err.message})`);
      return null;
    });
    if (info) applyInfo(w, info, today);
  }
  if (w.status !== "live" || w.lastDay === today) return `${w.status === "live" ? "done today" : w.status}`;
  const url = `https://${w.host}/map.sql`;
  let text;
  let size;
  const local = opt["map-dir"] && path.join(opt["map-dir"], `${w.host}.sql`);
  if (local && fs.existsSync(local)) text = fs.readFileSync(local, "utf8");
  else if (opt.offline) return "no map in --map-dir";
  else {
    // A HEAD is cheap: the same size as yesterday's archived map means it hasn't been redone yet.
    const head = await politeFetch(url, { method: "HEAD" });
    size = head.ok ? Number(head.headers.get("content-length")) || undefined : undefined;
    if (size && size === w.size && w.lastDay === yesterday) return "map not updated yet";
    const res = await politeFetch(url);
    if (!res.ok) {
      recordFailure(w, today, `map.sql HTTP ${res.status}`, { notFound: res.status === 404 || res.status === 410 });
      return `map.sql HTTP ${res.status} (failed ${w.failDays} day(s))${w.status === "ended" ? " -> ended" : ""}`;
    }
    text = await res.text();
  }
  if (!/insert\s+into/i.test(text)) return "no map yet";
  const hash = sha256(text);
  if (hash === w.hash) return "same map as last time";
  const rows = parseMapSql(text);
  if (!rows.length) return "map has no villages";
  return archive(w, rows, hash, size ?? Buffer.byteLength(text));
}

async function main() {
  const started = Date.now();
  await ensureFile(registryPath, STATE_TAG);
  const reg = readJson(registryPath) || emptyRegistry();

  if (!opt["no-discover"]) {
    const [status, calendar] = await Promise.allSettled([fetchStatus(), fetchCalendar()]);
    for (const [name, r] of [["status page", status], ["lobby calendar", calendar]]) {
      if (r.status === "rejected") console.warn(`${name} failed: ${r.reason && r.reason.message}`);
    }
    mergeDiscovery(reg, status.value || null, calendar.value || null, today, nowSec);
    console.log(`lists: status ${status.value ? status.value.length : "failed"}, calendar ${calendar.value ? calendar.value.length : "failed"}`);
  } else if (only) {
    // Trying out given worlds without the lists: add them as live.
    mergeDiscovery(reg, [...only].map((host) => ({ host, name: host })), null, today, nowSec);
  }

  // Before today's maps, so today's day goes on top of the imported ones.
  if (opt.import && fs.existsSync(opt.import)) {
    for (const line of await importDays(reg, path.resolve(opt.import))) console.log(line);
  }

  const todo = Object.values(reg.worlds).filter((w) => w.status !== "ended" && (!only || only.has(w.host)));
  const results = { archived: 0, failed: 0, other: 0 };
  await pool(todo, CONCURRENCY, async (w) => {
    let line;
    try {
      line = await visit(w);
      if (/villages, /.test(line)) results.archived++;
      else results.other++;
    } catch (err) {
      // One world's trouble mustn't stop the others: it counts toward that world ending.
      recordFailure(w, today, err.message);
      line = `failed: ${err.message}`;
      results.failed++;
    }
    console.log(`  ${w.host}: ${line}`);
  });

  writeJson(registryPath, reg);
  markChanged(STATE_TAG, registryPath);

  // The site needs every world's state, not only today's.
  const hosts = Object.keys(reg.worlds);
  await pool(hosts.filter((h) => reg.worlds[h].lastDay), CONCURRENCY, (h) => ensureFile(statePath(h), STATE_TAG));
  const site = buildSite(path.join(work, "site"), reg, (h) => readJsonGz(statePath(h)), new Date(nowMs).toISOString());

  fs.writeFileSync(path.join(work, "changed.txt"), [...changed].join("\n") + "\n");
  console.log(
    `${today}: ${todo.length} worlds visited, ${results.archived} archived, ${results.failed} failed; ` +
      `site ${site.worlds} worlds, ${kb(site.bytes)}; ${changed.size} files to upload; ${Math.round((Date.now() - started) / 1000)} s`
  );
}

await main();
