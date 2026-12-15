// The day-store session calendar-axi and the MCP tools share.
//
// One opener, one actor. A write from either entry is the same cal.* key, checked by the
// same entry schema, attributed to the same actor. The actor is the calendar tool, not
// the person, so brain's audit trail does not depend on which entry was used.

import { createBeadsDayStore, execCli } from "../adapters/beads/day-store.js";
import { createBeadsPeriodStore } from "../adapters/beads/period-store.js";
import type { PeriodKind } from "../import/provision.js";
import type { EditDeps } from "./edit.js";

/** The --actor on every write from calendar-axi and from the MCP tools. */
export const CALENDAR_ACTOR = "calendar-axi";

const cliFor = (env: NodeJS.ProcessEnv) => (kind: PeriodKind) =>
  execCli(env[`BRAIN_${kind.toUpperCase()}_CLI`] ?? kind);

/** The stores a read or a write uses. `BRAIN_DAY_CLI` (default `day`) is the day command. */
export const openCalendar = (env: NodeJS.ProcessEnv, zone: string): EditDeps => ({
  days: createBeadsDayStore(execCli(env.BRAIN_DAY_CLI ?? "day"), CALENDAR_ACTOR),
  periods: createBeadsPeriodStore(cliFor(env), CALENDAR_ACTOR),
  zone,
});
