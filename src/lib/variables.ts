import type { Environment, KeyValue, RequestDraft, TreeNode } from "../types";
import { GLOBALS_ID } from "../types";
import { normalizeGroup } from "./request";

export const DYNAMIC_VARIABLES = ["$guid", "$uuid", "$randomUUID", "$timestamp", "$timestampMs", "$randomInt"];

export type VariableSource = "global" | "collection" | "environment";
export type Scope = Map<string, { value: string; source: VariableSource }>;

function addRows(scope: Scope, rows: KeyValue[], source: VariableSource) {
  for (const r of rows) {
    if (r.enabled && r.key.trim()) scope.set(r.key.trim(), { value: r.value, source });
  }
}

/** Mirrors the backend precedence: globals < collection/folders (outermost first) < environment. */
export function buildScope(
  nodes: TreeNode[],
  environments: Environment[],
  nodeId: string | undefined,
  environmentId: string | null,
): Scope {
  const scope: Scope = new Map();
  addRows(scope, environments.find((e) => e.id === GLOBALS_ID)?.variables ?? [], "global");

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const chain: TreeNode[] = [];
  for (let n = nodeId ? byId.get(nodeId) : undefined; n; n = n.parentId ? byId.get(n.parentId) : undefined) {
    if (n.kind !== "request") chain.unshift(n);
  }
  for (const group of chain) addRows(scope, normalizeGroup(group.data).variables, "collection");

  if (environmentId && environmentId !== GLOBALS_ID) {
    addRows(scope, environments.find((e) => e.id === environmentId)?.variables ?? [], "environment");
  }
  return scope;
}

export interface Segment {
  text: string;
  variable?: { name: string; resolved: boolean };
}

/** Splits text into plain and `{{variable}}` segments for highlighting. */
export function tokenize(text: string, scope: Scope): Segment[] {
  const segments: Segment[] = [];
  const re = /\{\{([^{}]*)\}\}/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) segments.push({ text: text.slice(last, m.index) });
    const name = m[1].trim();
    segments.push({ text: m[0], variable: { name, resolved: scope.has(name) || DYNAMIC_VARIABLES.includes(name) } });
    last = m.index + m[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });
  return segments;
}

/** Headers inherited from the collection and folders above `nodeId`, outermost first. */
export function inheritedHeaders(nodes: TreeNode[], nodeId: string | undefined): KeyValue[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const chain: TreeNode[] = [];
  for (let n = nodeId ? byId.get(nodeId) : undefined; n; n = n.parentId ? byId.get(n.parentId) : undefined) {
    if (n.kind !== "request") chain.unshift(n);
  }
  return chain.flatMap((g) => normalizeGroup(g.data).headers.filter((h) => h.enabled && h.key.trim()));
}

/** Resolves variables throughout a draft and merges inherited headers, as the backend does. */
export function resolveDraft(draft: RequestDraft, scope: Scope, inherited: KeyValue[] = []): RequestDraft {
  const sub = (s: string) => substitute(s, scope);
  const rows = (list: KeyValue[]) => list.map((r) => ({ ...r, key: sub(r.key), value: sub(r.value) }));
  const own = rows(draft.headers);
  const parents = rows(inherited).filter((h) => !own.some((o) => o.enabled && o.key.toLowerCase() === h.key.toLowerCase()));
  return {
    ...draft,
    url: sub(draft.url),
    headers: [...parents, ...own],
    cookies: rows(draft.cookies),
    body: {
      ...draft.body,
      raw: sub(draft.body.raw),
      urlEncoded: rows(draft.body.urlEncoded),
      formData: rows(draft.body.formData),
      binaryPath: sub(draft.body.binaryPath),
    },
  };
}

/** Resolves known variables for previews; dynamic variables are shown as placeholders. */
export function substitute(text: string, scope: Scope): string {
  let current = text;
  for (let i = 0; i < 5 && current.includes("{{"); i++) {
    const next = current.replace(/\{\{([^{}]*)\}\}/g, (match, raw: string) => {
      const name = raw.trim();
      return scope.get(name)?.value ?? match;
    });
    if (next === current) break;
    current = next;
  }
  return current;
}
