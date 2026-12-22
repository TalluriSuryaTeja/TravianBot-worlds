// Where the worlds come from: Travian's public status page and lobby calendar,
// and each world's own /api/v1/info. Parsers are pure (the tests feed them saved
// pages); the fetchers add a timeout, a plain User-Agent and one retry.

export const USER_AGENT = "TravianBot-worlds/1.0 (daily map archive)";
export const STATUS_URL = "https://status.travian.com/";
export const CALENDAR_URL = "https://lobby.legends.travian.com/api/calendar";

const WORLD_HOST = /^[a-z0-9-]+(?:\.x(\d+))?\.(?:([a-z0-9-]+)\.)?travian\.com$/;

/** "https://ts31.x3.international.travian.com/" -> "ts31.x3.international.travian.com" ("" if it isn't a Travian world). */
export function hostOf(url) {
  if (!url || !URL.canParse(url)) return "";
  const host = new URL(url).host.toLowerCase();
  return WORLD_HOST.test(host) ? host : "";
}

/** Speed and region from the host name (ptr.travian.com has neither). */
export function hostMeta(host) {
  const m = WORLD_HOST.exec(host);
  return { speed: m && m[1] ? Number(m[1]) : undefined, region: m && m[2] ? m[2] : undefined };
}

/** The status page's embedded list: [{host, name, state}]. */
export function parseStatusHtml(html) {
  const m = /<script id="__GW_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error("status page: no __GW_DATA__ block");
  const data = JSON.parse(m[1]);
  const items = Array.isArray(data) ? data : Object.values(data.items || {});
  const out = [];
  for (const it of items) {
    const host = hostOf(it && it.url);
    if (host) out.push({ host, name: String(it.name || host), state: it.state });
  }
  return out;
}

const unixOrUndefined = (v) => (typeof v === "number" && v > 0 ? v : undefined);

/** The lobby calendar: worlds just started or starting soon, with their dates. */
export function parseCalendar(json) {
  const list = Array.isArray(json) ? json : json.data || json.items || [];
  const out = [];
  for (const e of list) {
    const md = (e && e.metadata) || {};
    const host = hostOf(md.url);
    if (!host) continue; // local or private servers have no address
    const info = e.info || {};
    out.push({
      host,
      name: String(md.name || e.name || host),
      region: e.domain || hostMeta(host).region,
      type: md.type || "normal",
      speed: Number(md.speed) || hostMeta(host).speed,
      start: unixOrUndefined(e.start),
      end: unixOrUndefined(e.end),
      artefactsDate: unixOrUndefined(info.artefactsDate),
      constructionPlansDate: unixOrUndefined(info.constructionPlansDate),
      tribes: Array.isArray(info.tribes) ? info.tribes.map((t) => (typeof t === "object" ? t.id : t)).filter(Number.isFinite) : undefined,
    });
  }
  return out;
}

// The rules worth showing as chips (true, or {enabled: true}, in serverSupportedFeatures).
const FEATURES = [
  "vacation", "allianceBonus", "boostedStart", "territory", "cities", "harbours", "crop18", "mergingTroops",
  "forwardingTroops", "shards", "governors", "craftingItems", "legendaryItems", "isEuropeMap", "keepVidOnConquer",
  "travelOverTheWorldEdge", "settlersCanChangeTribe", "respawn", "blockWWAttacks", "allianceUnion",
  "victoryPoints2020", "victoryPoints2021", "victoryPoints2024",
];

/** A world's /api/v1/info -> the fields we keep; null when the world doesn't answer with info yet. */
export function parseInfo(json) {
  if (!json || typeof json !== "object" || json.ageInDays === undefined) return null;
  const sf = json.serverSupportedFeatures || {};
  const on = (v) => v === true || (v && typeof v === "object" && v.enabled === true);
  const conf = json.serverConfiguration || {};
  const map = json.mapSize || conf.map || {};
  return {
    ageInDays: Number(json.ageInDays) || 0,
    playersCount: Number(json.playersCount) || 0,
    speed: Number(json.speed || conf.speed) || undefined,
    mapWidth: Number(map.width) || undefined,
    artefactsDate: unixOrUndefined(json.artefactsDate),
    constructionPlansDate: unixOrUndefined(json.constructionPlansDate),
    wwLevel: Number(json.wwLevel) || 0,
    tribes: Array.isArray(json.tribeIds) ? json.tribeIds.filter(Number.isFinite) : undefined,
    features: FEATURES.filter((f) => on(sf[f])),
    allianceUnionMax: on(sf.allianceUnion) ? Number(sf.allianceUnion.maxMembers) || undefined : undefined,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * GET or HEAD with a timeout; one retry after a network error or a 5xx.
 * Returns the Response (any status); throws only when the network failed twice.
 */
export async function politeFetch(url, { method = "GET", accept, timeoutMs = 60_000 } = {}) {
  const headers = { "User-Agent": USER_AGENT };
  if (accept) headers.Accept = accept;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await sleep(5_000);
    let res;
    try {
      res = await fetch(url, { method, headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      lastError = err; // network error or timeout: try once more
      continue;
    }
    if (res.status < 500 || attempt === 1) return res;
  }
  throw new Error(`${method} ${url}: ${lastError && lastError.cause ? lastError.cause.code || lastError.message : lastError}`);
}

export async function fetchStatus() {
  const res = await politeFetch(STATUS_URL);
  if (!res.ok) throw new Error(`status page: HTTP ${res.status}`);
  return parseStatusHtml(await res.text());
}

export async function fetchCalendar() {
  const res = await politeFetch(CALENDAR_URL, { accept: "application/json" });
  if (!res.ok) throw new Error(`lobby calendar: HTTP ${res.status}`);
  return parseCalendar(await res.json());
}

/** null: no info yet (announced worlds answer 200 with an empty body), or the world is down. */
export async function fetchInfo(host) {
  const res = await politeFetch(`https://${host}/api/v1/info`, { accept: "application/json" });
  if (!res.ok) return null;
  const text = await res.text();
  return text.trim() ? parseInfo(JSON.parse(text)) : null;
}
