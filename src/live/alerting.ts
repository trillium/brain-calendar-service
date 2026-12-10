// Turning a health reading into at most one message per change: an alert when a problem
// appears (and again every `repeatMs` while it lasts), and one recovery message when all
// problems clear. Pure: the caller keeps `AlertState` on disk and sends what this returns.

import type { Problem } from "./health.js";

interface AlertState {
  /** Problem key to the ISO time it was last announced. */
  readonly announced: Readonly<Record<string, string>>;
}

export const EMPTY_ALERT_STATE: AlertState = { announced: {} };

export interface Message {
  readonly subject: string;
  readonly body: string;
}

interface Decision {
  readonly next: AlertState;
  readonly messages: Message[];
}

export const decideAlerts = (
  state: AlertState,
  problems: readonly Problem[],
  now: Date,
  repeatMs: number,
  host: string,
): Decision => {
  const keys = new Set(problems.map((p) => p.key));
  const due = problems.filter((p) => {
    const at = state.announced[p.key];
    return at === undefined || now.getTime() - Date.parse(at) >= repeatMs;
  });
  const messages: Message[] = [];
  if (due.length > 0) {
    messages.push({
      subject: `Brain calendar live sync needs attention (${host})`,
      body: problems.map((p) => `- ${p.message}`).join("\n"),
    });
  }
  const hadProblems = Object.keys(state.announced).length > 0;
  if (hadProblems && problems.length === 0) {
    messages.push({
      subject: `Brain calendar live sync recovered (${host})`,
      body: "Every check passes again.",
    });
  }
  const announced: Record<string, string> = {};
  for (const [key, at] of Object.entries(state.announced)) if (keys.has(key)) announced[key] = at;
  for (const p of due) announced[p.key] = now.toISOString();
  return { next: { announced }, messages };
};
