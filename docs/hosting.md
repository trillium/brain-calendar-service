# Always-on hosting (a launchd service on an always-on Mac)

Design and runbook for keeping the service up on one Mac that stays on. Nothing here
runs in the cloud. Of these jobs, only the live sync job (`com.brain-calendar.live`, see
below) is installed on a real host. The Dolt, MCP and `sync:once` plists are generated
and linted (`plutil -lint`), and the wrapper that sources gog's env file was run, but
their install steps below are **not yet executed**. See `docs/live-punch-list.md` for what
is verified and what still needs the owner.

## Shape

```mermaid
flowchart LR
  subgraph host["always-on Mac (one user, LaunchAgents)"]
    dolt["dolt sql-server\n127.0.0.1:3399\nKeepAlive"]
    mcp["pnpm run mcp:http\n127.0.0.1:3398\nKeepAlive, bearer token"]
    sync["pnpm run sync:once --calendar N\nevery 300 s, one job per calendar"]
    gog["gog CLI\n(owns Google OAuth)"]
    mcp -->|reads and writes day beads| daycli["day command"]
    sync -->|reads and writes| dolt
    sync -->|all calendar I/O| gog
  end
  client["voice assistant / MCP client"] -->|"HTTPS via tunnel, Authorization: Bearer"| mcp
  gog -->|Calendar API| google[("Google Calendar")]
```

- **The tools never touch Google.** The live sync does, through gog. The MCP job does not use Dolt.
- **One Dolt server per service**, on its own port and data directory. This is not the
  fleet-shared Dolt on 3307; migrating the fleet server is a human-paused action in
  `AGENTS.md`.
- **LaunchAgents, not LaunchDaemons**, in the owner's login session. gog keeps its
  tokens in a file keyring on this setup (the macOS keychain is locked for unattended
  use), and a daemon would not see the owner's home directory configuration.
- **Sync is interval-scheduled, not a long-running loop.** Each run is one
  `sync:once`, which already holds the cursor on a partial failure and exits non-zero.
  A run that overlaps the next is skipped by launchd, which will not start a job
  that is still running.

## Prerequisites on the host

| Need | Check |
|---|---|
| node, pnpm | `node --version && pnpm --version` |
| dolt | `dolt version`, and an identity: `dolt config --global --add user.name "brain-calendar" && dolt config --global --add user.email "brain-calendar@localhost"` |
| gog signed in to the account | `gog auth list --check`. **A one-time browser consent by the owner**; see below. |
| gog's keyring variables | `~/.config/gog/env` exporting `GOG_KEYRING_BACKEND` and `GOG_KEYRING_PASSWORD` (mode 600) |
| a checkout of this repo | `git clone https://github.com/trillium/brain-calendar-service.git` then `pnpm install --frozen-lockfile` |
| the Mac does not sleep | System Settings > Energy, or `sudo pmset -a sleep 0` (owner's call) |

No new OAuth client or Google account is created: gog already holds the Google
credentials. If the always-on Mac is not the machine gog was authorised on, gog must
be authorised there once (`gog auth add <address>`, a browser flow only the owner can
complete) unless the existing credentials can be made available to gog on that host.

## Install

Pick the values once.

```sh
export REPO=~/brain-calendar-service
export ACCOUNT=you@example.com
mkdir -p ~/Library/Logs/brain-calendar "$HOME/Library/Application Support/brain-calendar/dolt"
umask 077 && mkdir -p ~/.config/brain-calendar \
  && openssl rand -hex 32 > ~/.config/brain-calendar/mcp-token
```

Generate the plists. The default is **read-only**: sync jobs run `sync:once --dry-run`.

```sh
cd "$REPO"
pnpm run launchd:gen --out ~/brain-calendar-launchd --account "$ACCOUNT" \
  --token-file ~/.config/brain-calendar/mcp-token --calendar <registered calendar id>
for f in ~/brain-calendar-launchd/*.plist; do plutil -lint "$f"; done
```

`launchd:gen` flags: `--out` and `--account` and `--token-file` are required; `--calendar`
repeats (one sync job each); `--repo`, `--bin-dir` (repeats; where node, pnpm, dolt and
gog live), `--dolt-data-dir`, `--dolt-port` (3399), `--mcp-port` (3398), `--gog-env-file`,
`--log-dir`, `--interval` (300, minimum 60), `--label-prefix` (`com.brain-calendar`), and
`--live`.

Install Dolt before the sync jobs, because those jobs use it. The MCP job does not: it can start with only the day command on `PATH` and the token file.

```sh
cp ~/brain-calendar-launchd/com.brain-calendar.dolt.plist ~/Library/LaunchAgents/
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.brain-calendar.dolt.plist
CALENDAR_DB_PORT=3399 pnpm run db:migrate && CALENDAR_DB_PORT=3399 pnpm run db:verify
cp ~/brain-calendar-launchd/com.brain-calendar.mcp.plist ~/Library/LaunchAgents/
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.brain-calendar.mcp.plist
curl -s localhost:3398/healthz      # {"ok":true}
```

Register each calendar before its sync job exists (the live path refuses an unregistered
one), then install its job:

```sh
CALENDAR_DB_PORT=3399 pnpm run calendar:register --remote-id <google calendar id> --name <label>
cp ~/brain-calendar-launchd/com.brain-calendar.sync.<n>.plist ~/Library/LaunchAgents/
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.brain-calendar.sync.<n>.plist
```

## Going live (writes to a calendar)

Dry-run sync jobs only read and plan. Letting a job write to a calendar is the same
decision as `docs/running-by-hand.md` step 6 and the write allowlist: only for a
calendar the owner has named. When that is decided, put its remote id in
`~/.config/brain-calendar/write-allowlist.json` (format in `docs/calendar-import.md`),
regenerate with `--live`, replace the plist, and `launchctl bootout` then `bootstrap` the
job. A live job for a calendar that is not on the allowlist writes nothing: its first push
is refused with a policy failure. Run the soak run first.

## The live two-way sync job

`--import-sources <file>` adds `<label-prefix>.live`. launchd keeps it alive. It sources
gog's env file and runs `scripts/calendar-live.mts --sources <file>` (the `calendar:live`
script), the two-way sync described in `docs/live-sync.md`. It starts node itself
(`node --import tsx`), not `pnpm run`: pnpm 12 takes a lock shared by all of the user's
pnpm commands each time it starts in a project that pins its pnpm version. A job started
through it waits whenever another pnpm holds that lock, up to 5 minutes a start, and
takes the lock itself on every run.

It needs no Dolt, no MCP job and no token, so it can be installed on its own.
`--bin-dir` must include the directory holding the brain store wrappers (`day`, `month`,
`quarter`, `year`) as well as node and gog.

| Flag | What it does |
|---|---|
| `--allowlist <file>` | the write allowlist it pushes under |
| `--poll-seconds <n>` | how often each calendar is read by its sync token (default 15) |

The job polls each calendar by its sync token. It needs no public address and no
Funnel, opens no port, and does not use Google push notifications (`docs/live-sync.md`).

It replaced the 15-minute `<label-prefix>.import` job. Unload that job once this one is
running.

```sh
cp ~/brain-calendar-launchd/com.brain-calendar.live.plist ~/Library/LaunchAgents/
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.brain-calendar.live.plist
tail ~/Library/Logs/brain-calendar/live.out.log
launchctl bootout "gui/$(id -u)/com.brain-calendar.import"   # the old interval import
```

## Operate

| Task | Command |
|---|---|
| Is it loaded and running | `launchctl print "gui/$(id -u)/com.brain-calendar.mcp" \| head` |
| Logs | `~/Library/Logs/brain-calendar/{dolt,mcp,sync-<n>}.{out,err}.log` |
| Restart one | `launchctl kickstart -k "gui/$(id -u)/com.brain-calendar.mcp"` |
| Stop and remove one | `launchctl bootout "gui/$(id -u)/com.brain-calendar.sync.<n>"` then delete its plist |
| Rotate the MCP token | write a new `mcp-token`, then `kickstart -k` the mcp job |

## Reaching it from elsewhere

The MCP server binds loopback and speaks plain HTTP; the bearer token authenticates but
does not encrypt (see `docs/mcp-auth.md`). A client on another machine needs a tunnel or
reverse proxy that terminates TLS and forwards to `127.0.0.1:3398`. Choosing and
running that is an owner decision, not something this repo configures.

## Alerting on the live sync

`--import-sources` also adds `<label-prefix>.live-watch`, an interval job (`--watch-seconds`,
default 300) that runs `scripts/live-watch.mts` (the `live:watch` script) with node, like
the live job. It is a separate job because a dead or hung sync cannot report itself. It
reads `live/status.json` and alerts when:

- the status file is missing, unreadable, or not rewritten for 5 minutes (stopped or hung);
- the full reconcile has not succeeded for 40 minutes (it runs every 15);
- a polled step (brain, or one Google calendar) has not succeeded for 10 minutes.

Single failed steps are not alerts: the sync retries them itself (about 50 a day on mini0,
mostly TLS timeouts, all recovered), so health is judged by how long since each step last
succeeded. One alert is sent when a problem appears, a reminder every 2 hours
(`--repeat-minutes`) while it lasts, and one message when everything passes again. Alerts
are also appended to `live/alerts.log`.

**Delivery is a command you choose.** `--alert-command /abs/path` (to `launchd:gen`) runs
that executable as `<cmd> <subject> <body>`; point it at a script that posts to a webhook,
sends mail or pushes to a phone. Without one the job raises a macOS notification, which
only helps if someone is looking at that Mac. If the command fails the job exits 1 and
sends the alert again on its next run. The repo ships no command and holds no webhook
address or token: that is the owner's choice and secret.

## Known gaps

- **Live sync rounds append to `evidence/soak/report.json` inside the checkout**, so a
  host checkout that syncs live will show a modified tracked file. Do not `git pull` over it
  without stashing or committing it, or keep the host checkout on a branch that expects it.
- **No backup of the Dolt data directory** is configured. The history is the audit trail;
  a `dolt backup` or a periodic copy of the data directory is a decision for the owner.
- **Alerting covers the live sync only.** The `live-watch` job (below) alerts on a stopped
  or stuck live sync. The Dolt and MCP jobs and the interval `sync:once` jobs have none: a
  failure lands in their `.err.log`.
- **No auto-update.** Deploying a new version is `git pull`, `pnpm install --frozen-lockfile`,
  `db:migrate`, then `kickstart -k` the jobs.

## Checked by

`src/hosting/launchd.test.ts`: the job set, the read-only default, that no secret appears
in a plist, loopback binding, argv[0] resolution, that the live sync and its watcher start
node and never pnpm, scheduling, input validation, XML escaping, a run of the watcher's
generated command with only its plist's arguments, environment and directory, and
`plutil -lint` on every generated plist (macOS only).
