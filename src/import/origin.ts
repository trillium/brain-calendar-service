// Origin tags: how each side of the live sync recognizes what the other side wrote.
//
// Every Google event the service writes carries three private extended properties
// (invisible in the calendar UI, kept across edits made there):
//
//   bcs-origin  "brain"         this event mirrors an entry authored in brain
//   bcs-entry   <entry id>      which one: the `cal.<entry id>` key on a day bead
//   bcs-hash    <fingerprint>   the content both sides last agreed on
//
// On the brain side the metadata namespace is the tag: `gcal.*` keys are written
// only by the Google-to-brain import, and `cal.*` keys are entries authored in brain.
// An event tagged bcs-origin=brain is never imported as a `gcal.*` copy, because its
// brain entry already is that event; that is what keeps a pushed entry from coming
// back as a second, imported one.

import type { ProviderEvent } from "../adapters/provider.js";

export const ORIGIN = "bcs-origin";
export const ENTRY = "bcs-entry";
export const HASH = "bcs-hash";
export const BRAIN = "brain";

export const isBrainOrigin = (event: Pick<ProviderEvent, "privateProperties">): boolean =>
  event.privateProperties[ORIGIN] === BRAIN && (event.privateProperties[ENTRY] ?? "") !== "";
