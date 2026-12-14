import { describe, expect, it } from "vitest";
import { PASSTHROUGH_ENV, serverEnv } from "./call-env.js";

describe("serverEnv", () => {
  it("passes the day-store command names and the zone inputs through", () => {
    const env = serverEnv({
      BRAIN_DAY_CLI: "/tmp/day",
      BRAIN_MONTH_CLI: "/tmp/month",
      TZ: "America/Los_Angeles",
      CALENDAR_IMPORT_SOURCES: "/tmp/sources.json",
    });
    expect(env).toEqual({
      BRAIN_DAY_CLI: "/tmp/day",
      BRAIN_MONTH_CLI: "/tmp/month",
      TZ: "America/Los_Angeles",
      CALENDAR_IMPORT_SOURCES: "/tmp/sources.json",
    });
  });

  it("leaves out secrets, the Dolt names, and every name it was not told about", () => {
    const env = serverEnv({
      GOG_KEYRING_PASSWORD: "hunter2",
      GOG_KEYRING_BACKEND: "file",
      GOG_ACCESS_TOKEN: "token",
      GOG_ACCOUNT: "someone@example.com",
      GOG_BIN: "/opt/bin/gog",
      GITHUB_TOKEN: "ghp_x",
      PATH: "/usr/bin",
      CALENDAR_DB_NAME: "scratch",
      CALENDAR_DB_PASSWORD: "secret",
      BRAIN_DAY_CLI: "/tmp/day",
    });
    expect(Object.keys(env)).toEqual(["BRAIN_DAY_CLI"]);
  });

  it("drops names that are unset or empty so the server defaults still apply", () => {
    const env = serverEnv({ BRAIN_DAY_CLI: "", TZ: undefined });
    expect(env).toEqual({});
  });

  it("never lists a keyring or token variable", () => {
    for (const name of PASSTHROUGH_ENV) expect(name).not.toMatch(/KEYRING|TOKEN|SECRET|PASSWORD/);
  });
});
