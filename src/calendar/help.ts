export const VERSION = "0.1.0";

export const TOP_HELP = `usage: calendar-axi <command> [flags]
commands[5]:
  show, problems, add, change, (no command: home view)
output:
  Default TOON reports compact agent-ergonomic state. Pass --json for structured JSON output.
  Errors carry a code and hints; exit 2 is bad input, 3 is no such entry, 1 is a store or config failure.
verbs:
  show: List entries for a day, week, month or from-to window; gcal.* rows are read only
  problems: List invalid cal.* entries and ids held on two days
  add: Add an entry (cal.<id>) on its start day; mints the id unless --id is given; a repeat of the same entry answers unchanged
  change: Edit an entry by id and the day it is on; moving the start keeps its length
flags[16]:
  --day <date>, --week <date>, --month <YYYY-MM>, --from <date>, --to <date>,
  --title <text>, --start <time>, --end <time>, --minutes <n>, --all-day, --timed,
  --description <text>, --location <text>, --id <id>, --tz <zone>, --json
examples:
  calendar-axi
  calendar-axi show --week today
  calendar-axi show --from 2026-12-01 --to 2026-12-14
  calendar-axi add --title Dentist --start 2026-12-05T15:00 --minutes 45
  calendar-axi add --title Holiday --all-day --start 2026-12-24 --end 2026-12-26
  calendar-axi change c1a2b3 --day 2026-12-05 --start 2026-12-05T16:30
  calendar-axi problems
notes:
  --day, --week, --from, --to and change's --day take YYYY-MM-DD, today, tomorrow or yesterday.
  --month takes YYYY-MM. Times (--start, --end) are YYYY-MM-DDTHH:MM in the working zone, or
  RFC 3339 with an offset; all-day entries take dates.
  Zone: --tz, else the live sync's sources file, else this Mac's zone.
  All-day --end is exclusive, as in Google: a one-day entry on the 5th ends on the 6th.
  Writes go to the brain day store (BRAIN_DAY_CLI, default "day") and reach Google through the
  live sync; this tool never calls Google.
`;
