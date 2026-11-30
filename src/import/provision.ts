// Day beads on demand: make sure every day the sync may write to has its bead, so
// the window never breaks at a month, quarter or year boundary (2027 starts on a
// day nobody provisioned by hand).
//
// Brain keeps one bead per period in four date-keyed stores, chained parent-child:
//
//   year-2027 <- quarter-2027-q1 <- month-2027-01 <- day-2027-01-01
//
// with the titles the existing beads carry ("2027", "2027 Q1 (Jan-Mar)",
// "2027-01 January", "2027-01-01 Fri"). Provisioning creates only what is missing,
// parents first, and never edits or removes a bead that exists.

export type PeriodKind = "year" | "quarter" | "month" | "day";

interface PeriodBead {
  readonly kind: PeriodKind;
  readonly id: string;
  /** What the store's `create --date` takes for this period. */
  readonly date: string;
  readonly title: string;
  readonly parent?: string;
}

export interface PeriodStore {
  /** Which of these ids exist in the kind's store. */
  existing(kind: PeriodKind, ids: readonly string[]): Promise<ReadonlySet<string>>;
  create(bead: PeriodBead): Promise<void>;
}

const QUARTER_MONTHS = ["Jan-Mar", "Apr-Jun", "Jul-Sep", "Oct-Dec"] as const;
const ORDER: readonly PeriodKind[] = ["year", "quarter", "month", "day"];
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const utc = (day: string): Date => {
  const m = DAY.exec(day);
  if (m === null) throw new Error(`not a date: ${day}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
};

const name = (date: Date, part: "weekday" | "month"): string =>
  date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    [part]: part === "weekday" ? "short" : "long",
  });

/** The four beads a local date belongs to, year first. */
export const periodChain = (day: string): PeriodBead[] => {
  const date = utc(day);
  const year = day.slice(0, 4);
  const month = day.slice(0, 7);
  const q = Math.floor(date.getUTCMonth() / 3) + 1;
  const quarter = `${year}-q${q}`;
  return [
    { kind: "year", id: `year-${year}`, date: year, title: year },
    {
      kind: "quarter",
      id: `quarter-${quarter}`,
      date: quarter,
      title: `${year} Q${q} (${QUARTER_MONTHS[q - 1]})`,
      parent: `year-${year}`,
    },
    {
      kind: "month",
      id: `month-${month}`,
      date: month,
      title: `${month} ${name(date, "month")}`,
      parent: `quarter-${quarter}`,
    },
    {
      kind: "day",
      id: `day-${day}`,
      date: day,
      title: `${day} ${name(date, "weekday")}`,
      parent: `month-${month}`,
    },
  ];
};

/**
 * Create every missing bead the given days need, parents before children.
 * Returns the ids created (or, on a dry run, the ids that would be).
 */
export const provisionDays = async (
  store: PeriodStore,
  days: readonly string[],
  dryRun = false,
): Promise<string[]> => {
  const wanted = new Map<string, PeriodBead>();
  for (const day of days) for (const bead of periodChain(day)) wanted.set(bead.id, bead);
  const created: string[] = [];
  for (const kind of ORDER) {
    const beads = [...wanted.values()].filter((b) => b.kind === kind);
    if (beads.length === 0) continue;
    const have = await store.existing(
      kind,
      beads.map((b) => b.id),
    );
    for (const bead of beads.filter((b) => !have.has(b.id))) {
      if (!dryRun) await store.create(bead);
      created.push(bead.id);
    }
  }
  return created;
};
