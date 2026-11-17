/**
 * The EmDash publisher: the publisher port over the EmDash REST API. Content writes ask for a draft;
 * publish, unpublish and clear-schedule send an empty JSON object; every write is JSON. Schedule,
 * clear-schedule, publish and unpublish are followed by a read for the new `_rev`.
 * Hides the paths, the bearer token, the answer envelope, 409 and 404, and term lookup. Error
 * messages never carry the token.
 */
import type {
  CreateDraftInput,
  CreatedDraft,
  EntryRef,
  EntryState,
  EntryWrite,
  Publisher,
  UpdateDraftInput,
  UpdatedDraft,
} from "./publisher";

/** The site on localhost at its default port (`SITE_PORT`, default 4321). */
export const DEFAULT_EMDASH_URL = "http://localhost:4321";

type Taxonomy = "category" | "tag";

interface Term {
  id: string;
  slug?: string;
  label?: string;
  children?: unknown;
}

interface Answer {
  status: number;
  ok: boolean;
  body: unknown;
}

const seg = encodeURIComponent;

function objectAt(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

/** Flattens a term list or tree (`{ terms: [...] }` or an array, each with optional `children`). */
function flattenTerms(value: unknown): Term[] {
  const list = Array.isArray(value) ? value : objectAt(value, "terms");
  if (!Array.isArray(list)) return [];
  const out: Term[] = [];
  for (const raw of list) {
    const id = objectAt(raw, "id");
    if (typeof id === "string") {
      const slug = objectAt(raw, "slug");
      const label = objectAt(raw, "label");
      out.push({
        id,
        ...(typeof slug === "string" ? { slug } : {}),
        ...(typeof label === "string" ? { label } : {}),
      });
    }
    out.push(...flattenTerms(objectAt(raw, "children") ?? []));
  }
  return out;
}

const norm = (text: string) => text.trim().toLowerCase();

export function createEmdashPublisher(options: { fetch: typeof fetch; baseUrl: string; token: string }): Publisher {
  const base = options.baseUrl.replace(/\/+$/, "");
  /** Text with the token blanked out, in case an error echoes a request back. */
  const redact = (text: string) => (options.token === "" ? text : text.split(options.token).join("***"));

  async function request(method: string, path: string, body?: unknown): Promise<Answer> {
    // Every write is JSON, with `{}` when there is no content: Astro refuses a POST with no
    // content type as a cross-site form submission.
    const isWrite = method !== "GET";
    let res: Response;
    try {
      res = await options.fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.token}`,
          ...(isWrite ? { "content-type": "application/json" } : {}),
        },
        ...(isWrite ? { body: JSON.stringify(body ?? {}) } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`EmDash did not answer: ${redact(message)}`, { cause: error });
    }
    const parsed: unknown = await res.json().catch(() => null);
    return { status: res.status, ok: res.ok, body: parsed };
  }

  function refusal(answer: Answer, method: string, path: string): Error {
    const code = objectAt(objectAt(answer.body, "error"), "code");
    const suffix = typeof code === "string" && code !== "" ? ` (${code})` : "";
    return new Error(redact(`EmDash answered ${answer.status} to ${method} ${path}${suffix}`));
  }

  /** The new `_rev` from a write's answer, or a rejection. */
  function revOf(answer: Answer, method: string, path: string): string {
    const rev = objectAt(objectAt(answer.body, "data"), "_rev");
    if (typeof rev !== "string" || rev === "") throw new Error(`EmDash answered ${method} ${path} without a _rev`);
    return rev;
  }

  /** Assigns the names that match existing terms; answers the names not assigned. Never rejects. */
  async function assignTerms(collection: string, entryId: string, taxonomy: Taxonomy, names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    try {
      const list = await request("GET", `/_emdash/api/taxonomies/${seg(taxonomy)}/terms`);
      if (!list.ok) return [...names];
      const terms = flattenTerms(objectAt(list.body, "data"));
      const termIds = new Set<string>();
      const unassigned: string[] = [];
      for (const name of names) {
        const wanted = norm(name);
        const term = terms.find(
          (t) => (t.slug !== undefined && norm(t.slug) === wanted) || (t.label !== undefined && norm(t.label) === wanted),
        );
        if (term) termIds.add(term.id);
        else unassigned.push(name);
      }
      if (termIds.size === 0) return unassigned;
      const set = await request(
        "POST",
        `/_emdash/api/content/${seg(collection)}/${seg(entryId)}/terms/${seg(taxonomy)}`,
        { termIds: [...termIds] },
      );
      return set.ok ? unassigned : [...names];
    } catch {
      return [...names];
    }
  }

  return {
    async createDraft(input: CreateDraftInput): Promise<CreatedDraft> {
      const path = `/_emdash/api/content/${seg(input.collection)}`;
      const answer = await request("POST", path, { data: input.data, slug: input.slug, status: "draft" });
      if (!answer.ok) throw refusal(answer, "POST", path);
      const entryId = objectAt(objectAt(objectAt(answer.body, "data"), "item"), "id");
      if (typeof entryId !== "string" || entryId === "") throw new Error(`EmDash answered POST ${path} without an entry id`);
      const rev = revOf(answer, "POST", path);
      const unassigned = [
        ...(await assignTerms(input.collection, entryId, "category", input.categories)),
        ...(await assignTerms(input.collection, entryId, "tag", input.tags)),
      ];
      return { entryId, rev, unassigned };
    },

    async updateDraft(input: UpdateDraftInput): Promise<UpdatedDraft> {
      const path = `/_emdash/api/content/${seg(input.collection)}/${seg(input.entryId)}`;
      const answer = await request("PUT", path, { data: input.data, status: "draft", _rev: input.expectedRev });
      if (answer.status === 409) return { outcome: "conflict" };
      if (answer.status === 404) return { outcome: "not_found" };
      if (!answer.ok) throw refusal(answer, "PUT", path);
      return { outcome: "updated", rev: revOf(answer, "PUT", path) };
    },

    readEntry,

    schedule: (ref, at) => write(ref, "POST", "/schedule", { scheduledAt: at }),
    clearSchedule: (ref) => write(ref, "DELETE", "/schedule"),
    publish: (ref) => write(ref, "POST", "/publish"),
    unpublish: (ref) => write(ref, "POST", "/unpublish"),
  };

  async function readEntry(ref: EntryRef): Promise<EntryState> {
    const path = entryPath(ref);
    const answer = await request("GET", path);
    if (answer.status === 404) return { found: false };
    if (!answer.ok) throw refusal(answer, "GET", path);
    const item = objectAt(objectAt(answer.body, "data"), "item");
    const raw = objectAt(item, "status");
    const status = raw === "published" || raw === "scheduled" ? raw : "draft";
    const scheduledAt = objectAt(item, "scheduledAt");
    return {
      found: true,
      status,
      scheduledAt: typeof scheduledAt === "string" && scheduledAt !== "" ? scheduledAt : null,
      rev: revOf(answer, "GET", path),
    };
  }

  /** One write to an entry's sub-route, then a read for the new `_rev` (the write answers none). */
  async function write(ref: EntryRef, method: string, suffix: string, body?: unknown): Promise<EntryWrite> {
    const path = `${entryPath(ref)}${suffix}`;
    const answer = await request(method, path, body);
    if (answer.status === 404) return { outcome: "not_found" };
    if (!answer.ok) throw refusal(answer, method, path);
    const state = await readEntry(ref);
    if (!state.found) return { outcome: "not_found" };
    return { outcome: "done", rev: state.rev };
  }
}

const entryPath = (ref: EntryRef) => `/_emdash/api/content/${seg(ref.collection)}/${seg(ref.entryId)}`;
