# Content platform

The regional site and its content: events and news for one region, held in EmDash and shown to readers. Other terms (region, region configuration, site, collection, entry, seed, source, reader, editor) are defined in `specs/content-platform.md`. Code and comments use these names.

## Language

**Ended event**:
An event whose end time has passed or, when it has no end time or is all-day, whose last local day in the region's time zone is over.
_Avoid_: past event, expired event, old event

**Upcoming event**:
A published event that is not an ended event; it includes an event that has started and is still going on.
_Avoid_: future event, current event

**Platform**:
The site and the content server run together, the content server writing to that site.
_Avoid_: stack, system

**Start command**:
The one command that starts the platform and stops both parts together.

**End-to-end test**:
The test that takes fixture batches from ingest to published pages on a platform it starts itself.
_Avoid_: integration test (a test of one part against a real EmDash), browser test (the factory's)

## Research contract

**Research contract**:
The schemas research agents and the content server share, in `packages/research-contract`. Versioned by `schemaVersion` (now 1).

**Region** (in a brief):
The area a brief covers: slug, name, time zone, locale, country code and an optional bounding box.

**Demo region**:
An invented region used only by fixtures and tests. Contract code never names it, or any real place.

**Research brief**:
What the content server asks an agent to find: the region, the kinds wanted (`event`, `news`), topics, a time window, a maximum number of items and URLs to skip.

**Research item**:
One thing an agent found, either an event or a news story, with at least one source.

**Source** (of a research item):
A web page an item is based on, with the time it was retrieved and a short excerpt.

**Research batch**:
The items an agent sends back for one brief. It may be empty.

**Batch envelope**:
A research batch whose items are not checked, so the content server can check each item on its own.

**Ingest response**:
The content server's answer to a batch, one result per item: accepted, duplicate or invalid.

**Issue**:
One fault found when parsing: a dot-joined path to the field (empty for the whole input) and a fixed message.

## Content store

**Content server**:
The process in `apps/content` that accepts research batches and keeps the items in DuckDB. It is the only writer of its database and listens on 127.0.0.1 only.

**Item** (stored):
A research item the content server has accepted, with its own id, its `externalId`, a stage and the item as last sent.
_Avoid_: record, entry (an entry is EmDash's)

**Stage**:
Where an item is in its life: received, checked, staged, scheduled, published, rejected or withdrawn. Ingest puts every item in received.
_Avoid_: status (the ingest response's per-item answer)

**Lifecycle**:
The rule that says which stage may follow which. Every stage change goes through it; a move it does not allow is refused.
_Avoid_: workflow, state machine

**Move**:
A change of an item's stage, recorded in the audit log.
_Avoid_: transition

**Editorial check**:
One fixed rule an item must meet before it can go on to the site: required fields, length limits, end after start, event window, event not in the past, sources reachable, not a duplicate of a published item. No model is involved.
_Avoid_: validation (that is the research contract's, at ingest)

**Check run**:
One pass of every editorial check over every item at received. Each item moves to checked, or to rejected with its failures. An operator starts it.

**Failure**:
One editorial check an item did not meet: the check's name, a message and, where it applies, the path of the field. A rejected item keeps every failure of its last check run.
_Avoid_: issue (a fault found when parsing), error

**Registered brief**:
A research brief the content server has stored, so that events sent for it can be checked against its window. An event whose brief is not registered is rejected.

**Publisher**:
The part of the content server that writes entries to EmDash: drafts, and for the publication cycle the mirror, publishing and unpublishing.

**Draft run**:
One pass that sends every item at checked to EmDash as a draft: a new entry, or an update of the item's entry. Each item moves to staged. An operator starts it.

**Link**:
What the content server keeps about an item's entry: the collection, the entry id, the `_rev` of the publisher's last write, a state (draft or conflict), the item's slot and the time the content server published the entry.
_Avoid_: mapping, reference

**Slot**:
A time at which items of one kind are published, set in configuration as a local time in the region's time zone. An item holds one slot, kept as an instant.
_Avoid_: window, schedule time

**Publication cycle**:
The rule that assigns staged items to slots and publishes each at its slot time. Staged news takes the next free slot; a staged event is due at once.

**Cycle run**:
One pass of the publication cycle: it archives ended events, assigns every staged item a slot and publishes every scheduled item whose slot time has come. The content server starts one on a timer; an operator can start one.

**Calendar**:
The slots in a range of time with the items in each, and the staged items not yet assigned.

**Mirror**:
An item's slot time set as the schedule of its EmDash entry, so the admin shows it. It is removed when the item leaves scheduled without being published.

**Archive**:
To unpublish an ended event's entry and move its item to withdrawn.

**Late**:
Said of an event staged after its deadline, the configured number of days before its start. It is still published.

**Conflict**:
An entry a person changed or deleted since the publisher last wrote it. The publisher leaves it as it is, records the conflict in the audit log and does not write that entry again.
_Avoid_: clash, collision

**Dedupe key**:
The text that says two items are the same thing. Event: normalised title, the written start date and the normalised venue name. News: the canonical URL of the first source.

**Duplicate**:
An item whose dedupe key matches another stored item with a different `externalId`. Nothing is stored for it.

**Resend**:
An item sent again with the `externalId` of a stored item. It updates that item instead of creating another; an identical resend changes nothing. A resend that changes the item sends it back to received, to be checked again; a withdrawn item stays withdrawn.

**Audit log**:
The add-only list of changes to stored items: time, actor, stage and reason. Duplicates and invalid items are not logged.

**History**:
One item's entries in the audit log, oldest first.

**Actor**:
Who made a change, named in the `x-content-actor` header; `unknown` when absent. The `content` CLI sends `human` unless told otherwise.
