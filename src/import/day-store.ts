// The port the import writes brain day beads through.
//
// A day bead is `day-YYYY-MM-DD` in the brain `day` store. The import reads its
// metadata and sets or unsets only keys under KEY_PREFIX; every other key on the
// bead (its slug, anything a person or another tool put there) is left alone.

export interface DayStore {
  /** The bead's metadata, or null when there is no bead for that day. */
  read(dayId: string): Promise<Readonly<Record<string, string>> | null>;
  /** One write per day: set these keys, remove those. */
  write(
    dayId: string,
    set: Readonly<Record<string, string>>,
    unset: readonly string[],
  ): Promise<void>;
}

export interface DayBead {
  readonly id: string;
  /** RFC 3339, as brain stamps it (whole seconds). */
  readonly updatedAt: string;
  readonly metadata: Readonly<Record<string, string>>;
}

/** Reading many day beads at once: what the live sync watches brain through. */
export interface DayBeadFeed {
  /** The beads that exist among these ids. */
  many(dayIds: readonly string[]): Promise<readonly DayBead[]>;
  /** Every day bead updated after the instant; every day bead when it is undefined. */
  updatedAfter(instant: string | undefined): Promise<readonly DayBead[]>;
}
