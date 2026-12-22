#!/usr/bin/env node
// Checks the published archive is complete: every world in the Pages world list has
// its Pages files, and every archived world has its release files, readable and in
// step with the list. Reads only download URLs (no GitHub API, so no rate limit).
//
//   node scripts/check-archive.mjs [--repo owner/name] [--pages https://owner.github.io/name]
//
// Exits 1 when something is missing or out of step.

import zlib from "node:zlib";
import { parseArgs } from "node:util";

const { values: opt } = parseArgs({
  options: {
    repo: { type: "string", default: process.env.GITHUB_REPOSITORY || "TalluriSuryaTeja/TravianBot-worlds" },
    pages: { type: "string" },
  },
});
const [owner, name] = opt.repo.split("/");
const pages = (opt.pages || `https://${owner.toLowerCase()}.github.io/${name}`).replace(/\/$/, "");
const releases = `https://github.com/${opt.repo}/releases/download`;
const bust = `?t=${Date.now()}`;

async function get(url, { gz = false } = {}) {
  const res = await fetch(url + (url.startsWith(pages) ? bust : ""), { redirect: "follow" });
  if (!res.ok) return { status: res.status };
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, bytes: buf.length, json: JSON.parse((gz ? zlib.gunzipSync(buf) : buf).toString("utf8")) };
}

async function pool(items, n, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

const problems = [];
const bytes = { pages: 0, state: 0, history: 0 };
const note = (host, msg) => problems.push(`${host}: ${msg}`);

const list = await get(`${pages}/worlds.json`);
if (!list.json) {
  console.log(`worlds.json: HTTP ${list.status}`);
  process.exit(1);
}
const worlds = list.json.worlds;
const reg = await get(`${releases}/state/worlds.json`);
if (!reg.json) note("state/worlds.json", `HTTP ${reg.status}`);

await pool(worlds, 6, async (w) => {
  const summary = await get(`${pages}/w/${w.host}.json`);
  if (!summary.json) return note(w.host, `Pages summary HTTP ${summary.status}`);
  bytes.pages += summary.bytes;
  if ((summary.json.day || null) !== (w.lastDay || null)) note(w.host, `summary day ${summary.json.day} but list says ${w.lastDay}`);
  if (reg.json && !reg.json.worlds[w.host]) note(w.host, "missing from the release's worlds.json");
  if (!w.lastDay) {
    if (w.status === "live") note(w.host, "live but never archived");
    return;
  }
  const [recent, state, hist] = await Promise.all([
    get(`${pages}/w/${w.host}.recent.json`),
    get(`${releases}/state/${w.host}.state.json.gz`, { gz: true }),
    get(`${releases}/history-${w.lastDay.slice(0, 7)}/${w.host}.json.gz`, { gz: true }),
  ]);
  if (!recent.json) note(w.host, `Pages recent HTTP ${recent.status}`);
  else bytes.pages += recent.bytes;
  if (!state.json) note(w.host, `state HTTP ${state.status}`);
  else {
    bytes.state += state.bytes;
    if (state.json.day !== w.lastDay) note(w.host, `state day ${state.json.day} but list says ${w.lastDay}`);
    const villages = Object.keys(state.json.villages || {}).length;
    if (villages < (w.totals?.villages || 0)) note(w.host, `state has ${villages} villages, list says ${w.totals.villages}`);
  }
  if (!hist.json) note(w.host, `history HTTP ${hist.status}`);
  else {
    bytes.history += hist.bytes;
    const last = hist.json[hist.json.length - 1];
    if (!last || last.day !== w.lastDay) note(w.host, `history ends ${last && last.day} but list says ${w.lastDay}`);
  }
});

const by = (s) => worlds.filter((w) => w.status === s).length;
const archived = worlds.filter((w) => w.lastDay);
const kb = (n) => `${Math.round(n / 1024)} KB`;
console.log(`site generated ${list.json.generatedAt}`);
console.log(`worlds: ${worlds.length} (live ${by("live")}, upcoming ${by("upcoming")}, ended ${by("ended")}); archived ${archived.length}, latest day ${archived.map((w) => w.lastDay).sort().pop() || "-"}`);
console.log(`downloaded: Pages ${kb(bytes.pages)}, states ${kb(bytes.state)}, history ${kb(bytes.history)}`);
if (problems.length) console.log(`${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
else console.log("all files present and in step");
process.exit(problems.length ? 1 : 0);
