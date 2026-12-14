#!/usr/bin/env node
// A stand-in for brain's date-keyed store CLIs (`day`, `month`, `quarter`, `year`), over one
// JSON file, so tests never touch the real day store.
//
//   node fake-day.mjs <kind> <bd-style args...>
//
// FAKE_DAY_STORE  the JSON file (an object of id -> bead); created on first write
// FAKE_DAY_LOG    when set, every call is appended to it as one JSON line {kind, args}
//
// It speaks only what the service and calendar-axi use: show --json, list --json
// [--id a,b] [--updated-after t], update --set-metadata/--unset-metadata --actor, and
// create --date --title --actor [--deps parent-child:<id>] --silent.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const [kind, command, ...args] = process.argv.slice(2);
const file = process.env.FAKE_DAY_STORE;
if (file === undefined) {
  console.error("fake-day: FAKE_DAY_STORE is not set");
  process.exit(78);
}
if (process.env.FAKE_DAY_LOG) {
  appendFileSync(
    process.env.FAKE_DAY_LOG,
    `${JSON.stringify({ kind, args: [command, ...args] })}\n`,
  );
}
const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
const save = (db) => writeFileSync(file, JSON.stringify(db));
const all = (flag) => args.flatMap((a, i) => (args[i - 1] === flag ? [a] : []));
const one = (flag) => all(flag)[0];
const notFound = () => {
  console.log(JSON.stringify({ error: "no issues found matching the provided IDs" }));
  process.exit(1);
};
const stamp = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

const db = load();
if (command === "show") {
  const bead = db[args[0]];
  if (bead === undefined) notFound();
  console.log(JSON.stringify([bead]));
} else if (command === "list") {
  const ids = one("--id")?.split(",");
  const after = one("--updated-after");
  const rows = Object.values(db).filter(
    (b) => b.kind === kind && (!ids || ids.includes(b.id)) && (!after || b.updated_at > after),
  );
  console.log(JSON.stringify(rows));
} else if (command === "update") {
  const bead = db[args[0]];
  if (bead === undefined) notFound();
  for (const kv of all("--set-metadata")) {
    const eq = kv.indexOf("=");
    bead.metadata[kv.slice(0, eq)] = kv.slice(eq + 1);
  }
  for (const key of all("--unset-metadata")) delete bead.metadata[key];
  bead.updated_at = stamp();
  bead.actor = one("--actor");
  save(db);
} else if (command === "create") {
  const date = one("--date");
  const id = `${kind}-${date}`;
  if (db[id] !== undefined) {
    console.error(`fake-day: ${id} already exists`);
    process.exit(1);
  }
  db[id] = {
    id,
    kind,
    title: one("--title"),
    metadata: {},
    updated_at: stamp(),
    actor: one("--actor"),
  };
  save(db);
  console.log(id);
} else {
  console.error(`fake-day: unsupported command ${command}`);
  process.exit(64);
}
