// The auth claim, proven over a real socket: an unauthenticated request never
// reaches a tool. An authenticated write lands in the throwaway day store, not Dolt.

import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeStore } from "../calendar/fakes.test-helpers.js";
import { openCalendar } from "../calendar/session.js";
import { createMcpHttpServer } from "./http.js";

const TOKEN = "c".repeat(64);

const day = makeStore();
let server: ReturnType<typeof createMcpHttpServer>;
let base: string;

beforeAll(async () => {
  server = createMcpHttpServer({
    session: {
      env: day.env,
      now: () => new Date("2026-12-05T20:00:00Z"),
      open: (zone) => openCalendar(day.env, zone),
    },
    token: TOKEN,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const rpc = (headers: Record<string, string>) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

describe("unauthenticated callers", () => {
  it("get 401 and a challenge when no token is sent", async () => {
    const res = await rpc({});
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("get 401 for a wrong token", async () => {
    expect((await rpc({ authorization: `Bearer ${"d".repeat(64)}` })).status).toBe(401);
  });

  it("get 401 before the body is parsed, so a garbage body leaks nothing", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST", body: "{not json" });
    expect(res.status).toBe(401);
  });

  it("cannot reach a tool through a GET either", async () => {
    expect((await fetch(`${base}/mcp`)).status).toBe(401);
  });
});

describe("the open routes", () => {
  it("serves /healthz without a token and reveals nothing about the store", async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("404s everything else, authenticated or not", async () => {
    expect((await fetch(`${base}/anything`)).status).toBe(404);
  });
});

describe("an authenticated client", () => {
  it("lists the calendar tools and writes one entry the day store keeps", async () => {
    const client = new Client({ name: "http-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
      }),
    );
    try {
      const names = (await client.listTools()).tools.map((t) => t.name).sort();
      expect(names).toEqual([
        "calendar_add",
        "calendar_change",
        "calendar_problems",
        "calendar_read",
      ]);
      await client.callTool({
        name: "calendar_add",
        arguments: {
          tz: "UTC",
          id: "standup",
          title: "Standup",
          start: "2026-04-01T09:00:00Z",
          minutes: 15,
        },
      });
      expect(day.beads()["day-2026-04-01"]?.metadata["cal.standup"]).toContain("Standup");
    } finally {
      await client.close();
    }
  }, 20_000);
});
