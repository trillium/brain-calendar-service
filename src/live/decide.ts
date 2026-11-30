// The conflict rule for a brain entry and the Google event it is mirrored to. Pure.
//
// Each side is compared with the content both last agreed on (the bcs-hash the
// service stamps on the Google event every time it writes it):
//
//   only brain changed since then   -> push brain to Google
//   only Google changed since then  -> pull Google into brain
//   both changed (or no agreement)  -> last writer wins, by modification time: the
//                                      Google event's `updated` against the time the
//                                      service first saw the brain entry's current
//                                      value; a tie goes to Google
//   same content on both sides      -> nothing to do, whatever the agreement says
//
// Deletion is asymmetric on purpose. Deleting the Google event removes the brain
// entry (unless brain edited it later, which recreates it). Deleting the brain entry
// never deletes on Google: deletes are off, so the event is reported as an orphan.

import { type EntryFields, fingerprint } from "./entry.js";

export interface BrainSide {
  readonly fields: EntryFields;
  /** When the service first saw this value of the entry (the bead's updated_at then). */
  readonly changedAt: string;
}

export interface GoogleSide {
  readonly cancelled: boolean;
  readonly fields: EntryFields;
  /** bcs-hash: the fingerprint both sides last agreed on, if the event carries one. */
  readonly agreed: string | undefined;
  readonly updated: string;
}

export type Action = "none" | "create" | "push" | "pull" | "remove" | "orphan";

const brainIsNewer = (brain: BrainSide, google: GoogleSide): boolean =>
  Date.parse(brain.changedAt) > Date.parse(google.updated);

const afterDelete = (brain: BrainSide, google: GoogleSide): Action => {
  if (google.agreed === fingerprint(brain.fields)) return "remove";
  return brainIsNewer(brain, google) ? "create" : "remove";
};

export const decide = (brain: BrainSide | undefined, google: GoogleSide | undefined): Action => {
  if (brain === undefined) {
    return google === undefined || google.cancelled ? "none" : "orphan";
  }
  if (google === undefined) return "create";
  if (google.cancelled) return afterDelete(brain, google);
  const ours = fingerprint(brain.fields);
  const theirs = fingerprint(google.fields);
  if (ours === theirs) return "none";
  if (google.agreed === theirs) return "push";
  if (google.agreed === ours) return "pull";
  return brainIsNewer(brain, google) ? "push" : "pull";
};
