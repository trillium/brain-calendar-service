#!/usr/bin/env node
import { main } from "../src/calendar/cli.js";

main(process.argv.slice(2), { env: process.env, now: () => new Date() }).then((outcome) => {
  process.stdout.write(outcome.stdout);
  process.exitCode = outcome.exitCode;
});
