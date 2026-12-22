# TravianBot-worlds

A daily archive of every Travian world's public map (`map.sql`), kept on GitHub for free:

- **GitHub Actions** fetches each live world's map twice a day and keeps the first new one each UTC day.
- **Releases** keep the files: each world's latest state, and every archived day, one file per world per month.
- **GitHub Pages** serves small JSON summaries that the TravianBot portal reads (the world list, dates, totals, top lists, movers, events).

All of it comes from Travian's public pages. Nothing here is about a person beyond what Travian's map
already shows to everyone (player and village names, population, alliance tags).

## Where the data comes from

| Source | What it gives |
|---|---|
| `https://status.travian.com/` (`__GW_DATA__`) | the live worlds |
| `https://lobby.legends.travian.com/api/calendar` | worlds starting in the next ~2 months and the last week: start, speed, type, artefact and plan dates, tribes |
| `https://<world>/api/v1/info` | the world's own age, player count, dates, map size, features (read once a day) |
| `https://<world>/map.sql` | every village: position, owner, alliance, population |

The collector sends `User-Agent: TravianBot-worlds/1.0 (daily map archive)`. It downloads at most
3 worlds at a time, with a pause between them, and sends a `HEAD` first so a map that hasn't been redone yet isn't downloaded.

## How long things are kept

| What | Kept |
|---|---|
| Every archived day: totals, each player's and alliance's population, the day's events | forever (release `history-YYYY-MM`) |
| Daily world totals | forever (in the state) |
| Today's village list | the latest day only (in the state) |
| Players' and alliances' population by day, events | the last 30 days (in the state) |

History begins on the first day the collector sees a world: Travian only publishes today's map.
Some live worlds go back further, with days imported from TravianBot (below).

## Imported days

TravianBot had already kept up to 30 days of the worlds its alliances play on. Those days were added
once, for worlds that were live at the time, from `import/<host>.json.gz` (`collect.mjs --import`; the
format is in `lib/importer.mjs`). Each world is imported only once: `importedDays` in the registry marks it.
The folder can be deleted after the run that imported it.

An imported day is marked `imported: true`. TravianBot kept each player's population, not the map, so:

- `totals` has only `players` and `pop`. TravianBot's last snapshot day also has `villages` and `alliances`.
- `apop` (alliance population) is only on the snapshot day.
- `events` are there for the last 14 days TravianBot kept.

The no-growth summary (`players` in the state) carries on from TravianBot's, so "tracked since" goes back
as far as TravianBot's did.

## A world's life

- **upcoming**: in the lobby calendar with a start in the future.
- **live**: started. Its map is archived each day.
- **ended**: off Travian's status list and the calendar for 3 days, or its map failed for 3 days with
  404/410 (or while off the lists). A later working map makes it live again.

## Setting up (once)

1. Create the repo as **public**: Actions minutes are free and unlimited only for public repos, and Pages needs it on the free plan.
2. Settings → Pages → Source: **GitHub Actions**.
3. Run the `collect` workflow once by hand (Actions → collect → Run workflow). It creates the releases.

GitHub turns scheduled workflows off after 60 days without a commit. `scripts/keepalive.sh` pushes an
empty commit after 45 quiet days.

## Running it locally

```
node test/run-tests.mjs                                   # offline, prints N/M passed
node collect.mjs --work work --only ts1.x1.america.travian.com
node scripts/check-archive.mjs                            # is the published archive complete?
```

`--repo owner/name` makes a local run read the kept files from that repo's releases. Without it, a run
starts from what's in `--work`.

### A world stuck on "state file missing"

Someone deleted a release file, or an upload was lost. Run the workflow by hand with
`restart` set to the world's host. Its 30-day state starts over; the history it already has stays.

## File formats (the contract)

The TravianBot server depends on these. A change that breaks a reader bumps `version`.

General rules:

- **Days** are UTC `YYYY-MM-DD`. **Times** (`start`, `end`, `artefactsDate`, `constructionPlansDate`) are Unix seconds.
- **Alliance tags** are exactly as on the map. They are case-sensitive: `UNIØN` and `union` are different alliances.
- **Natars** (player id 1) are left out of totals, top lists and movers. They are still in `pop` and the village list.
- **Ids** are Travian's: player `uid`, village `vid`. A JSON object key is always a string.

### Pages (`https://<owner>.github.io/TravianBot-worlds/`)

**`worlds.json`**: `{ version, generatedAt, worlds: [entry] }`, sorted: live by players, then upcoming by start, then ended (newest first).

An entry has only the fields that are known:

| Field | |
|---|---|
| `host` | e.g. `ts31.x3.international.travian.com` (the id everywhere below) |
| `name`, `region`, `type`, `speed` | `type`: `normal`, `TLR`, `PTR`, `NYS`, … from the calendar |
| `status` | `upcoming`, `live` or `ended` |
| `start`, `startExact`, `end` | `startExact` false = worked out from the world's age, to the day |
| `artefactsDate`, `constructionPlansDate`, `wwLevel` | the world's own info wins over the calendar |
| `playersCount`, `ageInDays`, `mapWidth`, `tribes`, `features`, `allianceUnionMax` | from `/api/v1/info` |
| `firstDay`, `lastDay`, `days` | archived days, imported ones included |
| `importedDays` | how many of them were imported from TravianBot (see "Imported days") |
| `totals` | the last archived day: `{ players, villages, pop, alliances }` |
| `endedDay`, `endedReason` | ended worlds |

**`w/<host>.json`**: the world page.

```
{ version, host, world: entry, day,
  totals: [{ day, players, villages, pop, alliances }],        // every archived day
  top: { players: [{ id, name, alliance, villages, pop }], alliances: [{ tag, players, villages, pop }] },  // 10 each
  movers: { since: day | null,                                  // compared with 7 days before (or the oldest kept)
            players: { up: [{ id, name, alliance, from, to, change }], down: [...] },
            alliances: { up: [{ id: tag, from, to, change }], down: [...] } },
  events: [event],                                              // last 14 days, newest first, at most 400
  eventCounts: [{ day, new, conquered, destroyed, renamed, alliance }] }
```

`day` is null for a world with nothing archived yet (upcoming, or no map yet).

**`w/<host>.recent.json`**: what the portal's server reads for inactives, movers and area news.

```
{ version, host, day,
  summary: { day, players: { <uid>: [streakStart, trackedSince, popThen, latestPop] } },
  recent: { days: [day], ids: [uid], pops: [[pop | null]] },    // pops[d][i] = player ids[i] on days[d]
  events: [{ day, events: [event] }] }                           // last 30 days
```

In `summary`, `streakStart` and `trackedSince` are days since 1970-01-01. The streak restarts when the
population rises (TravianBot's no-growth summary, the same as `server/statsStore.ts`).

**event**: `{ type, day, x, y, village, player, alliance?, population, ... }`. `type` is one of:

- `new`
- `destroyed`
- `conquered`, with `from` (the old owner) and `fromAlliance`
- `renamed`, with `from` (the old name)
- `alliance`, with `from` and `to` tags. It is given once per player, at their biggest village.

The meanings match TravianBot's `server/worldEvents.ts`.

### Releases (`https://github.com/<owner>/TravianBot-worlds/releases/download/<tag>/<file>`)

**Tag `state`**: replaced every run.

- `worlds.json`: `{ version, worlds: { <host>: entry + collector fields } }`
- `<host>.state.json.gz`:

  ```
  { version, host, day,
    villages: { <vid>: [x, y, uid, player, village, pop, alliance] },
    players, totals, recent, apop: [{ day, pop: { <tag>: pop } }], events }
  ```

  `players` is the `summary.players` above. `totals`, `recent` and `events` are as on Pages.

**Tag `history-YYYY-MM`**: one file per world, `<host>.json.gz`, the month's days oldest first:

```
[{ day, totals: { day, players, villages, pop, alliances },
   pop: { <uid>: pop }, apop: { <tag>: pop }, events: [event] }]
```

An imported day has `imported: true` and may lack `totals.villages`, `totals.alliances` and `apop`.
The `totals` lists on Pages and in the state work the same way.

A file may briefly be named `<name>.new`. That's the upload step's safe swap (see `scripts/save-releases.sh`);
a reader that gets 404 should try that name.
