// A refusal reaches an MCP client as the same record calendar-axi --json prints.
// Source: the approved rebuild, MCP and the CLI never disagree.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { brainEntry, dayBead, makeStore } from "../calendar/fakes.test-helpers.js";
import { openCalendar } from "../calendar/session.js";
import { buildServer } from "./server.js";

const NOW = new Date("2026-12-05T20:00:00Z");
const TZ = "America/Los_Angeles";

const textOf = (result: unknown): unknown => {
  const content = (result as { content?: { text?: string }[] }).content ?? [];
  return JSON.parse(content[0]?.text ?? "{}");
};

const clientFor = async (env: NodeJS.ProcessEnv) => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const { server } = buildServer({
    env,
    now: () => NOW,
    open: (zone) => openCalendar(env, zone),
  });
  await server.connect(serverTransport);
  const client = new Client({ name: "refusal-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
};

describe("a refusal through the server", () => {
  it("refuses an unknown argument with the command's record and writes nothing", async () => {
    const { env, run, writes } = makeStore();
    const cli = await run(
      "add",
      "--title",
      "Run",
      "--start",
      "2026-12-13T07:00",
      "--duration",
      "45",
      "--tz",
      TZ,
      "--json",
    );
    const client = await clientFor(env);
    try {
      const listed = (await client.listTools()).tools.find((tool) => tool.name === "calendar_add");
      expect(listed?.inputSchema.properties).toHaveProperty("title");
      const result = await client.callTool({
        name: "calendar_add",
        arguments: { tz: TZ, title: "Run", start: "2026-12-13T07:00", duration: 45 },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toEqual(cli.data);
      expect(cli.data).toEqual({
        error: { code: "VALIDATION_ERROR", message: "unknown flag --duration" },
        hints: ["Run calendar-axi --help to see the flags"],
      });
    } finally {
      await client.close();
    }
    expect(writes()).toHaveLength(0);
  });

  it("returns the same two-window refusal the command prints", async () => {
    const { env, run, writes } = makeStore();
    const cli = await run(
      "show",
      "--day",
      "2026-12-13",
      "--week",
      "2026-12-13",
      "--tz",
      TZ,
      "--json",
    );
    const client = await clientFor(env);
    try {
      const result = await client.callTool({
        name: "calendar_read",
        arguments: { day: "2026-12-13", week: "2026-12-13", tz: TZ },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toEqual(cli.data);
    } finally {
      await client.close();
    }
    expect(writes()).toHaveLength(0);
  });

  it("returns the same ID_EXISTS record and leaves the entry", async () => {
    const { env, run, beads } = makeStore([
      dayBead("2026-12-13", {
        "cal.dentist": brainEntry(
          "Dentist",
          "2026-12-13T15:00:00-08:00",
          "2026-12-13T16:00:00-08:00",
        ),
      }),
    ]);
    const before = beads()["day-2026-12-13"]?.metadata["cal.dentist"];
    const cli = await run(
      "add",
      "--id",
      "dentist",
      "--title",
      "Other",
      "--start",
      "2026-12-13T09:00",
      "--tz",
      TZ,
      "--json",
    );
    const client = await clientFor(env);
    try {
      const result = await client.callTool({
        name: "calendar_add",
        arguments: { tz: TZ, id: "dentist", title: "Other", start: "2026-12-13T09:00" },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toEqual(cli.data);
    } finally {
      await client.close();
    }
    expect(beads()["day-2026-12-13"]?.metadata["cal.dentist"]).toBe(before);
  });

  it("returns the same problems record, including the fix hint", async () => {
    const { env, run } = makeStore([dayBead("2026-12-13", { "cal.broken": "not json" })]);
    const cli = await run("problems", "--day", "2026-12-13", "--tz", TZ, "--json");
    const client = await clientFor(env);
    try {
      const result = await client.callTool({
        name: "calendar_problems",
        arguments: { day: "2026-12-13", tz: TZ },
      });
      expect(result.isError).toBe(false);
      expect(textOf(result)).toEqual(cli.data);
      expect(cli.data).toMatchObject({
        count: 1,
        hints: [
          "invalid: rewrite it whole: calendar-axi change broken --day 2026-12-13 " +
            "--title <t> --start <time> [--end <time>]",
        ],
      });
    } finally {
      await client.close();
    }
  });
});
