---
name: calendar-axi
description: Read and edit the owner's calendar from a shell. Use when asked what is on the calendar, to add an event, or to move or change one. Lists a day, week, month or window; adds and changes entries; lists entries that are broken.
---

# calendar-axi

A command-line tool over the owner's brain day beads. Entries you add or change reach the
Google calendar within seconds through the always-on live sync; this tool never calls Google
and cannot cancel or delete anything.

Output is TOON (compact, table-like). Add `--json` for JSON. Every command takes `--tz <zone>`.
Times without an offset (`2026-12-05T15:00`) are wall-clock times in the working zone.

## Look first

```
calendar-axi                         # home view: today and tomorrow, plus the command list
calendar-axi show --day tomorrow
calendar-axi show --week today       # Monday to Sunday around a date
calendar-axi show --month 2026-12
calendar-axi show --from 2026-12-01 --to 2026-12-14   # at most 93 days
```

Each row has `day`, `id`, `source`, `mode`, `title`, `start`, `end`, `allDay`, `description`,
`location`.

- `mode: edit` rows (`source: brain`) were added through this tool or the brain; change them.
- `mode: read-only` rows come from Google (`source` is the calendar's alias). Do not try to
  change them. A multi-day one is listed once, on its first day in the window.

## Add

```
calendar-axi add --title "Dentist" --start 2026-12-05T15:00 --minutes 45
calendar-axi add --title "Offsite" --start 2026-12-10T09:00 --end 2026-12-10T17:00 --location "HQ"
calendar-axi add --title "Holiday" --all-day --start 2026-12-24 --end 2026-12-26
```

- Without `--end` or `--minutes`, a timed entry lasts 60 minutes and an all-day entry one day.
- An all-day `--end` is exclusive, as in Google: one day on the 24th ends on the 25th.
- The result gives the new `id` and `day`. Keep both: `change` needs them.
- To make a retry safe, pass your own `--id` (letters, digits, `_`): repeating the same add
  answers `result: unchanged`; the same id with different content is an error.

## Change

```
calendar-axi change <id> --day <day it is on> --start 2026-12-05T16:30   # same length, new time
calendar-axi change <id> --day 2026-12-05 --title "Dentist (moved)" --location ""
calendar-axi change <id> --day 2026-12-05 --start 2026-12-08T09:00        # moves to another day
```

Any of `--title --start --end --minutes --description --location --all-day --timed` can change.
An empty value (`--location ""`) clears a field. Moving only the start keeps the length. Repeating
a change that stays on the same day answers `result: unchanged` and writes nothing. A change that
moves the entry to another day is not repeatable by its old day: the entry has left it, so the
repeat answers NOT_FOUND (exit 3); look under the new day with `show`. Moving onto a day that
already holds an entry with the same id is refused (ID_EXISTS). The result's `day` is where the
entry is now; `fromDay` is where it was.

## Problems

`calendar-axi problems` lists entries that are invalid (`invalid`, `bad_key`) and ids held on two
days (`duplicate`). The live sync skips them, so they never reach Google. Fix one with `change`.

## Errors

Errors print `error.code`, `error.message` and `hints` (what to run instead).

| Exit | Code | Meaning |
|---|---|---|
| 2 | VALIDATION_ERROR, ID_EXISTS, INVALID_ENTRY | the call was wrong; fix it as the hint says, nothing was written |
| 3 | NOT_FOUND | no such editable entry on that day; run `show --day <day>` |
| 1 | STORE_ERROR | the day store did not answer; retry later |

## Limits

- Cancelling or deleting entries is not offered; the owner does that in the Google app.
- Set `BRAIN_DAY_CLI` to point at a different day store command (tests do); never aim it at a
  real store you are only experimenting with.
