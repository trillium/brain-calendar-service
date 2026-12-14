// The environment mcp:call hands to the server it spawns.
//
// The MCP SDK gives a child process only a small default environment, so a
// BRAIN_*_CLI override set on the mcp:call command line never reached the
// server and it quietly used the default `day` command. The names below are
// passed through, and nothing else: the gog keyring variables stay out of the
// child, as do tokens and every other secret in the caller's environment.

export const PASSTHROUGH_ENV = [
  "BRAIN_DAY_CLI",
  "BRAIN_MONTH_CLI",
  "BRAIN_QUARTER_CLI",
  "BRAIN_YEAR_CLI",
  "CALENDAR_IMPORT_SOURCES",
  "TZ",
] as const;

export const serverEnv = (source: NodeJS.ProcessEnv): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const name of PASSTHROUGH_ENV) {
    const value = source[name];
    if (value !== undefined && value !== "") env[name] = value;
  }
  return env;
};
