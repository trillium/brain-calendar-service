# calendar-mcp-service

MCP-facing calendar and temporal-planning service. Beads/Dolt is the authoritative
planning layer; external calendars are two-way synced, not read-only inputs.

Calendar I/O goes through the gog CLI (it owns Google OAuth), with a Dolt store and a
push/pull sync round. The MCP tools call the same calendar core as `calendar-axi` and do
not open Dolt. What stands between this and a live service is in `docs/live-punch-list.md`.

- Plan (11 stages, each with a command-gated exit condition): `brain-lg2t8`
- Canonical project status: `status-ho6`
- Guardrail review folded into the plan: `brain-ujyse`
- Run it yourself, and what it does not yet do: `docs/running-by-hand.md`
- Google calendars into brain day beads, and the write allowlist: `docs/calendar-import.md`
- The always-on two-way sync between day beads and Google: `docs/live-sync.md`
- Agents read and edit the calendar from a shell with `calendar-axi` (day beads, never Google):
  `docs/calendar-axi.md`, and the agent-facing guide `skills/calendar-axi/SKILL.md`

## Read this first

`AGENTS.md` is generated from `canon-profile.json` by `scripts/canon-audit.mjs`.
It is the machine-checked answer to: which Canon modules apply and why, what
enforces each binding rule, what each stage's exit command is, and what the
write path refuses. Editing it by hand fails `canon:audit`.

## Stage 0 exit test

```
pnpm install --frozen-lockfile && pnpm run type-check && pnpm run lint \
  && pnpm run test -- --run && pnpm run health && pnpm run canon:audit
```

## License

MIT. See `LICENSE`.
