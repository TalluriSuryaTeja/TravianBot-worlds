// Travian's public map.sql -> village rows.
//
// A copy of TravianBot's parser (server/mapImport.ts, parseMapSql). Keep the two
// in step: both read an explicit column list when the dump has one, else the
// canonical 16-column order below, and ignore extra trailing columns.
//   (id, x, y, tid, vid, village, uid, player, aid, alliance, population,
//    region, is_capital, is_city, is_harbor, victory_points)

const CANONICAL_COLUMNS = [
  "id", "x", "y", "tid", "vid", "village", "uid", "player", "aid", "alliance",
  "population", "region", "is_capital", "is_city", "is_harbor", "victory_points",
];

function unescapeSqlString(inner) {
  return inner.replace(/\\(.)/g, (_, ch) => ({ n: "\n", t: "\t", r: "\r", 0: "\0" })[ch] ?? ch);
}

/** One tuple body -> its comma-separated fields, respecting single-quoted strings. */
function splitTupleFields(body) {
  const fields = [];
  let cur = "";
  let inStr = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inStr) {
      if (ch === "\\") {
        cur += ch + (body[i + 1] ?? "");
        i++;
      } else if (ch === "'") {
        if (body[i + 1] === "'") {
          cur += "''";
          i++;
        } else {
          inStr = false;
          cur += ch;
        }
      } else cur += ch;
    } else if (ch === "'") {
      inStr = true;
      cur += ch;
    } else if (ch === ",") {
      fields.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim() !== "") fields.push(cur.trim());
  return fields;
}

function parseField(raw) {
  const t = raw.trim();
  if (t === "" || /^null$/i.test(t)) return null;
  if (t.startsWith("'")) return unescapeSqlString(t.slice(1, t.endsWith("'") ? -1 : undefined).replace(/''/g, "'"));
  const n = Number(t);
  return Number.isNaN(n) ? t : n;
}

/** Every top-level (...) group after VALUES, quote-aware. */
function extractTuples(region) {
  const tuples = [];
  let depth = 0;
  let cur = "";
  let inStr = false;
  for (let i = 0; i < region.length; i++) {
    const ch = region[i];
    if (inStr) {
      cur += ch;
      if (ch === "\\") {
        cur += region[i + 1] ?? "";
        i++;
      } else if (ch === "'") {
        if (region[i + 1] === "'") {
          cur += "'";
          i++;
        } else inStr = false;
      }
      continue;
    }
    if (ch === "'") {
      inStr = true;
      cur += ch;
    } else if (ch === "(") {
      if (depth === 0) cur = "";
      else cur += ch;
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        tuples.push(cur);
        cur = "";
      } else cur += ch;
    } else if (depth > 0) cur += ch;
  }
  return tuples;
}

const toNum = (v) => {
  if (v === null || v === undefined) return undefined;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isNaN(n) ? undefined : n;
};

function isTruthySql(v) {
  if (v === undefined || v === null) return undefined;
  if (v === 1 || v === "1" || (typeof v === "string" && /^true$/i.test(v))) return true;
  if (v === 0 || v === "0" || (typeof v === "string" && /^false$/i.test(v))) return false;
  return undefined;
}

function rowFromFields(fields, columns) {
  const get = (...cols) => {
    for (const c of cols) {
      const idx = columns.indexOf(c);
      if (idx >= 0 && fields[idx] !== undefined) return fields[idx];
    }
    return undefined;
  };
  const x = toNum(get("x"));
  const y = toNum(get("y"));
  if (x === undefined || y === undefined) return null;
  const str = (v) => (v == null ? "" : String(v));
  return {
    fieldId: toNum(get("id")),
    x,
    y,
    tid: toNum(get("tid")),
    villageId: toNum(get("vid")),
    villageName: str(get("village")),
    playerId: toNum(get("uid")),
    playerName: str(get("player")),
    allianceId: toNum(get("aid")),
    alliance: str(get("alliance")),
    population: toNum(get("population")),
    region: get("region") == null ? undefined : String(get("region")),
    isCapital: isTruthySql(get("is_capital", "capital")),
    isCity: isTruthySql(get("is_city", "city")),
    victoryPoints: toNum(get("victory_points", "victorypoints", "vp")),
  };
}

/** A full map.sql text -> rows (several INSERTs, multi-row VALUES, named or positional columns). */
export function parseMapSql(sql) {
  const rows = [];
  for (const chunk of sql.split(/insert\s+into/i).slice(1)) {
    const valuesMatch = /\bvalues\b/i.exec(chunk);
    if (!valuesMatch) continue;
    const header = chunk.slice(0, valuesMatch.index);
    let columns = CANONICAL_COLUMNS;
    const colList = /\(([^)]*)\)/.exec(header);
    if (colList) {
      const parsed = colList[1].split(",").map((c) => c.trim().replace(/[`'"[\]]/g, "").toLowerCase()).filter(Boolean);
      if (parsed.length) columns = parsed;
    }
    for (const body of extractTuples(chunk.slice(valuesMatch.index + valuesMatch[0].length))) {
      const row = rowFromFields(splitTupleFields(body).map(parseField), columns);
      if (row) rows.push(row);
    }
  }
  return rows;
}
