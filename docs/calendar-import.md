# Google calendars into brain, and the one calendar brain writes to

Two directions, held to different rules.

| Direction | What | Rule |
|---|---|---|
| Google to brain | `pnpm run calendar:live`, always on (`docs/live-sync.md`); `calendar:import` by hand | read only on Google, every source |
| brain to Google | `calendar:live` for `cal.*` entries on day beads; `sync:once --calendar <id>` for the Dolt planning store | only a calendar on the write allowlist, never a delete |

The always-on path is `docs/live-sync.md`. This page covers the full import that it runs
as its safety net, the sources file, and the write allowlist.

```mermaid
flowchart LR
  subgraph google["Google (read only)"]
    src["source calendars\n(events, or free/busy only)"]
  end
  subgraph brain["brain day store"]
    day["day-YYYY-MM-DD beads\nmetadata gcal.<alias>.<event id>"]
  end
  subgraph svc["brain-calendar-service Dolt"]
    period["calendar_period"]
  end
  brainCal[("Google 'Brain' calendar\n(the one allowlisted target)")]
  src -->|"calendar:import\ngog --readonly"| day
  period -->|"sync:once, live\nINSERT/UPDATE only"| brainCal
```

## Google to brain: `calendar:import`

One run reads every source calendar through gog with `--readonly`, then brings each day
bead in the window to exactly what the calendars hold:

- **Where it lands.** An event is one metadata entry on the brain day bead for each local
  day it overlaps (`day-2026-12-01` in the `day` store). The key is
  `gcal.<source alias>.<Google event id>`; the value is compact JSON with the event id, the
  source alias, the title, start, end, and `allDay` or `busy` when they apply. Read it with
  `day show day-2026-12-01`.
- **Idempotent by Google event id.** A rerun writes the same key again, so an edited event
  is updated in place and nothing is duplicated. A day is written only when what it holds
  differs from what the calendars hold, so a rerun with nothing changed writes nothing.
  An event moved to another day leaves its old day. A cancelled event is removed.
- **Free/busy only.** A source with `"mode": "freebusy"` (a calendar shared without
  details) has no titles and no event ids. Each busy block lands as
  `gcal.<alias>.busy_<start>_<end>` with the title `busy`.
- **Only its own keys.** It sets and removes keys under `gcal.` and nothing else on a bead.
- **No silent loss.** A source that cannot be read keeps the entries it already had and
  the run exits 1. A day with no bead is reported as `missing`, and the run exits 1 if that
  day had events to write, unless `--provision` is given: then every missing day bead in
  the window is created first, with its month, quarter and year beads. `calendar:live`
  always provisions.
- **Brain's own events stay out.** An event the live sync pushed from a brain entry
  (`bcs-origin=brain`, `docs/live-sync.md`) is not imported as a `gcal.*` copy.
- **Window.** Today through today + `daysAhead`, in the sources file's time zone.

### The sources file

Host-local, never committed: it names the owner's accounts and calendars. Default path
`~/.config/brain-calendar/import-sources.json` (or `--sources <file>`, or
`CALENDAR_IMPORT_SOURCES`). Resolve each id with `gog calendar calendars -a <account>`.

```json
{
  "timeZone": "America/Los_Angeles",
  "daysAhead": 30,
  "sources": [
    { "alias": "work", "account": "me@example.com", "calendarId": "me@example.com", "mode": "events" },
    { "alias": "shared_busy", "account": "me@example.com", "calendarId": "other@example.com", "mode": "freebusy" }
  ]
}
```

`alias` is lowercase letters, digits and `_` (it becomes part of a metadata key) and must
be unique. A Google holiday calendar is refused. Removing a source removes its entries
on the next run. One `events` source may carry `"push": true`: it is the two-way
calendar that `calendar:live` pushes brain entries to. It still needs to be on the write
allowlist.

### Run it by hand

```sh
set -a; . ~/.config/gog/env; set +a
pnpm run calendar:import --dry-run      # reads Google and the day beads, writes nothing
pnpm run calendar:import                # writes the day beads
pnpm run calendar:import --json         # the full report: per source, per day
pnpm run calendar:import --provision    # create missing day beads in the window first
```

### Keep it running

`launchd:gen --import-sources <file>` adds the always-on `<label-prefix>.live` job, which
runs `calendar:live` (see `docs/live-sync.md` and `docs/hosting.md`). It replaced the
15-minute `<label-prefix>.import` job. Its PATH (`--bin-dir`) must hold node, pnpm, gog
and the brain store wrappers `day`, `month`, `quarter` and `year` (usually `~/.local/bin`).

## brain to Google: the write allowlist

Registering a calendar (`calendar:register`) lets `sync:once` read it and keep a cursor.
It does not let it write. A live round writes only to a calendar on the write allowlist,
a host-local file: `--allowlist <file>`, else `SYNC_WRITE_ALLOWLIST`, else
`~/.config/brain-calendar/write-allowlist.json` when it exists.

```json
{ "provider": "google", "calendars": ["<the one calendar id>"], "deletes": false }
```

- Not listed (or no file): the round runs under an empty SyncPolicy, so the first push is
  refused with `PolicyViolation` before gog is asked to write. The round fails with
  `kind=policy` and the cursor stays.
- `deletes` only accepts `false`. The policy never contains a DELETE.
- A period removed locally whose binding was also removed has nothing on the provider to
  delete, so it no longer holds the cursor. A period removed locally whose binding is still
  there is still reported as not applied.
