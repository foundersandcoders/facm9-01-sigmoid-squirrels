# Content platform

The regional site and its content: events and news for one region, held in EmDash and shown to readers. Other terms (region, region configuration, site, collection, entry, seed, source, reader, editor) are defined in `specs/content-platform.md`. Code and comments use these names.

## Language

**Ended event**:
An event whose end time has passed or, when it has no end time or is all-day, whose last local day in the region's time zone is over.
_Avoid_: past event, expired event, old event

**Upcoming event**:
A published event that is not an ended event; it includes an event that has started and is still going on.
_Avoid_: future event, current event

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

**Dedupe key**:
The text that says two items are the same thing. Event: normalised title, the written start date and the normalised venue name. News: the canonical URL of the first source.

**Duplicate**:
An item whose dedupe key matches another stored item with a different `externalId`. Nothing is stored for it.

**Resend**:
An item sent again with the `externalId` of a stored item. It updates that item instead of creating another; an identical resend changes nothing.

**Audit log**:
The add-only list of changes to stored items: time, actor, stage and reason. Duplicates and invalid items are not logged.

**History**:
One item's entries in the audit log, oldest first.

**Actor**:
Who made a change, named in the `x-content-actor` header; `unknown` when absent. The `content` CLI sends `human` unless told otherwise.
