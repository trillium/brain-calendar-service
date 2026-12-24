// How an always-on job starts one of the repo's TypeScript scripts: node itself, with tsx
// registered as its loader, never `pnpm run`. pnpm 12 takes a lock shared by all of the
// user's pnpm commands each time it starts in a project that pins its pnpm version. A job
// started through it waits whenever another pnpm holds that lock (up to 5 minutes a
// start), and takes the lock itself on every run.
//
// `--import tsx` is resolved from the job's WorkingDirectory, the repo checkout, so the
// checkout's own tsx loads the script. `node` must be on the job's PATH.

export const nodeScript = (script: string, ...args: readonly string[]): string[] => [
  "node",
  "--import",
  "tsx",
  script,
  ...args,
];
