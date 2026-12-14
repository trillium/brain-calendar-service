#!/usr/bin/env tsx
// The stdio entry point. An MCP client spawns this. It is the composition root:
// the only place this process joins the calendar core to the day command
// (BRAIN_DAY_CLI, default "day"). It does not open Dolt.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { openCalendar } from "../calendar/session.js";
import { buildServer } from "./server.js";

async function main(): Promise<void> {
  const env = process.env;
  const { server } = buildServer({
    env,
    now: () => new Date(),
    open: (zone) => openCalendar(env, zone),
  });
  await server.connect(new StdioServerTransport());
}

void main();
