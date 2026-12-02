import type { GroupData, ImportNode, KeyValue, RawType, RequestDraft } from "../types";
import { newDraft, newKeyValue, paramsFromUrl } from "./request";

/* Minimal typings for the parts of the Postman v2.x formats we read. */
interface PmKeyValue {
  key?: string;
  value?: unknown;
  disabled?: boolean;
  enabled?: boolean;
  type?: string;
  src?: string | string[];
}
interface PmAuth {
  type?: string;
  [scheme: string]: unknown;
}
interface PmUrl {
  raw?: string;
  protocol?: string;
  host?: string | string[];
  path?: string | string[];
  query?: PmKeyValue[];
}
interface PmRequest {
  method?: string;
  url?: string | PmUrl;
  header?: PmKeyValue[] | string;
  auth?: PmAuth;
  body?: {
    mode?: string;
    raw?: string;
    urlencoded?: PmKeyValue[];
    formdata?: PmKeyValue[];
    file?: { src?: string };
    graphql?: { query?: string; variables?: string };
    options?: { raw?: { language?: string } };
  };
}
interface PmItem {
  name?: string;
  item?: PmItem[];
  request?: PmRequest | string;
  auth?: PmAuth;
  variable?: PmKeyValue[];
}

const str = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));

const toRows = (items: PmKeyValue[] = []): KeyValue[] =>
  items
    .filter((i) => i.key)
    .map((i) => newKeyValue({ key: i.key!, value: str(i.value), enabled: !i.disabled && i.enabled !== false }));

function authParam(auth: PmAuth, key: string): string {
  const params = auth[auth.type ?? ""];
  if (Array.isArray(params)) return str((params as PmKeyValue[]).find((p) => p.key === key)?.value);
  if (params && typeof params === "object") return str((params as Record<string, unknown>)[key]);
  return "";
}

/** Converts Postman auth to headers / query params; returns nothing for `noauth` and `inherit`. */
function authToHeaders(auth: PmAuth | undefined): { headers: KeyValue[]; query?: string } {
  if (!auth?.type) return { headers: [] };
  switch (auth.type) {
    case "bearer":
      return { headers: [newKeyValue({ key: "Authorization", value: `Bearer ${authParam(auth, "token")}` })] };
    case "basic": {
      const user = authParam(auth, "username");
      const pass = authParam(auth, "password");
      // Credentials that use variables cannot be base64-encoded at import time; import them
      // disabled so the user can fill in the real value.
      if (/\{\{/.test(user + pass)) {
        return { headers: [newKeyValue({ key: "Authorization", value: `Basic ${user}:${pass}`, enabled: false })] };
      }
      return { headers: [newKeyValue({ key: "Authorization", value: `Basic ${btoa(`${user}:${pass}`)}` })] };
    }
    case "apikey": {
      const key = authParam(auth, "key");
      const value = authParam(auth, "value");
      if (authParam(auth, "in") === "query") return { headers: [], query: `${key}=${value}` };
      return { headers: [newKeyValue({ key, value })] };
    }
    default:
      return { headers: [] };
  }
}

function urlString(url: PmRequest["url"]): string {
  if (!url) return "";
  if (typeof url === "string") return url;
  if (url.raw) return url.raw;
  const host = Array.isArray(url.host) ? url.host.join(".") : (url.host ?? "");
  const path = Array.isArray(url.path) ? url.path.join("/") : (url.path ?? "");
  const query = (url.query ?? []).filter((q) => !q.disabled && q.key).map((q) => `${q.key}=${str(q.value)}`);
  return `${url.protocol ? `${url.protocol}://` : ""}${host}${path ? `/${path}` : ""}${query.length ? `?${query.join("&")}` : ""}`;
}

const RAW_LANGUAGES: Record<string, RawType> = { json: "json", text: "text", xml: "xml", html: "html", javascript: "javascript" };

function convertRequest(name: string, req: PmRequest | string): RequestDraft {
  const r: PmRequest = typeof req === "string" ? { url: req, method: "GET" } : req;
  const draft = newDraft();
  draft.name = name;
  draft.method = (r.method ?? "GET").toUpperCase();
  draft.url = urlString(r.url);
  draft.headers = Array.isArray(r.header) ? toRows(r.header) : [];

  const auth = authToHeaders(r.auth);
  draft.headers.push(...auth.headers);
  if (auth.query) draft.url += (draft.url.includes("?") ? "&" : "?") + auth.query;
  draft.params = paramsFromUrl(draft.url, []);
  if (typeof r.url === "object") {
    const disabled = (r.url.query ?? []).filter((q) => q.disabled && q.key);
    draft.params.push(...disabled.map((q) => newKeyValue({ key: q.key!, value: str(q.value), enabled: false })));
  }

  const body = r.body;
  switch (body?.mode) {
    case "raw": {
      const language = body.options?.raw?.language;
      draft.body.mode = "raw";
      draft.body.raw = body.raw ?? "";
      draft.body.rawType = (language && RAW_LANGUAGES[language]) || (/^\s*[[{]/.test(draft.body.raw) ? "json" : "text");
      break;
    }
    case "urlencoded":
      draft.body.mode = "url-encoded";
      draft.body.urlEncoded = toRows(body.urlencoded);
      break;
    case "formdata":
      draft.body.mode = "form-data";
      draft.body.formData = (body.formdata ?? [])
        .filter((f) => f.key)
        .map((f) =>
          f.type === "file"
            ? newKeyValue({ key: f.key!, value: Array.isArray(f.src) ? (f.src[0] ?? "") : (f.src ?? ""), isFile: true, enabled: !f.disabled })
            : newKeyValue({ key: f.key!, value: str(f.value), enabled: !f.disabled }),
        );
      break;
    case "file":
      draft.body.mode = "binary";
      draft.body.binaryPath = body.file?.src ?? "";
      break;
    case "graphql": {
      let variables: unknown = {};
      try {
        variables = JSON.parse(body.graphql?.variables || "{}");
      } catch {
        /* keep empty variables */
      }
      draft.body.mode = "raw";
      draft.body.rawType = "json";
      draft.body.raw = JSON.stringify({ query: body.graphql?.query ?? "", variables }, null, 2);
      break;
    }
  }
  return draft;
}

function groupData(item: PmItem): GroupData {
  return { baseUrl: "", variables: toRows(item.variable), headers: authToHeaders(item.auth).headers };
}

function convertItem(item: PmItem): ImportNode {
  const name = item.name?.trim() || "Untitled";
  if (Array.isArray(item.item)) {
    return { kind: "folder", name, data: groupData(item), children: item.item.map(convertItem) };
  }
  return { kind: "request", name, data: convertRequest(name, item.request ?? "") };
}

export function isPostmanCollection(json: unknown): boolean {
  const j = json as { info?: { schema?: string }; item?: unknown };
  return !!j && typeof j === "object" && Array.isArray(j.item) && !!j.info;
}

export function isPostmanEnvironment(json: unknown): boolean {
  const j = json as { values?: unknown; name?: unknown };
  return !!j && typeof j === "object" && Array.isArray(j.values) && typeof j.name === "string";
}

export function parsePostmanCollection(json: unknown): ImportNode {
  const c = json as PmItem & { info?: { name?: string } };
  if (!isPostmanCollection(c)) throw new Error("Not a Postman collection (expected `info` and `item`)");
  return {
    kind: "collection",
    name: c.info?.name?.trim() || "Imported collection",
    data: groupData(c),
    children: (c.item ?? []).map(convertItem),
  };
}

export function parsePostmanEnvironment(json: unknown): { name: string; variables: KeyValue[] } {
  const e = json as { name: string; values: PmKeyValue[] };
  if (!isPostmanEnvironment(e)) throw new Error("Not a Postman environment (expected `name` and `values`)");
  return { name: e.name, variables: toRows(e.values) };
}
