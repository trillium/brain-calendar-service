// The day windows `show` and `problems` take: one day, a week, a month, or from-to.

import { badInput } from "./errors.js";
import { addDays, daysBetween, isDate, localDate } from "./tz.js";

/** Longest window one call reads: a bead lookup puts every id on one command line. */
const MAX_WINDOW_DAYS = 93;

export interface Window {
  readonly from: string;
  readonly to: string;
}

interface WindowFlags {
  readonly day: string | undefined;
  readonly week: string | undefined;
  readonly month: string | undefined;
  readonly from: string | undefined;
  readonly to: string | undefined;
}

export const dateOf = (word: string, today: string, flag: string): string => {
  if (word === "today") return today;
  if (word === "tomorrow") return addDays(today, 1);
  if (word === "yesterday") return addDays(today, -1);
  if (!isDate(word)) {
    throw badInput(
      `--${flag} ${word} is not a date`,
      "Use YYYY-MM-DD, today, tomorrow or yesterday",
    );
  }
  return word;
};

const monthWindow = (month: string): Window => {
  if (!/^\d{4}-\d{2}$/.test(month) || !isDate(`${month}-01`)) {
    throw badInput(`--month ${month} is not a month`, "Use YYYY-MM");
  }
  const next = addDays(`${month}-28`, 4).slice(0, 7);
  return { from: `${month}-01`, to: addDays(`${next}-01`, -1) };
};

/** Monday to Sunday around the date. */
const weekWindow = (date: string): Window => {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const monday = addDays(date, -((weekday + 6) % 7));
  return { from: monday, to: addDays(monday, 6) };
};

export const windowOf = (flags: WindowFlags, now: Date, zone: string): Window => {
  const today = localDate(now, zone);
  const named = [flags.day, flags.week, flags.month].filter((v) => v !== undefined).length;
  const range = flags.from !== undefined || flags.to !== undefined;
  if (named + (range ? 1 : 0) > 1) {
    throw badInput("give only one of --day, --week, --month or --from/--to", "Pick one window");
  }
  if (flags.month !== undefined) return monthWindow(flags.month);
  if (flags.week !== undefined) return weekWindow(dateOf(flags.week, today, "week"));
  if (range) {
    const from = dateOf(flags.from ?? today, today, "from");
    const to = dateOf(flags.to ?? flags.from ?? today, today, "to");
    if (to < from) throw badInput("--to is before --from", "Swap them, or use --day for one day");
    if (daysBetween(from, to) + 1 > MAX_WINDOW_DAYS) {
      throw badInput(`window is longer than ${MAX_WINDOW_DAYS} days`, "Ask for a month at a time");
    }
    return { from, to };
  }
  const day = dateOf(flags.day ?? today, today, "day");
  return { from: day, to: day };
};

export const daysOf = (w: Window): string[] =>
  Array.from({ length: daysBetween(w.from, w.to) + 1 }, (_, i) => addDays(w.from, i));
