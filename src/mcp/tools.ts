// The MCP tool surface. It calls the calendar core, never a provider and never Dolt.
//
// calendar-axi and these tools share showReport, problemsReport, addEntry and changeEntry,
// so a read or a write cannot disagree with the command. Writes are the edit set only:
// add, change and move. Cancelling stays in the Google app, so there is no remove tool.
//
// Every input is validated with Zod at the boundary. The core then applies the same
// checks the command applies, and a refusal is the same record the command prints.

import { z } from "zod";
import { problemsReport, readProblems, showReport } from "../calendar/core.js";
import { addEntry, changeEntry, type EditDeps } from "../calendar/edit.js";
import { badInput } from "../calendar/errors.js";
import type { FieldInput } from "../calendar/fields.js";
import { localDate, resolveZone } from "../calendar/tz.js";
import { dateOf, type Window, windowOf } from "../calendar/window.js";

export interface CalendarSession {
  readonly env: NodeJS.ProcessEnv;
  now(): Date;
  open(zone: string): EditDeps;
}

const text = z.string().min(1).optional();

const WindowInput = z.object({
  tz: text,
  day: text,
  week: text,
  month: text,
  from: text,
  to: text,
});

const Fields = z.object({
  tz: text,
  title: text,
  start: text,
  end: text,
  minutes: z.number().int().positive().optional(),
  allDay: z.boolean().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  id: text,
  day: text,
});

type WindowArgs = z.infer<typeof WindowInput>;
type FieldArgs = z.infer<typeof Fields>;

const zoneOf = (session: CalendarSession, tz: string | undefined): string =>
  resolveZone({ flag: tz, sourcesFlag: undefined, env: session.env });

const windowOfArgs = (session: CalendarSession, input: WindowArgs, zone: string): Window =>
  windowOf(
    { day: input.day, week: input.week, month: input.month, from: input.from, to: input.to },
    session.now(),
    zone,
  );

const fieldsOf = (input: FieldArgs): FieldInput => {
  if (input.minutes !== undefined && input.minutes > 999_999) {
    throw badInput(`--minutes ${input.minutes} is not a whole number of minutes`);
  }
  return {
    title: input.title,
    start: input.start,
    end: input.end,
    minutes: input.minutes,
    allDay: input.allDay,
    description: input.description,
    location: input.location,
  };
};

const calendarRead = async (session: CalendarSession, input: WindowArgs) => {
  const zone = zoneOf(session, input.tz);
  return showReport(session.open(zone).days, windowOfArgs(session, input, zone), zone);
};

const calendarProblems = async (session: CalendarSession, input: WindowArgs) => {
  const scoped = [input.day, input.week, input.month, input.from, input.to].some(
    (value) => value !== undefined,
  );
  // Same as the command: an unscoped call must not read the sources file.
  const zone = scoped ? zoneOf(session, input.tz) : "UTC";
  const window = scoped ? windowOfArgs(session, input, zone) : undefined;
  return problemsReport(await readProblems(session.open(zone).days, window), window);
};

const calendarAdd = async (session: CalendarSession, input: FieldArgs) => {
  if (input.day !== undefined) {
    throw badInput("add has no --day", "Give --start; the day follows it");
  }
  const zone = zoneOf(session, input.tz);
  return addEntry(session.open(zone), fieldsOf(input), input.id);
};

const calendarChange = async (session: CalendarSession, input: FieldArgs) => {
  if (input.id === undefined || input.day === undefined) {
    throw badInput(
      "change needs an entry id and its day",
      "calendar-axi change <id> --day <day> ...",
    );
  }
  const zone = zoneOf(session, input.tz);
  const day = dateOf(input.day, localDate(session.now(), zone), "day");
  return changeEntry(session.open(zone), input.id, day, fieldsOf(input));
};

export const TOOLS = [
  {
    name: "calendar_read",
    description:
      "List entries for a day, week, month or from-to window. Imported rows are read only.",
    schema: WindowInput,
    run: calendarRead,
  },
  {
    name: "calendar_problems",
    description: "List invalid cal.* entries and ids held on two days.",
    schema: WindowInput,
    run: calendarProblems,
  },
  {
    name: "calendar_add",
    description: "Add an entry (cal.<id>) on its start day. Omitting id mints one.",
    schema: Fields,
    run: calendarAdd,
  },
  {
    name: "calendar_change",
    description: "Edit an entry by id and the day it is on. Moving the start keeps its length.",
    schema: Fields.extend({ id: z.string().min(1), day: z.string().min(1) }),
    run: calendarChange,
  },
] as const;

/**
 * Registration form matters and the obvious choice is wrong. With
 * @modelcontextprotocol/sdk 1.32.1, verified with a real argument-bearing tool
 * call at both Zod 4.6.5 and Zod 3.25.76:
 *
 *   tool(name, description, zodRawShape, cb)  WORKS. Schema published, arguments
 *                                             validated, handler gets an object.
 *   tool(name, description, cb)               handler receives nothing.
 *   registerTool(name, {description, inputSchema: shape}, cb)
 *                                             schema silently published as
 *     {"type":"object","properties":{}} and the handler receives nothing.
 *
 * The registerTool form type-checks, reads like the documented modern API, and
 * accepts ZERO arguments. A handshake smoke test therefore passes while every
 * real tool call fails - the exact shape of "an exit code is not evidence".
 */
export const dispatch = async (
  session: CalendarSession,
  name: string,
  args: unknown,
): Promise<unknown> => {
  const tool = TOOLS.find((item) => item.name === name);
  if (!tool) {
    throw new Error(
      `Unknown tool "${name}". The surface is fixed; this is a bug, not a user error.`,
    );
  }
  const input = tool.schema.parse(args);
  return tool.run(session, input);
};
