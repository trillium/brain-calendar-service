# Live two-way calendar sync (`calendar:live`)

One always-on process keeps brain day beads and Google Calendar in step, in both
directions, within seconds. It replaces the 15-minute `calendar:import` job.

```mermaid
flowchart LR
  subgraph google["Google Calendar"]
    src["source calendars\n(read only)"]
    brainCal[("Brain calendar\n(the one write target)")]
  end
  subgraph svc["calendar:live (launchd KeepAlive)"]
    pull["Google to brain\nsync-token reads"]
    push["brain to Google\nsettle cal.* entries"]
  end
  subgraph brain["brain day store"]
    day["day-YYYY-MM-DD beads\ngcal.* (from Google)\ncal.* (written in brain)"]
  end
  src -->|"events.watch notification\nor poll, then events.list?syncToken"| pull
  brainCal --> pull
  pull -->|"day update --set/--unset-metadata"| day
  day -->|"day list --updated-after\n(every 3 s)"| push
  push -->|"create / update only\nSyncPolicy + write allowlist"| brainCal
```

## What lands where

| On the day bead | Written by | Means |
|---|---|---|
| `gcal.<alias>.<event id>` | the sync, from Google | an event on a source calendar. Google owns it; edits made to it in brain are overwritten. |
| `cal.<entry id>` | you (or an agent) in brain | an entry authored in brain. It is pushed to the Brain calendar and kept two-way. |

A brain entry is one metadata key on the day bead for the day it starts:

```sh
day update day-2026-12-05 --set-metadata \
  'cal.dentist={"title":"Dentist","start":"2026-12-05T15:00:00-08:00","end":"2026-12-05T16:00:00-08:00"}'
```

- `title`, `start` and `end` are required. `description` and `location` are optional.
- An all-day entry uses dates and `"allDay": true`. Its `end` is exclusive, as Google has
  it: a one-day entry on 2026-12-05 ends `2026-12-06`.
- The entry id (letters, digits and `_`) is its identity. Keep it when you move an entry
  to another day, and keep it unique across days. If two beads hold the same id, the
  sync reports a `duplicate` and leaves that entry alone until it is fixed.
- An entry that does not parse is reported as `invalid` and is not pushed.

## Google to brain

- **Event-driven.** With `--push-url`, the service opens a Google push channel
  (`events.watch`) on every source calendar it can watch. Google posts to that URL when
  a calendar changes. The service then reads only what changed:
  `events.list?syncToken=…` through `gog api call --readonly`. A no-change read takes
  about 0.25 s.
- **Without a push URL**, the same read runs on every calendar every `--poll-seconds`
  (default 15). With push on, the poll slows to every 300 s and stays only as a safety
  net.
- **Stored sync tokens.** There is one token per calendar, in the state file. When
  Google answers 410 (`fullSyncRequired`), that calendar is read again in full. Keys it
  no longer has are removed.
- **Edits, moves and cancellations** update the entry in place, move it to its new day,
  or remove it. Only that event's key is touched.
- **Safety net.** At start, every `--reconcile-seconds` (default 900) and at local
  midnight, the full import runs. It is the same code as `calendar:import`, and it
  re-reads every calendar and refreshes every token. A free/busy-only calendar cannot be
  watched or read by token, so it refreshes on this reconcile only.
- **Never writes to a source calendar.** Every read carries `--readonly`. The watch and
  stop calls are subscriptions, not event writes.

## Brain to Google

- **Watching brain.** Every 3 s (`--brain-poll-seconds`), `day list --updated-after`
  returns the day beads changed since the last look. A no-change check is one ~0.25 s
  query. Brain's own events journal (`day events tail`) is off on this store; turning it
  on is a store-wide setting, not this service's call.
- **What it pushes.** Only `cal.*` entries, only to the source marked `"push": true`, and
  only when that calendar is on the write allowlist (`docs/calendar-import.md`). Writes
  go through the same SyncPolicy as `sync:once`, built from that allowlist, so
  INSERT/UPDATE on that one calendar is all it allows. Another calendar is refused with
  `PolicyViolation` before gog is asked.
- **Deletes are off.** The live sync's provider has no delete, and the policy holds no
  DELETE. Removing a `cal.*` entry in brain leaves its Google event in place, reported as
  an `orphan`. Delete it in Google by hand if you mean to.
- **No invitations.** Events are created and updated with `--send-updates=none` and no
  attendees.

## Conflict rule and loop prevention

Every event the service writes carries three private extended properties. They are
invisible in the Calendar UI and kept across edits made there:

| Property | Value |
|---|---|
| `bcs-origin` | `brain` |
| `bcs-entry` | the entry id (the binding: there is no separate table) |
| `bcs-hash` | a fingerprint of the content both sides last agreed on: title, start, end, all-day, description, location, with times compared as instants |

For a `cal.*` entry and its Google event:

| What changed since the last agreement | Result |
|---|---|
| nothing (same content) | nothing is written |
| brain only | brain is pushed to Google |
| Google only | Google is written back to the entry, moved to the event's new day if needed, and the agreement is refreshed |
| both | **last writer wins** by modification time: the Google event's `updated` against when the service first saw the entry's current value. A tie goes to Google. |
| the Google event was deleted | the brain entry is removed, unless brain changed it after the deletion, in which case it is created again |
| the brain entry was deleted | nothing is deleted on Google (deletes are off): reported as `orphan` |

**For every other calendar, Google wins.** They are imported read only, and `gcal.*`
keys are overwritten from Google.

Echoes stop on both sides:

- **On Google.** An event tagged `bcs-origin=brain` is never imported as a `gcal.*` copy:
  its brain entry already is that event. When the service's own write comes back from
  Google, the content matches the agreement, so nothing is written.
- **In brain.** Only a change to a `cal.*` value counts. The import writing `gcal.*` keys,
  or the service writing a Google edit into an entry, leaves brain and Google holding the
  same content, so nothing is pushed. Every brain write is made with
  `--actor brain-calendar-service`.
- **Creates.** A create is made only right after a fresh read of the Brain calendar. If
  a create's answer was lost, the event shows up there under its entry id instead of
  being created twice.

The status file's counters (`googleInserts`, `googleUpdates`, `brainWrites`) stay flat
once a change has settled. That is the check that no loop is running.

## Day beads on demand (2027 and every later year)

Before it writes, the sync makes sure every day in the window has its bead, creating any
that are missing with their month, quarter and year beads. The chain is
`year-2027` ← `quarter-2027-q1` ← `month-2027-01` ← `day-2027-01-01`, with the titles the
existing beads use. It creates parents first, never edits or removes a bead, and
attributes every create to `brain-calendar-service`. `calendar:import --provision` does the
same for a by-hand run.

## Run and operate

| Task | Command |
|---|---|
| Run in the foreground | `set -a; . ~/.config/gog/env; set +a; pnpm run calendar:live` |
| One reconcile, then exit | `pnpm run calendar:live --once` |
| Is it up | `launchctl print "gui/$(id -u)/com.brain-calendar.live" \| head` |
| What it is doing | `~/Library/Logs/brain-calendar/live.{out,err}.log`, one line per change |
| Counters, last runs, recent errors, open channels | `~/Library/Application Support/brain-calendar/live/status.json` |
| Restart | `launchctl kickstart -k "gui/$(id -u)/com.brain-calendar.live"` |

Flags: `--sources`, `--allowlist`, `--state-dir`, `--push-url`, `--listen-host`,
`--listen-port` (8867), `--poll-seconds`, `--brain-poll-seconds` (3),
`--reconcile-seconds` (900), `--day-cli`, `--once`.

The state file (`state.json`, mode 0600) holds the sync tokens and the push channels'
secrets. Deleting it is safe: the next start re-reads everything and opens new channels.

### The push callback

Google needs a public HTTPS address with a valid certificate. The receiver listens on
`--listen-host:--listen-port` and accepts only a POST to the path of `--push-url` that
carries:

- an `X-Goog-Channel-ID` the service opened,
- that channel's `X-Goog-Channel-Token` (a random 256-bit secret, compared in constant
  time),
- the `X-Goog-Resource-ID` Google returned for the channel.

Anything else gets a bare 404 and causes no work. An accepted notification only asks for
one read-only sync-token read of that calendar. Channels are opened for 7 days and
renewed with a fresh id and token when under 24 h is left.
