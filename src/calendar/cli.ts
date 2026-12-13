// calendar-axi: the command layer. Parses flags, calls the calendar core, prints TOON
// (or JSON with --json). Each command is one function returning a record to print.

import { encode } from "@toon-format/toon";
import { createBeadsDayStore, DayStoreError, execCli } from "../adapters/beads/day-store.js";
import { createBeadsPeriodStore, PeriodStoreError } from "../adapters/beads/period-store.js";
import type { PeriodKind } from "../import/provision.js";
import { type FlagSpec, type ParsedArgs, parseArgs } from "./args.js";
import { type CalendarProblem, readHome, readProblems, readWindow } from "./core.js";
import { addEntry, changeEntry, type EditDeps } from "./edit.js";
import { badInput, CalendarError, exitCodeOf } from "./errors.js";
import type { FieldInput } from "./fields.js";
import { TOP_HELP, VERSION } from "./help.js";
import { localDate, resolveZone } from "./tz.js";
import { dateOf, windowOf } from "./window.js";

/** The command's name: it is the --actor on every write, so brain's audit trail shows it. */
const ACTOR = "calendar-axi";

const WINDOW_FLAGS: FlagSpec = { values: ["day", "week", "month", "from", "to"], bools: [] };
const NO_FLAGS: FlagSpec = { values: [], bools: [] };
const HOME_HINT = [
  "The home view takes only --tz and --json",
  "To look at a day, week or month run: calendar-axi show --day <date>",
];
const FIELD_FLAGS: FlagSpec = {
  values: ["title", "start", "end", "minutes", "description", "location", "id", "day"],
  bools: ["all-day", "timed"],
};

interface Env {
  readonly env: NodeJS.ProcessEnv;
  readonly now: () => Date;
}

const cliFor = (env: NodeJS.ProcessEnv) => (kind: PeriodKind) =>
  execCli(env[`BRAIN_${kind.toUpperCase()}_CLI`] ?? kind);

const storeOf = (env: NodeJS.ProcessEnv) => {
  const days = createBeadsDayStore(execCli(env.BRAIN_DAY_CLI ?? "day"), ACTOR);
  const periods = createBeadsPeriodStore(cliFor(env), ACTOR);
  return { days, periods };
};

const zoneOf = (args: ParsedArgs, env: NodeJS.ProcessEnv): string =>
  resolveZone({ flag: args.values.get("tz"), sourcesFlag: args.values.get("sources"), env });

const fieldInput = (args: ParsedArgs): FieldInput => {
  const minutes = args.values.get("minutes");
  if (minutes !== undefined && !/^[1-9]\d{0,5}$/.test(minutes)) {
    throw badInput(`--minutes ${minutes} is not a whole number of minutes`);
  }
  if (args.bools.has("all-day") && args.bools.has("timed")) {
    throw badInput("--all-day and --timed contradict each other");
  }
  return {
    title: args.values.get("title"),
    start: args.values.get("start"),
    end: args.values.get("end"),
    minutes: minutes === undefined ? undefined : Number(minutes),
    allDay: args.bools.has("all-day") ? true : args.bools.has("timed") ? false : undefined,
    description: args.values.get("description"),
    location: args.values.get("location"),
  };
};

const windowArgs = (argv: readonly string[]): ParsedArgs => {
  const args = parseArgs(argv, WINDOW_FLAGS);
  if (args.positional.length > 0) {
    throw badInput(
      `unexpected argument ${args.positional[0]}`,
      "Name the window with --day, --week, --month or --from/--to",
    );
  }
  return args;
};

const windowOfArgs = (env: Env, args: ParsedArgs, zone: string) => {
  const g = (n: string) => args.values.get(n);
  return windowOf(
    { day: g("day"), week: g("week"), month: g("month"), from: g("from"), to: g("to") },
    env.now(),
    zone,
  );
};

const show = async (env: Env, argv: readonly string[]) => {
  const args = windowArgs(argv);
  const zone = zoneOf(args, env.env);
  const window = windowOfArgs(env, args, zone);
  const entries = await readWindow(storeOf(env.env).days, window);
  return { tz: zone, from: window.from, to: window.to, entries };
};

/** The fix for a kind, written with the first problem of that kind so it can be run as shown. */
const FIX: Readonly<Record<CalendarProblem["kind"], (p: CalendarProblem) => string>> = {
  invalid: (p) =>
    `invalid: rewrite it whole: calendar-axi change ${p.id} --day ${p.day} --title <t> --start <time> [--end <time>]`,
  bad_key: (p) =>
    `bad_key: this tool cannot address the key; the owner removes it: day update day-${p.day} --unset-metadata cal.${p.id}`,
  duplicate: (p) =>
    `duplicate: the owner keeps one copy and removes the other: day update day-${p.day} --unset-metadata cal.${p.id}`,
};

const problems = async (env: Env, argv: readonly string[]) => {
  const args = windowArgs(argv);
  const scoped = ["day", "week", "month", "from", "to"].some((n) => args.values.has(n));
  const window = scoped ? windowOfArgs(env, args, zoneOf(args, env.env)) : undefined;
  const found = await readProblems(storeOf(env.env).days, window);
  const hints = [...new Set(found.map((p) => p.kind))].map((k) =>
    FIX[k](found.find((p) => p.kind === k) as CalendarProblem),
  );
  return {
    scope: window === undefined ? "every day bead" : `${window.from}..${window.to}`,
    count: found.length,
    problems: found,
    ...(hints.length > 0 ? { hints } : {}),
  };
};

const home = async (env: Env, argv: readonly string[]) => {
  const stray = argv.find((a) =>
    WINDOW_FLAGS.values.some((f) => a === `--${f}` || a.startsWith(`--${f}=`)),
  );
  if (stray !== undefined)
    throw badInput(`${stray.split("=")[0]} needs the show or problems command`, ...HOME_HINT);
  const args = parseArgs(argv, NO_FLAGS);
  if (args.positional.length > 0)
    throw badInput(`unexpected argument ${args.positional[0]}`, ...HOME_HINT);
  const zone = zoneOf(args, env.env);
  const today = localDate(env.now(), zone);
  return {
    tz: zone,
    today,
    entries: await readHome(storeOf(env.env).days, today),
    commands: [
      "calendar-axi show --week today",
      "calendar-axi add --title <t> --start <YYYY-MM-DDTHH:MM> --minutes <n>",
      "calendar-axi change <id> --day <day> --start <time>",
      "calendar-axi problems",
    ],
  };
};

const edit = async (env: Env, argv: readonly string[], kind: "add" | "change") => {
  const args = parseArgs(argv, FIELD_FLAGS);
  const zone = zoneOf(args, env.env);
  const deps: EditDeps = { ...storeOf(env.env), zone };
  const input = fieldInput(args);
  if (kind === "add") {
    if (args.positional.length > 0)
      throw badInput("add takes flags only", "Use --title and --start");
    if (args.values.has("day"))
      throw badInput("add has no --day", "Give --start; the day follows it");
    return addEntry(deps, input, args.values.get("id"));
  }
  const id = args.positional[0] ?? args.values.get("id");
  const day = args.values.get("day");
  if (args.positional.length > 1) {
    throw badInput(`unexpected argument ${args.positional[1]}`, "change takes one entry id");
  }
  if (id === undefined || day === undefined) {
    throw badInput(
      "change needs an entry id and its day",
      "calendar-axi change <id> --day <day> ...",
    );
  }
  return changeEntry(deps, id, dateOf(day, localDate(env.now(), zone), "day"), input);
};

const run = (env: Env, command: string, rest: readonly string[]): Promise<object> => {
  switch (command) {
    case "show":
      return show(env, rest);
    case "problems":
      return problems(env, rest);
    case "add":
    case "change":
      return edit(env, rest, command);
    default:
      throw badInput(`unknown command ${command}`, "Run calendar-axi --help");
  }
};

const render = (record: object, json: boolean): string =>
  json ? JSON.stringify(record, null, 2) : encode(record);

const failure = (error: unknown): { record: object; code: number } => {
  if (error instanceof CalendarError) {
    return {
      record: { error: { code: error.code, message: error.message }, hints: error.hints },
      code: exitCodeOf(error),
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const store = error instanceof DayStoreError || error instanceof PeriodStoreError;
  return {
    record: {
      error: { code: store ? "STORE_ERROR" : "UNKNOWN", message },
      hints: store
        ? [
            "Check the day store CLI works: run `day list -n 1` (and `month`, `quarter`, `year` for a new day)",
          ]
        : [],
    },
    code: 1,
  };
};

interface Outcome {
  readonly stdout: string;
  readonly exitCode: number;
}

export const main = async (argv: readonly string[], env: Env): Promise<Outcome> => {
  const json = argv.includes("--json");
  if (argv[0] === "--help" || argv[0] === "-h") return { stdout: TOP_HELP, exitCode: 0 };
  if (argv[0] === "--version" || argv[0] === "-v") return { stdout: `${VERSION}\n`, exitCode: 0 };
  try {
    const first = argv[0];
    const named = first !== undefined && !first.startsWith("--");
    const record = named ? await run(env, first, argv.slice(1)) : await home(env, argv);
    return { stdout: `${render(record, json)}\n`, exitCode: 0 };
  } catch (error) {
    const { record, code } = failure(error);
    return { stdout: `${render(record, json)}\n`, exitCode: code };
  }
};
