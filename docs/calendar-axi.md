# calendar-axi: the calendar from any shell

`calendar-axi` reads and edits the calendar through the brain day beads, the same beads the
always-on live sync keeps in step with Google (`docs/live-sync.md`). An agent with a shell
runs it; the live sync carries what it writes to Google in a few seconds. It never calls
`gog` or Google, and it cannot delete or cancel an event.

The agent-facing guide is `skills/calendar-axi/SKILL.md`.

## What it reads and writes

| Key on a day bead | Who writes it | In calendar-axi |
|---|---|---|
| `gcal.<alias>.<id>` | the live sync, from Google | listed, `mode: read-only` |
| `cal.<id>` | `calendar-axi add` and `change` (or by hand) | listed, `mode: edit`; the only keys it sets or unsets |

Writes go through the day store command (`BRAIN_DAY_CLI`, default `day`) with
`--actor calendar-axi`. A day that has no bead gets one (and its month, quarter and year),
created through `BRAIN_MONTH_CLI`, `BRAIN_QUARTER_CLI` and `BRAIN_YEAR_CLI` (defaults `month`,
`quarter`, `year`). Every entry is checked with the live sync's own schema (`src/live/entry.ts`)
before it is written.

## Commands

| Command | Does |
|---|---|
| (none) | home view: working zone, today and tomorrow, the command list |
| `show` | `--day`, `--week`, `--month YYYY-MM` or `--from/--to` (at most 93 days); imported entries spanning days appear once |
| `problems` | invalid `cal.*` entries (`invalid`, `bad_key`) and ids on two days (`duplicate`); every day bead unless a window is given |
| `add` | `--title --start [--end \| --minutes] [--all-day] [--description] [--location] [--id]` |
| `change <id> --day <day>` | any field; moving only the start keeps the length; a new start day sets the new key first, then removes the old one |

Output is TOON; `--json` gives JSON. Errors carry `code` and `hints`. Exit 2 is bad input, 3 is
no such entry, 1 is a store failure. Repeating an `add --id`, or a `change` that
stays on the same day, answers `result: unchanged` and writes nothing. A `change` that moves the
entry is not repeatable by its old day (the entry has left it): the repeat is NOT_FOUND, exit 3.
A move onto a day that already holds the same id is refused with ID_EXISTS, unless that day's
copy is already the moved value (a half-finished move), which the repeat completes. Calling the
tool with window flags but no `show` or `problems` is bad input, exit 2.

## Time zone

`--tz`, then the `timeZone` in the live sync's sources file (`--sources`,
`CALENDAR_IMPORT_SOURCES` or `~/.config/brain-calendar/import-sources.json`) when it exists,
then this Mac's own zone. The entry's day is its start day in that zone, as the live sync
computes it.

## Install

```sh
pnpm install --frozen-lockfile
pnpm run build            # tsc into dist/, with dist/package.json marking it ESM
node dist/bin/calendar-axi.js --version
```

`package.json` has `"bin": {"calendar-axi": "./dist/bin/calendar-axi.js"}`, so a nix package
builds it the way it builds `lease-axi`: install production dependencies, run `pnpm run build`,
and link the bin. From a checkout without building: `pnpm run calendar-axi -- show`.

## Testing without the real store

Point `BRAIN_DAY_CLI` (and the three period variables) at `fixtures/day/fake-day.mjs`
wrappers; `src/calendar/fakes.test-helpers.ts` shows how. Never run `add` or `change` against the real day
store to try them out.
