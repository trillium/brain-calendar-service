// The MCP server. Tools call the calendar core; this module wires nothing itself.
// The session is injected, so a server cannot quietly open the real day store.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { reportedFailure } from "../calendar/cli.js";
import { type CalendarSession, dispatch, TOOLS } from "./tools.js";

export const buildServer = (session: CalendarSession) => {
  const server = new McpServer({ name: "brain-calendar-service", version: "0.0.0" });

  for (const tool of TOOLS) {
    // The four-argument form is the one that binds arguments; see tools.ts.
    // objectFromShape strips unknown keys before the handler, so a typo would
    // become a half-made write. A passthrough schema still publishes the known
    // properties and delivers the typo, which dispatch refuses.
    const registered = server.tool(
      tool.name,
      tool.description,
      tool.schema.shape,
      async (args: unknown) => {
        try {
          return answer(await dispatch(session, tool.name, args));
        } catch (error) {
          return answer(reportedFailure(error).record, true);
        }
      },
    );
    registered.inputSchema = tool.schema.passthrough();
  }

  return { server, toolNames: TOOLS.map((tool) => tool.name) };
};

const answer = (value: unknown, isError = false) => ({
  isError,
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
