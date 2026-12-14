// Flag parsing for calendar-axi. Anything unknown or unfinished is bad input (exit 2)
// rather than silently ignored, so an agent's typo never becomes a half-made write.

import { badInput } from "./errors.js";

export interface FlagSpec {
  /** Flags that take a value. */
  readonly values: readonly string[];
  /** Flags that stand alone. */
  readonly bools: readonly string[];
}

export interface ParsedArgs {
  readonly positional: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly bools: ReadonlySet<string>;
}

const COMMON: FlagSpec = { values: ["tz", "sources"], bools: ["json"] };

const known = (spec: FlagSpec, name: string): "value" | "bool" | undefined => {
  if (spec.values.includes(name) || COMMON.values.includes(name)) return "value";
  if (spec.bools.includes(name) || COMMON.bools.includes(name)) return "bool";
  return undefined;
};

export const parseArgs = (argv: readonly string[], spec: FlagSpec): ParsedArgs => {
  const positional: string[] = [];
  const values = new Map<string, string>();
  const bools = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = arg.slice(2, eq < 0 ? undefined : eq);
    const kind = known(spec, name);
    if (kind === undefined) {
      throw badInput(`unknown flag --${name}`, "Run calendar-axi --help to see the flags");
    }
    if (kind === "bool") {
      bools.add(name);
      continue;
    }
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined) throw badInput(`--${name} needs a value`, `Pass --${name} <value>`);
    values.set(name, value);
  }
  return { positional, values, bools };
};
