import type { AssertionOp, CheckSource } from "../types";

export const SOURCES: { id: CheckSource; label: string; pathHint?: string }[] = [
  { id: "status", label: "Status code" },
  { id: "responseTime", label: "Response time (ms)" },
  { id: "bodySize", label: "Body size (bytes)" },
  { id: "jsonBody", label: "JSON body", pathHint: "data.items[0].id" },
  { id: "header", label: "Header", pathHint: "Header name" },
  { id: "cookie", label: "Cookie", pathHint: "Cookie name" },
  { id: "body", label: "Body text", pathHint: "Optional regex; group 1 is used" },
];

export const OPS: { id: AssertionOp; label: string; unary?: boolean }[] = [
  { id: "eq", label: "equals" },
  { id: "neq", label: "not equals" },
  { id: "lt", label: "<" },
  { id: "lte", label: "≤" },
  { id: "gt", label: ">" },
  { id: "gte", label: "≥" },
  { id: "contains", label: "contains" },
  { id: "notContains", label: "not contains" },
  { id: "exists", label: "exists", unary: true },
  { id: "notExists", label: "not exists", unary: true },
  { id: "matches", label: "matches regex" },
];

export const sourceHasPath = (source: CheckSource) => SOURCES.some((s) => s.id === source && s.pathHint);
export const isUnary = (op: AssertionOp) => OPS.some((o) => o.id === op && o.unary);

const sourceLabel = (source: CheckSource) => SOURCES.find((s) => s.id === source)?.label ?? source;
const opLabel = (op: AssertionOp) => OPS.find((o) => o.id === op)?.label ?? op;

/** Human-readable assertion, e.g. `JSON body data.id equals 42`. */
export function describeAssertion(a: { source: CheckSource; path: string; op: AssertionOp; expected: string }): string {
  const subject = sourceHasPath(a.source) && a.path.trim() ? `${sourceLabel(a.source)} ${a.path.trim()}` : sourceLabel(a.source);
  return isUnary(a.op) ? `${subject} ${opLabel(a.op)}` : `${subject} ${opLabel(a.op)} ${a.expected}`;
}
