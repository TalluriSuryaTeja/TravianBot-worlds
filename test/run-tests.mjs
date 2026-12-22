// node test/run-tests.mjs  ->  prints "N/M passed", exits 1 on a failure. No network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseMapSql } from "../lib/mapsql.mjs";
import { hostMeta, hostOf, parseCalendar, parseInfo, parseStatusHtml } from "../lib/sources.mjs";
import {
  applySnapshot, dayTotals, diffSnapshots, movers, pushRecent, recentDay, snapshotOf, topLists, worldPopulation,
} from "../lib/history.mjs";
import { applyInfo, emptyRegistry, mergeDiscovery, recordFailure, recordSuccess } from "../lib/registry.mjs";
import { readJson, readJsonGz, writeJsonGz } from "../lib/files.mjs";
import { importWorld, importedEntries, mergeHistory } from "../lib/importer.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    // Report and go on: the summary line counts every failure.
    failed++;
    console.log(`FAIL ${name}\n  ${err.message.split("\n").join("\n  ")}`);
  }
}

const row = (vid, x, y, uid, player, village, pop, alliance = "", tid = 1) =>
  `(${vid * 10},${x},${y},${tid},${vid},'${village.replace(/'/g, "\\'")}',${uid},'${player}',${alliance ? 7 : 0},'${alliance}',${pop},NULL,FALSE,NULL,NULL,NULL)`;
const sql = (rows) => rows.map((r) => `INSERT INTO \`x_world\` VALUES ${r};`).join("\n");

// --- map.sql parser ---
check("parses positional rows, quotes and NULLs", () => {
  const rows = parseMapSql(sql([row(1, -5, 7, 11, "Ann", "It's, (home)", 120, "UNIØN"), row(2, 3, 4, 1, "Natars", "N", 300, "", 5)]));
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].x, rows[0].y, rows[0].villageId, rows[0].playerId], [-5, 7, 1, 11]);
  assert.equal(rows[0].villageName, "It's, (home)");
  assert.equal(rows[0].alliance, "UNIØN");
  assert.equal(rows[0].isCapital, false);
  assert.equal(rows[0].region, undefined);
});
check("parses a named column list in any order", () => {
  const rows = parseMapSql("INSERT INTO x_world (`x`,`y`,`vid`,`uid`,`population`) VALUES (1,2,3,4,50),(5,6,7,8,60);");
  assert.deepEqual(rows.map((r) => [r.x, r.villageId, r.playerId, r.population]), [[1, 3, 4, 50], [5, 7, 8, 60]]);
});

// --- history ---
const snapA = { 1: [0, 0, 11, "Ann", "Home", 100, "AAA"], 2: [5, 5, 12, "Bob", "Bobville", 80, "BBB"], 3: [9, 9, 13, "Cy", "Gone", 20, ""] };
const snapB = { 1: [0, 0, 11, "Ann", "Home2", 110, "CCC"], 2: [5, 5, 11, "Ann", "Bobville", 80, "CCC"], 4: [7, 7, 14, "Di", "New", 5, ""] };
check("diff finds renamed, conquered, destroyed, new and alliance changes", () => {
  const ev = diffSnapshots(snapA, snapB, "2026-12-23");
  const by = (t) => ev.filter((e) => e.type === t);
  assert.equal(by("renamed")[0].from, "Home");
  assert.equal(by("conquered")[0].from, "Bob");
  assert.equal(by("conquered")[0].fromAlliance, "BBB");
  assert.equal(by("destroyed")[0].village, "Gone");
  assert.equal(by("new")[0].player, "Di");
  assert.deepEqual([by("alliance")[0].from, by("alliance")[0].to], ["AAA", "CCC"]);
  assert.equal(ev.length, 5);
});
check("no-growth summary: a rise restarts the streak, a drop doesn't, new players start fresh", () => {
  let s = applySnapshot(null, "2026-12-01", { 1: 100, 2: 50 });
  s = applySnapshot(s, "2026-12-02", { 1: 100, 2: 60, 3: 5 });
  s = applySnapshot(s, "2026-12-03", { 1: 90, 2: 60, 3: 5 });
  const d = (day) => Math.round(Date.parse(day + "T00:00:00Z") / 86_400_000);
  assert.deepEqual(s.players[1], [d("2026-12-01"), d("2026-12-01"), 100, 90]);
  assert.deepEqual(s.players[2], [d("2026-12-02"), d("2026-12-01"), 50, 60]);
  assert.deepEqual(s.players[3], [d("2026-12-02"), d("2026-12-02"), 5, 5]);
  assert.equal(applySnapshot(s, "2026-12-03", { 1: 1 }), s, "the same day twice changes nothing");
});
check("totals and top lists leave Natars out; population map keeps them", () => {
  const rows = parseMapSql(sql([row(1, 0, 0, 11, "Ann", "A", 100, "AAA"), row(2, 1, 1, 11, "Ann", "B", 50, "AAA"), row(3, 2, 2, 1, "Natars", "N", 900, "", 5), row(4, 3, 3, 12, "Bob", "C", 70)]));
  assert.deepEqual(dayTotals(rows), { players: 2, villages: 3, pop: 220, alliances: 1 });
  assert.equal(worldPopulation(rows)[1], 900);
  const top = topLists(snapshotOf(rows));
  assert.deepEqual(top.players.map((p) => [p.name, p.villages, p.pop]), [["Ann", 2, 150], ["Bob", 1, 70]]);
  assert.deepEqual(top.alliances, [{ tag: "AAA", players: 1, villages: 2, pop: 150 }]);
});
check("recent store keeps the newest days by column and drops players no kept day has", () => {
  let r = null;
  r = pushRecent(r, "2026-12-01", { 1: 10, 2: 20 }, 2);
  r = pushRecent(r, "2026-12-02", { 1: 11, 3: 30 }, 2);
  r = pushRecent(r, "2026-12-02", { 1: 12, 3: 30 }, 2); // same day again replaces it
  r = pushRecent(r, "2026-12-03", { 1: 13, 3: 31 }, 2);
  assert.deepEqual(r.days, ["2026-12-02", "2026-12-03"]);
  assert.deepEqual(r.ids, ["1", "3"]);
  assert.deepEqual(recentDay(r, "2026-12-02"), { 1: 12, 3: 30 });
  assert.equal(recentDay(r, "2026-12-01"), null);
});
check("movers: biggest rises and falls, new players aren't movers", () => {
  const m = movers({ 1: 150, 2: 40, 3: 99, 4: 10 }, { 1: 100, 2: 60, 3: 99 });
  assert.deepEqual(m.up.map((x) => [x.id, x.change]), [["1", 50]]);
  assert.deepEqual(m.down.map((x) => [x.id, x.change]), [["2", -20]]);
  assert.deepEqual(movers({ 1: 1 }, null), { up: [], down: [] });
});

// --- sources ---
check("world hosts: speed and region; non-Travian URLs refused", () => {
  assert.equal(hostOf("https://ts31.x3.International.travian.com/"), "ts31.x3.international.travian.com");
  assert.equal(hostOf("https://example.com/"), "");
  assert.equal(hostOf("not a url"), "");
  assert.deepEqual(hostMeta("rog.x3.asia.travian.com"), { speed: 3, region: "asia" });
  assert.deepEqual(hostMeta("ptr.travian.com"), { speed: undefined, region: undefined });
});
check("status page, calendar and info parsers", () => {
  const html = `<html><script id="__GW_DATA__" type="application/json">{"items":{"a":{"id":"a","name":"america1","state":1,"url":"https://ts1.x1.america.travian.com/"},"b":{"name":"x","state":1,"url":"https://evil.example/"}}}</script>`;
  assert.deepEqual(parseStatusHtml(html), [{ host: "ts1.x1.america.travian.com", name: "america1", state: 1 }]);
  const cal = parseCalendar([
    { name: "international31", domain: "international", start: 1797436800, metadata: { name: "International 31", type: "normal", speed: 3, url: "https://ts31.x3.international.travian.com/" }, info: { artefactsDate: 1799971200, constructionPlansDate: 1802563200, tribes: [1, 2, 3, 7, 6] } },
    { name: "local", start: 1, metadata: { name: "Local" } },
  ]);
  assert.equal(cal.length, 1);
  assert.deepEqual([cal[0].host, cal[0].speed, cal[0].region, cal[0].artefactsDate, cal[0].tribes.length], ["ts31.x3.international.travian.com", 3, "international", 1799971200, 5]);
  const info = parseInfo(JSON.parse(fs.readFileSync(path.join(here, "fixtures", "info.json"), "utf8")));
  assert.equal(info.ageInDays, 5);
  assert.equal(info.mapWidth, 401);
  assert.ok(info.features.includes("travelOverTheWorldEdge"));
  assert.ok(!info.features.includes("cities"));
  assert.equal(info.allianceUnionMax, 3);
  assert.equal(parseInfo({}), null);
});

// --- registry ---
check("discovery: upcoming turns live at its start; off the list 3 days ends it", () => {
  const reg = emptyRegistry();
  const t0 = Date.parse("2026-12-20T00:00:00Z") / 1000;
  mergeDiscovery(reg, [{ host: "ts1.x1.america.travian.com", name: "america1" }], [{ host: "ts9.x1.international.travian.com", name: "International 9", start: t0 + 86_400 * 2, speed: 1 }], "2026-12-20", t0);
  assert.equal(reg.worlds["ts9.x1.international.travian.com"].status, "upcoming");
  assert.equal(reg.worlds["ts1.x1.america.travian.com"].status, "live");
  for (let i = 1; i <= 3; i++) mergeDiscovery(reg, [], [], `2026-12-2${i}`, t0 + 86_400 * i);
  assert.equal(reg.worlds["ts9.x1.international.travian.com"].status, "live", "started on the 22nd; off the lists only 2 days");
  assert.equal(reg.worlds["ts1.x1.america.travian.com"].status, "ended");
  mergeDiscovery(reg, null, null, "2026-12-24", t0 + 86_400 * 4);
  assert.equal(reg.worlds["ts9.x1.international.travian.com"].missingDays, 2, "a failed list doesn't count as missing");
});
check("failures: 404 three days ends it; 5xx while listed doesn't; success reopens", () => {
  const w = { host: "a.x1.b.travian.com", status: "live" };
  for (const day of ["2026-12-01", "2026-12-01", "2026-12-02"]) recordFailure(w, day, "HTTP 404", { notFound: true });
  assert.equal(w.failDays, 2);
  recordFailure(w, "2026-12-03", "HTTP 404", { notFound: true });
  assert.equal(w.status, "ended");
  recordSuccess(w, "2026-12-04", { hash: "h", size: 1, totals: {} });
  assert.equal(w.status, "live");
  const listed = { host: "c.x1.d.travian.com", status: "live" };
  for (const day of ["2026-12-01", "2026-12-02", "2026-12-03"]) {
    listed.listedDay = day;
    recordFailure(listed, day, "HTTP 502");
  }
  assert.equal(listed.status, "live");
});
check("info: dates win over the calendar's; age gives the start when the calendar never had it", () => {
  const w = { host: "x", artefactsDate: 1 };
  applyInfo(w, { ageInDays: 10, artefactsDate: 2 }, "2026-12-22");
  assert.equal(w.artefactsDate, 2);
  assert.equal(w.start, Date.parse("2026-12-12T00:00:00Z") / 1000);
  const exact = { host: "y", start: 5, startExact: true };
  applyInfo(exact, { ageInDays: 10 }, "2026-12-22");
  assert.equal(exact.start, 5);
});

// --- imported days (TravianBot's own history) ---
const dn = (day) => Math.round(Date.parse(day + "T00:00:00Z") / 86_400_000);
const newEvent = { type: "new", day: "2026-12-21", x: 1, y: 1, village: "V", player: "Bob", population: 5 };
const goneEvent = { type: "destroyed", day: "2026-12-22", x: 2, y: 2, village: "W", player: "Bob", population: 3 };
const imp = {
  version: 1, source: "TravianBot", host: "ts9.x3.test.travian.com",
  pop: [
    { day: "2026-12-20", pop: { 1: 900, 11: 100, 12: 50 } },
    { day: "2026-12-21", pop: { 11: 130, 12: 50 } },
    { day: "2026-12-22", pop: { 11: 130 } },
  ],
  events: [{ day: "2026-12-21", events: [newEvent] }, { day: "2026-12-22", events: [goneEvent] }],
  villages: { day: "2026-12-22", data: { 1: [0, 0, 11, "Ann", "Home", 130, "AAA"] } },
  players: { day: "2026-12-21", players: { 11: [dn("2026-12-01"), dn("2026-12-01"), 90, 130], 12: [dn("2026-12-05"), dn("2026-12-01"), 50, 50] } },
};
check("import: days before the archive, totals without Natars, alliances only with the snapshot", () => {
  const entries = importedEntries(imp, "2026-12-22");
  assert.deepEqual(entries.map((e) => e.day), ["2026-12-20", "2026-12-21"]);
  assert.deepEqual(entries[0].totals, { day: "2026-12-20", players: 2, pop: 150 });
  assert.ok(entries.every((e) => e.imported && !e.apop));
  assert.deepEqual(entries[1].events, [newEvent]);
  const all = importedEntries(imp, null);
  assert.deepEqual(all[2].totals, { day: "2026-12-22", players: 1, villages: 1, pop: 130, alliances: 1 });
  assert.deepEqual(all[2].apop, { AAA: 130 });
  const hist = mergeHistory([{ day: "2026-12-22", totals: {}, pop: { 11: 131 }, events: [] }], all, { day: "2026-12-22", events: [goneEvent] });
  assert.deepEqual(hist.map((d) => [d.day, !!d.imported]), [["2026-12-20", true], ["2026-12-21", true], ["2026-12-22", false]]);
  assert.equal(hist[2].pop[11], 131, "the archive's own day wins");
  assert.deepEqual(hist[2].events, [goneEvent], "its empty first-day events are filled");
});
check("import: the state gets the days, events and TravianBot's no-growth summary carried on", () => {
  const archived = {
    version: 1, host: imp.host, day: "2026-12-22", villages: imp.villages.data,
    players: { 11: [dn("2026-12-22"), dn("2026-12-22"), 131, 131] },
    totals: [{ day: "2026-12-22", players: 1, villages: 1, pop: 131, alliances: 1 }],
    recent: pushRecent(null, "2026-12-22", { 11: 131 }, 30), apop: [{ day: "2026-12-22", pop: { AAA: 131 } }], events: [],
  };
  const r = importWorld({ state: archived, before: "2026-12-22", imp, keepDays: 30 });
  assert.deepEqual(r.state.totals.map((t) => t.day), ["2026-12-20", "2026-12-21", "2026-12-22"]);
  assert.deepEqual(r.state.recent.days, ["2026-12-20", "2026-12-21", "2026-12-22"]);
  assert.deepEqual(r.state.events.map((d) => d.day), ["2026-12-21", "2026-12-22"]);
  assert.deepEqual(r.state.players[11], [dn("2026-12-22"), dn("2026-12-01"), 90, 131], "tracked since TravianBot began; the rise on the 22nd restarts the streak");
  assert.equal(r.state.players[12], undefined, "gone on the archive's day");
  assert.equal(archived.totals.length, 1, "the given state isn't changed");
  assert.equal(importWorld({ state: archived, before: "2026-12-20", imp: { ...imp, events: [] }, keepDays: 30 }), null);
  const dayBefore = { ...imp, events: [], villages: { day: "2026-12-21", data: { 1: [0, 0, 12, "Bob", "Home", 120, "BBB"] } } };
  const diffed = importWorld({ state: archived, before: "2026-12-22", imp: dayBefore, keepDays: 30 });
  assert.deepEqual(diffed.fill.events.map((e) => [e.type, e.day, e.from]), [["conquered", "2026-12-22", "Bob"]], "TravianBot's snapshot the day before against the archive's first map");
  assert.equal(importWorld({ state: { ...archived, day: "2026-12-23" }, before: "2026-12-22", imp: dayBefore, keepDays: 30 }).fill, null, "not once the state has moved on");
  const fresh = importWorld({ state: null, before: null, imp, keepDays: 30 }).state;
  assert.equal(fresh.day, "2026-12-22");
  assert.equal(Object.keys(fresh.villages).length, 1, "the snapshot's day keeps its villages");
  assert.deepEqual(fresh.players[11], [dn("2026-12-01"), dn("2026-12-01"), 90, 130]);
});

// --- the whole collector, two days, offline ---
check("collector: two days of made-up maps give state, history, events and the site", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "worlds-test-"));
  const maps = path.join(tmp, "maps");
  const host = "ts9.x3.test.travian.com";
  fs.mkdirSync(maps);
  const run = (now, ...more) =>
    execFileSync(process.execPath, [path.join(here, "..", "collect.mjs"), "--work", path.join(tmp, "work"), "--offline", "--only", host, "--map-dir", maps, "--now", now, ...more], { encoding: "utf8" });
  try {
    fs.writeFileSync(path.join(maps, `${host}.sql`), sql([row(1, 0, 0, 11, "Ann", "Home", 100, "AAA"), row(2, 5, 5, 12, "Bob", "Bobville", 80, "BBB")]));
    run("2026-12-22T05:00:00Z");
    fs.writeFileSync(path.join(maps, `${host}.sql`), sql([row(1, 0, 0, 11, "Ann", "Home", 130, "AAA"), row(2, 5, 5, 11, "Ann", "Bobville", 80, "AAA")]));
    const out = run("2026-12-23T05:00:00Z");
    assert.match(out, /1 archived/);
    const work = path.join(tmp, "work");
    const state = readJsonGz(path.join(work, "state", `${host}.state.json.gz`));
    assert.equal(state.day, "2026-12-23");
    assert.deepEqual(state.totals.map((t) => t.players), [2, 1]);
    assert.deepEqual(state.events.map((d) => d.events.map((e) => e.type)), [["conquered"]]);
    const hist = readJsonGz(path.join(work, "history", "2026-12", `${host}.json.gz`));
    assert.deepEqual(hist.map((d) => d.day), ["2026-12-22", "2026-12-23"]);
    assert.equal(hist[1].pop[11], 210);
    const summary = readJson(path.join(work, "site", "w", `${host}.json`));
    assert.equal(summary.top.players[0].name, "Ann");
    assert.equal(summary.movers.players.up[0].change, 110);
    assert.equal(summary.events[0].from, "Bob");
    const worlds = readJson(path.join(work, "site", "worlds.json"));
    assert.equal(worlds.worlds[0].days, 2);
    const changed = fs.readFileSync(path.join(work, "changed.txt"), "utf8");
    assert.match(changed, /^state state\/worlds\.json$/m);
    assert.match(changed, /^history-2026-12 history\/2026-12\/ts9\.x3\.test\.travian\.com\.json\.gz$/m);
    assert.match(run("2026-12-23T17:00:00Z"), /0 archived/, "a second run the same day archives nothing");
    // A lost state file (a failed upload) must not start the world over.
    fs.rmSync(path.join(work, "state", `${host}.state.json.gz`));
    fs.writeFileSync(path.join(maps, `${host}.sql`), sql([row(1, 0, 0, 11, "Ann", "Home", 140, "AAA")]));
    assert.match(run("2026-12-24T05:00:00Z"), /failed: state file missing.*\n.*1 failed/);
    assert.equal(readJsonGz(path.join(work, "history", "2026-12", `${host}.json.gz`)).length, 2, "history untouched");
    assert.equal(readJson(path.join(work, "state", "worlds.json")).worlds[host].lastDay, "2026-12-23");
    // --restart lets it go on: a fresh state, the month's history kept and added to.
    assert.match(run("2026-12-24T17:00:00Z", "--restart", host), /1 archived/);
    assert.deepEqual(readJsonGz(path.join(work, "history", "2026-12", `${host}.json.gz`)).map((d) => d.day), ["2026-12-22", "2026-12-23", "2026-12-24"]);
    assert.equal(readJsonGz(path.join(work, "state", `${host}.state.json.gz`)).totals.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

check("collector --import: live worlds only, once each, before today's map", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "worlds-import-"));
  const maps = path.join(tmp, "maps");
  const dir = path.join(tmp, "import");
  const work = path.join(tmp, "work");
  const host = imp.host;
  const gone = "ts8.x3.test.travian.com";
  fs.mkdirSync(maps);
  const run = (now) =>
    execFileSync(process.execPath, [path.join(here, "..", "collect.mjs"), "--work", work, "--offline", "--only", host, "--map-dir", maps, "--import", dir, "--now", now], { encoding: "utf8" });
  try {
    writeJsonGz(path.join(dir, `${host}.json.gz`), imp);
    writeJsonGz(path.join(dir, `${gone}.json.gz`), { ...imp, host: gone });
    fs.writeFileSync(path.join(maps, `${host}.sql`), sql([row(1, 0, 0, 11, "Ann", "Home", 140, "AAA")]));
    const out = run("2026-12-22T05:00:00Z");
    assert.match(out, new RegExp(`${host.replace(/\./g, "\\.")}: imported 2 days`));
    assert.match(out, /1 archived/);
    assert.match(out, /ts8\.x3\.test\.travian\.com: import skipped, not a live world/);
    const hist = readJsonGz(path.join(work, "history", "2026-12", `${host}.json.gz`));
    assert.deepEqual(hist.map((d) => [d.day, !!d.imported]), [["2026-12-20", true], ["2026-12-21", true], ["2026-12-22", false]]);
    const state = readJsonGz(path.join(work, "state", `${host}.state.json.gz`));
    assert.deepEqual(state.events.map((d) => d.day), ["2026-12-21"], "the imported day had no villages to compare today's map with");
    assert.deepEqual(state.players[11], [dn("2026-12-22"), dn("2026-12-01"), 90, 140]);
    const reg = readJson(path.join(work, "state", "worlds.json")).worlds;
    assert.deepEqual([reg[host].firstDay, reg[host].days, reg[host].importedDays, reg[host].status], ["2026-12-20", 3, 2, "live"]);
    assert.equal(reg[gone], undefined, "a world the archive doesn't list isn't added");
    assert.ok(readJson(path.join(work, "site", "worlds.json")).worlds.some((w) => w.host === host && w.importedDays === 2));
    assert.doesNotMatch(run("2026-12-22T17:00:00Z"), /imported \d/, "a second run imports nothing");
    assert.equal(readJsonGz(path.join(work, "history", "2026-12", `${host}.json.gz`)).length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(failed ? `${passed} passed, ${failed} failed` : `${passed}/${passed} passed`);
process.exit(failed ? 1 : 0);
