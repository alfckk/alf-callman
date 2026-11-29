import type { KeyValue, RawType, RequestDraft } from "../types";
import { newDraft, newKeyValue, paramsFromUrl } from "./request";

const ANSI_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', "0": "\0" };

/** Splits a POSIX-shell style command line (single, double and $'…' quoting, backslash escapes). */
export function shellSplit(input: string): string[] {
  const s = input.replace(/\\\r?\n/g, " ").replace(/\^\r?\n/g, " ");
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      if (inToken) tokens.push(current);
      current = "";
      inToken = false;
      continue;
    }
    inToken = true;
    if (ch === "$" && s[i + 1] === "'") {
      for (i += 2; i < s.length && s[i] !== "'"; i++) {
        if (s[i] === "\\" && i + 1 < s.length) current += ANSI_ESCAPES[s[++i]] ?? s[i];
        else current += s[i];
      }
    } else if (ch === "'") {
      for (i++; i < s.length && s[i] !== "'"; i++) current += s[i];
    } else if (ch === '"') {
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === "\\" && '"\\$`'.includes(s[i + 1] ?? "")) i++;
        current += s[i];
      }
    } else if (ch === "\\" && i + 1 < s.length) {
      current += s[++i];
    } else {
      current += ch;
    }
  }
  if (inToken) tokens.push(current);
  return tokens;
}

const VALUE_FLAGS: Record<string, string> = {
  "-X": "request",
  "--request": "request",
  "-H": "header",
  "--header": "header",
  "-d": "data",
  "--data": "data",
  "--data-raw": "data",
  "--data-ascii": "data",
  "--data-binary": "data",
  "--data-urlencode": "urlencode",
  "-F": "form",
  "--form": "form",
  "--form-string": "form",
  "-b": "cookie",
  "--cookie": "cookie",
  "-u": "user",
  "--user": "user",
  "-A": "agent",
  "--user-agent": "agent",
  "-e": "referer",
  "--referer": "referer",
  "--url": "url",
  "-m": "timeout",
  "--max-time": "timeout",
  // Flags that take a value we do not use.
  "-o": "ignore",
  "--output": "ignore",
  "-x": "ignore",
  "--proxy": "ignore",
  "-w": "ignore",
  "--write-out": "ignore",
  "--connect-timeout": "ignore",
  "--retry": "ignore",
  "-c": "ignore",
  "--cookie-jar": "ignore",
};

const SHORT_VALUE_FLAGS = Object.keys(VALUE_FLAGS).filter((f) => /^-[a-zA-Z]$/.test(f));

const decodeForm = (s: string) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
};

function splitPairs(text: string, separator: RegExp): KeyValue[] {
  return text
    .split(separator)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((pair) => {
      const eq = pair.indexOf("=");
      return newKeyValue(eq >= 0 ? { key: pair.slice(0, eq), value: pair.slice(eq + 1) } : { key: pair });
    });
}

/** Parses a `curl …` command (as copied from browsers / docs) into a request draft. */
export function parseCurl(command: string): RequestDraft {
  const tokens = shellSplit(command.trim());
  if (tokens[0] !== "curl") throw new Error("Not a cURL command");

  const opts: Record<string, string[]> = {};
  const flags = new Set<string>();
  const push = (name: string, value: string) => (opts[name] ??= []).push(value);

  for (let i = 1; i < tokens.length; i++) {
    let token = tokens[i];
    let inline: string | undefined;
    if (token.startsWith("--") && token.includes("=")) {
      [token, inline] = [token.slice(0, token.indexOf("=")), token.slice(token.indexOf("=") + 1)];
    } else if (/^-[a-zA-Z]./.test(token) && SHORT_VALUE_FLAGS.includes(token.slice(0, 2))) {
      [token, inline] = [token.slice(0, 2), token.slice(2)];
    }
    const kind = VALUE_FLAGS[token];
    if (kind) {
      const value = inline ?? tokens[++i] ?? "";
      if (kind !== "ignore") push(kind, value);
    } else if (token.startsWith("-")) {
      flags.add(token);
    } else {
      push("url", token);
    }
  }

  const draft = newDraft();
  draft.url = opts.url?.[0] ?? "";
  if (!draft.url) throw new Error("No URL found in cURL command");

  for (const header of opts.header ?? []) {
    const colon = header.indexOf(":");
    if (colon < 0) continue;
    const key = header.slice(0, colon).trim();
    const value = header.slice(colon + 1).trim();
    if (key.toLowerCase() === "cookie") draft.cookies.push(...splitPairs(value, /;/));
    else draft.headers.push(newKeyValue({ key, value }));
  }
  for (const cookie of opts.cookie ?? []) {
    if (cookie.includes("=")) draft.cookies.push(...splitPairs(cookie, /;/));
  }
  if (opts.user?.[0]) draft.headers.push(newKeyValue({ key: "Authorization", value: `Basic ${btoa(opts.user[0])}` }));
  if (opts.agent?.[0]) draft.headers.push(newKeyValue({ key: "User-Agent", value: opts.agent[0] }));
  if (opts.referer?.[0]) draft.headers.push(newKeyValue({ key: "Referer", value: opts.referer[0] }));
  if (flags.has("-k") || flags.has("--insecure")) draft.settings.verifySsl = false;
  if (opts.timeout?.[0]) draft.settings.timeoutMs = Math.round(Number(opts.timeout[0]) * 1000) || draft.settings.timeoutMs;

  const dataParts = [
    ...(opts.data ?? []),
    ...(opts.urlencode ?? []).map((d) => {
      const eq = d.indexOf("=");
      return eq >= 0 ? `${d.slice(0, eq)}=${encodeURIComponent(d.slice(eq + 1))}` : encodeURIComponent(d);
    }),
  ];
  const data = dataParts.join("&");
  const forms = opts.form ?? [];
  const asGet = flags.has("-G") || flags.has("--get");

  if (asGet && data) {
    draft.url += (draft.url.includes("?") ? "&" : "?") + data;
  } else if (forms.length) {
    draft.body.mode = "form-data";
    draft.body.formData = forms.map((f) => {
      const eq = f.indexOf("=");
      const key = eq >= 0 ? f.slice(0, eq) : f;
      const value = eq >= 0 ? f.slice(eq + 1) : "";
      return value.startsWith("@")
        ? newKeyValue({ key, value: value.slice(1).split(";")[0], isFile: true })
        : newKeyValue({ key, value });
    });
    draft.headers = draft.headers.filter((h) => !/^content-type$/i.test(h.key) || !/multipart/i.test(h.value));
  } else if (data) {
    const contentType = draft.headers.find((h) => /^content-type$/i.test(h.key))?.value.toLowerCase() ?? "";
    const looksLikeForm = /^[^=&\s{[<]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(data);
    if (contentType.includes("x-www-form-urlencoded") || (!contentType && looksLikeForm)) {
      draft.body.mode = "url-encoded";
      draft.body.urlEncoded = data.split("&").map((pair) => {
        const eq = pair.indexOf("=");
        return newKeyValue({ key: decodeForm(eq >= 0 ? pair.slice(0, eq) : pair), value: decodeForm(eq >= 0 ? pair.slice(eq + 1) : "") });
      });
      draft.headers = draft.headers.filter((h) => !/^content-type$/i.test(h.key));
    } else {
      let rawType: RawType = "text";
      if (contentType.includes("json") || (!contentType && /^\s*[[{]/.test(data))) rawType = "json";
      else if (contentType.includes("xml")) rawType = "xml";
      else if (contentType.includes("html")) rawType = "html";
      draft.body.mode = "raw";
      draft.body.rawType = rawType;
      draft.body.raw = data;
    }
  }

  const explicit = opts.request?.[0]?.toUpperCase();
  draft.method =
    explicit ?? (flags.has("-I") || flags.has("--head") ? "HEAD" : draft.body.mode !== "none" && !asGet ? "POST" : "GET");
  draft.params = paramsFromUrl(draft.url, []);
  draft.name = draft.url.replace(/^https?:\/\//, "").split("?")[0] || draft.name;
  return draft;
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Builds a cURL command; pass a draft whose variables are already resolved. */
export function toCurl(draft: RequestDraft): string {
  const active = (rows: KeyValue[]) => rows.filter((r) => r.enabled && r.key.trim());
  const parts = ["curl"];
  const hasBody = draft.body.mode !== "none";
  if (draft.method !== "GET" || hasBody) parts.push(`-X ${draft.method}`);
  parts.push(quote(draft.url));
  const headers = active(draft.headers);
  for (const h of headers) parts.push(`-H ${quote(`${h.key}: ${h.value}`)}`);
  const cookies = active(draft.cookies);
  if (cookies.length) parts.push(`-b ${quote(cookies.map((c) => `${c.key}=${c.value}`).join("; "))}`);

  const { body } = draft;
  if (body.mode === "raw") {
    const types: Record<RawType, string> = {
      json: "application/json",
      text: "text/plain",
      xml: "application/xml",
      html: "text/html",
      javascript: "application/javascript",
    };
    if (!headers.some((h) => /^content-type$/i.test(h.key))) parts.push(`-H ${quote(`Content-Type: ${types[body.rawType]}`)}`);
    parts.push(`--data-raw ${quote(body.raw)}`);
  } else if (body.mode === "url-encoded") {
    const encoded = new URLSearchParams(active(body.urlEncoded).map((r) => [r.key, r.value])).toString();
    parts.push(`--data ${quote(encoded)}`);
  } else if (body.mode === "form-data") {
    for (const f of active(body.formData)) parts.push(`-F ${quote(`${f.key}=${f.isFile ? "@" : ""}${f.value}`)}`);
  } else if (body.mode === "binary" && body.binaryPath) {
    parts.push(`--data-binary ${quote(`@${body.binaryPath}`)}`);
  }
  if (!draft.settings.verifySsl) parts.push("-k");
  if (draft.settings.followRedirects) parts.push("-L");
  return parts.join(" \\\n  ");
}
