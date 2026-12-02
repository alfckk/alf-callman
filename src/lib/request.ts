import type { Assertion, Extractor, GroupData, KeyValue, RawType, RequestDraft, WireRequest } from "../types";

export const uid = () => crypto.randomUUID();

export const newKeyValue = (partial: Partial<KeyValue> = {}): KeyValue => ({
  id: uid(),
  key: "",
  value: "",
  enabled: true,
  ...partial,
});

export const newDraft = (): RequestDraft => ({
  name: "Untitled request",
  method: "GET",
  url: "",
  params: [],
  headers: [],
  cookies: [],
  body: { mode: "none", rawType: "json", raw: "", urlEncoded: [], formData: [], binaryPath: "" },
  settings: { timeoutMs: 30000, followRedirects: true, verifySsl: true, useCookieJar: true },
  assertions: [],
  extractors: [],
});

export const newAssertion = (partial: Partial<Assertion> = {}): Assertion => ({
  id: uid(),
  enabled: true,
  source: "status",
  path: "",
  op: "eq",
  expected: "",
  ...partial,
});

export const newExtractor = (partial: Partial<Extractor> = {}): Extractor => ({
  id: uid(),
  enabled: true,
  name: "",
  source: "jsonBody",
  path: "",
  ...partial,
});

const list = <T extends { id: string }>(value: unknown, make: (partial: Partial<T>) => T): T[] =>
  Array.isArray(value) ? value.map((item) => make({ ...item, id: item?.id ?? uid() })) : [];

export const newGroupData = (): GroupData => ({ baseUrl: "", variables: [], headers: [] });

const rows = (value: unknown): KeyValue[] =>
  Array.isArray(value) ? value.map((r) => newKeyValue({ ...r, id: r?.id ?? uid() })) : [];

/** Fills in defaults for drafts loaded from storage or imports, which may be partial. */
export function normalizeDraft(data: unknown): RequestDraft {
  const base = newDraft();
  const d = (data ?? {}) as Partial<RequestDraft>;
  return {
    ...base,
    ...d,
    params: rows(d.params),
    headers: rows(d.headers),
    cookies: rows(d.cookies),
    body: {
      ...base.body,
      ...d.body,
      urlEncoded: rows(d.body?.urlEncoded),
      formData: rows(d.body?.formData),
    },
    settings: { ...base.settings, ...d.settings },
    assertions: list(d.assertions, newAssertion),
    extractors: list(d.extractors, newExtractor),
  };
}

export function normalizeGroup(data: unknown): GroupData {
  const d = (data ?? {}) as Partial<GroupData>;
  return { baseUrl: typeof d.baseUrl === "string" ? d.baseUrl : "", variables: rows(d.variables), headers: rows(d.headers) };
}

// Compare by content: rows round-tripped through the backend come back with keys reordered.
const rowsKey = (rows: KeyValue[]) => JSON.stringify(rows.map((r) => [r.key, r.value, r.enabled, !!r.isFile]));
export const sameRows = (a: KeyValue[], b: KeyValue[]) => rowsKey(a) === rowsKey(b);

export const sameGroup = (a: GroupData, b: GroupData) =>
  (a.baseUrl ?? "") === (b.baseUrl ?? "") && sameRows(a.variables, b.variables) && sameRows(a.headers, b.headers);

export const RAW_CONTENT_TYPES: Record<RawType, string> = {
  json: "application/json",
  text: "text/plain",
  xml: "application/xml",
  html: "text/html",
  javascript: "application/javascript",
};

function splitUrl(url: string): { base: string; query: string; hash: string } {
  const hashAt = url.indexOf("#");
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const noHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const qAt = noHash.indexOf("?");
  return qAt >= 0 ? { base: noHash.slice(0, qAt), query: noHash.slice(qAt + 1), hash } : { base: noHash, query: "", hash };
}

/** Re-derives the params table from a URL, keeping disabled rows (they are not part of the URL). */
export function paramsFromUrl(url: string, previous: KeyValue[]): KeyValue[] {
  const { query } = splitUrl(url);
  const enabledPrev = previous.filter((p) => p.enabled);
  const parsed = query
    ? query.split("&").map((pair, i) => {
        const eq = pair.indexOf("=");
        const key = eq >= 0 ? pair.slice(0, eq) : pair;
        const value = eq >= 0 ? pair.slice(eq + 1) : "";
        return { ...(enabledPrev[i] ?? newKeyValue()), key, value, enabled: true };
      })
    : [];
  return [...parsed, ...previous.filter((p) => !p.enabled)];
}

export function urlWithParams(url: string, params: KeyValue[]): string {
  const { base, hash } = splitUrl(url);
  const query = params
    .filter((p) => p.enabled && (p.key || p.value))
    .map((p) => (p.value ? `${p.key}=${p.value}` : p.key))
    .join("&");
  return `${base}${query ? `?${query}` : ""}${hash}`;
}

/** Rebuilds an editable draft from a recorded request (e.g. from history). */
export function fromWireRequest(wire: WireRequest): RequestDraft {
  const draft = newDraft();
  const toRows = (items: { key: string; value: string; enabled: boolean; isFile?: boolean }[] = []) =>
    items.map((i) => newKeyValue(i));
  draft.method = wire.method.toUpperCase();
  draft.url = wire.url;
  draft.name = wire.url.replace(/^https?:\/\//, "") || draft.name;
  draft.params = paramsFromUrl(wire.url, []);
  draft.headers = toRows(wire.headers);
  draft.cookies = toRows(wire.cookies);
  draft.settings = { ...draft.settings, ...wire.settings };
  const b = wire.body;
  if (b.type === "raw") {
    const rawType = (Object.entries(RAW_CONTENT_TYPES).find(([, ct]) => ct === b.contentType)?.[0] ?? "text") as RawType;
    draft.body = { ...draft.body, mode: "raw", rawType, raw: b.text };
  } else if (b.type === "url-encoded") {
    draft.body = { ...draft.body, mode: "url-encoded", urlEncoded: toRows(b.fields) };
  } else if (b.type === "form-data") {
    draft.body = { ...draft.body, mode: "form-data", formData: toRows(b.fields) };
  } else if (b.type === "binary") {
    draft.body = { ...draft.body, mode: "binary", binaryPath: b.path };
  }
  return draft;
}
