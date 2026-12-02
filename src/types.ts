export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

export interface KeyValue {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
  isFile?: boolean;
}

export type BodyMode = "none" | "raw" | "url-encoded" | "form-data" | "binary";
export type RawType = "json" | "text" | "xml" | "html" | "javascript";

export interface RequestSettings {
  timeoutMs: number;
  followRedirects: boolean;
  verifySsl: boolean;
  useCookieJar: boolean;
}

/** Editor-side request: keeps the data for every body mode so switching modes is lossless. */
export interface RequestDraft {
  name: string;
  method: string;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  cookies: KeyValue[];
  body: {
    mode: BodyMode;
    rawType: RawType;
    raw: string;
    urlEncoded: KeyValue[];
    formData: KeyValue[];
    binaryPath: string;
  };
  settings: RequestSettings;
  assertions: Assertion[];
  extractors: Extractor[];
}

/** Where an assertion or extractor reads its value from. */
export type CheckSource = "status" | "responseTime" | "bodySize" | "header" | "cookie" | "jsonBody" | "body";

export type AssertionOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "notContains"
  | "exists"
  | "notExists"
  | "matches";

export interface Assertion {
  id: string;
  enabled: boolean;
  source: CheckSource;
  path: string;
  op: AssertionOp;
  expected: string;
}

export interface Extractor {
  id: string;
  enabled: boolean;
  /** Variable the value is stored in. */
  name: string;
  source: CheckSource;
  path: string;
}

export interface AssertionResult {
  source: CheckSource;
  path: string;
  op: AssertionOp;
  expected: string;
  actual: string | null;
  passed: boolean;
  error: string | null;
}

export interface Extracted {
  name: string;
  value: string | null;
}

export interface TestReport {
  assertions: AssertionResult[];
  extracted: Extracted[];
}

export interface SendResult {
  response: HttpResponse;
  tests: TestReport;
  /** Environment that extracted values were written to. */
  savedTo: string | null;
}

export interface RunConfig {
  targetId: string;
  environmentId: string | null;
  requestIds: string[] | null;
  iterations: number;
  delayMs: number;
  concurrency: number;
  stopOnFailure: boolean;
  data: Record<string, string>[];
}

export type RunStatus = "running" | "completed" | "stopped" | "cancelled" | "interrupted";

export interface RunSummary {
  planned: number;
  executed: number;
  passed: number;
  failed: number;
  errors: number;
  assertionsPassed: number;
  assertionsFailed: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  durationMs: number;
}

export interface Run {
  id: string;
  targetId: string;
  name: string;
  environmentId: string | null;
  status: RunStatus;
  startedAt: number;
  finishedAt: number | null;
  config: RunConfig;
  summary: RunSummary;
}

export interface RunResult {
  id: string;
  iteration: number;
  index: number;
  requestId: string;
  name: string;
  method: string;
  url: string;
  startedAt: number;
  status: number | null;
  error: string | null;
  timing: Timing | null;
  bodySize: number | null;
  assertions: AssertionResult[];
  extracted: Extracted[];
  passed: boolean;
  bodyExcerpt: string | null;
}

export type RunEvent =
  | { type: "started"; run: Run }
  | { type: "result"; runId: string; result: RunResult; summary: RunSummary }
  | { type: "finished"; run: Run };

type WireKeyValue = Pick<KeyValue, "key" | "value" | "enabled"> & { isFile?: boolean };

export type WireBody =
  | { type: "none" }
  | { type: "raw"; contentType: string; text: string }
  | { type: "url-encoded"; fields: WireKeyValue[] }
  | { type: "form-data"; fields: WireKeyValue[] }
  | { type: "binary"; path: string };

/** Payload sent to the Rust engine. */
export interface WireRequest {
  id: string;
  method: string;
  url: string;
  headers: WireKeyValue[];
  cookies: WireKeyValue[];
  body: WireBody;
  settings: RequestSettings;
}

export interface Timing {
  dns: number;
  tcp: number;
  tls: number;
  ttfb: number;
  download: number;
  redirect: number;
  total: number;
}

export interface ResponseCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: string;
  maxAge?: string;
  sameSite?: string;
  httpOnly: boolean;
  secure: boolean;
}

export interface HttpResponse {
  status: number;
  statusText: string;
  httpVersion: string;
  headers: { name: string; value: string }[];
  cookies: ResponseCookie[];
  contentType: string;
  body: string;
  bodyIsBinary: boolean;
  bodyTruncated: boolean;
  bodySize: number;
  headerSize: number;
  requestSize: number;
  timing: Timing;
  remoteAddr: string;
  finalUrl: string;
  redirectCount: number;
}

export type NodeKind = "collection" | "folder" | "request";

/** Shared settings on collections and folders, inherited by everything inside them. */
export interface GroupData {
  /** Prefixed onto request paths that start with `/`, and available as `{{baseUrl}}`. */
  baseUrl: string;
  variables: KeyValue[];
  headers: KeyValue[];
}

export interface TreeNode {
  id: string;
  parentId: string | null;
  kind: NodeKind;
  name: string;
  sort: number;
  /** `RequestDraft` for requests, `GroupData` for collections and folders. */
  data: unknown;
}

export interface ImportNode {
  kind: NodeKind;
  name: string;
  data?: RequestDraft | GroupData;
  children?: ImportNode[];
}

export interface Environment {
  id: string;
  name: string;
  sort: number;
  variables: KeyValue[];
}

export const GLOBALS_ID = "globals";

export interface StoredCookie {
  domain: string;
  includeSubdomains: boolean;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires: number;
  name: string;
  value: string;
}

export interface HistoryEntry {
  id: string;
  requestId: string | null;
  createdAt: number;
  method: string;
  url: string;
  status: number | null;
  error: string | null;
  totalMs: number | null;
  bodySize: number | null;
  /** Set when the execution was part of a collection run. */
  runId: string | null;
  request: WireRequest;
}

export interface LoadConfig {
  concurrency: number;
  /** 0 = no limit */
  requests: number;
  /** 0 = no limit */
  durationSecs: number;
}

export interface LoadCount {
  label: string;
  count: number;
}

export interface LoadBucket {
  second: number;
  requests: number;
  failed: number;
  avgMs: number;
}

export interface LoadSnapshot {
  id: string;
  status: "running" | "completed" | "cancelled";
  startedAt: number;
  elapsedMs: number;
  config: LoadConfig;
  completed: number;
  succeeded: number;
  failed: number;
  errors: number;
  rps: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
  bytes: number;
  statusCodes: LoadCount[];
  errorMessages: LoadCount[];
  timeline: LoadBucket[];
}
