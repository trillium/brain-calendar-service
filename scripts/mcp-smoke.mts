#!/usr/bin/env tsx
// mcp:smoke - a REAL stdio handshake against a real child process.
//
//   initialize -> tools/list -> one read tool -> one write tool
//   -> assert the write is visible through the read tool
//
// The child is pointed at a throwaway day store through BRAIN_DAY_CLI. The real
// `day` command is not run, and Dolt is not opened.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { makeStore } from "../src/calendar/fakes.test-helpers.ts";

const store = makeStore();
const transport = new StdioClientTransport({
  command: "npx",
  args: ["tsx", "src/mcp/entry.ts"],
  cwd: process.cwd(),
  env: { ...(store.env as Record<string, string>), TZ: "UTC" },
});
const client = new Client({ name: "mcp-smoke", version: "0.0.0" });
await client.connect(transport);

const failures: string[] = [];
const wanted = ["calendar_read", "calendar_problems", "calendar_add", "calendar_change"];
const retired = ["query_period", "propose_day", "move_commitment", "calendar_remove"];

const init = client.getServerVersion();
if (!init?.name) failures.push("initialize did not return a server name");

const names = (await client.listTools()).tools.map((tool) => tool.name);
for (const required of wanted) {
  if (!names.includes(required)) failures.push(`tools/list is missing ${required}`);
}
for (const gone of retired) {
  if (names.includes(gone)) failures.push(`tools/list still has ${gone}`);
}

const parse = (result: unknown): Record<string, unknown> => {
  const content = (result as { content?: { text?: string }[] }).content ?? [];
  return JSON.parse(content[0]?.text ?? "{}") as Record<string, unknown>;
};

const before = parse(
  await client.callTool({
    name: "calendar_read",
    arguments: { day: "2026-12-13", tz: "UTC" },
  }),
);
if (!Array.isArray(before.entries) || before.entries.length !== 0) {
  failures.push("read tool did not start empty");
}

const added = parse(
  await client.callTool({
    name: "calendar_add",
    arguments: {
      tz: "UTC",
      id: "standup",
      title: "Standup",
      start: "2026-12-13T09:00:00Z",
      minutes: 15,
    },
  }),
);
if (added.result !== "created" || added.id !== "standup") {
  failures.push(`write tool did not create standup: ${JSON.stringify(added)}`);
}

const after = parse(
  await client.callTool({
    name: "calendar_read",
    arguments: { day: "2026-12-13", tz: "UTC" },
  }),
);
const titles = ((after.entries ?? []) as { title?: string }[]).map((entry) => entry.title);
if (titles.length !== 1 || titles[0] !== "Standup") {
  failures.push(`read-after-write did not see Standup: ${JSON.stringify(titles)}`);
}

const moved = parse(
  await client.callTool({
    name: "calendar_change",
    arguments: { id: "standup", day: "2026-12-13", tz: "UTC", start: "2026-12-14T09:00:00Z" },
  }),
);
if (moved.result !== "moved" || moved.day !== "2026-12-14") {
  failures.push(`change did not move the entry: ${JSON.stringify(moved)}`);
}
const held = store.beads()["day-2026-12-14"]?.metadata["cal.standup"];
if (held === undefined || !held.includes("Standup")) {
  failures.push("the day store does not hold the moved entry");
}
if (store.beads()["day-2026-12-13"]?.metadata["cal.standup"] !== undefined) {
  failures.push("the old day still holds the entry");
}

const refused = await client.callTool({
  name: "calendar_add",
  arguments: { id: "nope", tz: "UTC", title: "Nope", start: "2026-12-13T09:00:00Z", duration: 45 },
});
const refusedRecord = parse(refused);
const refusedError = refusedRecord.error as { code?: string; message?: string } | undefined;
if (refused.isError !== true || refusedError?.code !== "VALIDATION_ERROR") {
  failures.push(`unknown argument was not refused: ${JSON.stringify(refusedRecord)}`);
}
if (store.beads()["day-2026-12-13"]?.metadata["cal.nope"] !== undefined) {
  failures.push("an unknown argument wrote an entry");
}

await client.close();

console.log("mcp:smoke");
console.log(`  server: ${init?.name}`);
console.log(`  tools: ${names.length}`);
for (const failure of failures) console.error(`  FAIL ${failure}`);
if (failures.length > 0) {
  console.error("\nmcp:smoke FAILED");
  process.exit(1);
}
console.log(
  "mcp:smoke PASSED: initialize, tools/list, a read tool, a write tool, and a read-after-write over real stdio",
);
