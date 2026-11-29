import clsx from "clsx";
import { AlertTriangle, Check, Copy, FileWarning, Loader2, Rocket, WrapText } from "lucide-react";
import { useMemo, useState } from "react";
import { bodyLanguage, formatBytes, formatMs, prettyBody, statusTone } from "../lib/format";
import type { Tab } from "../store";
import type { HttpResponse, Timing } from "../types";
import { CodeEditor } from "./CodeEditor";
import { RequestHistory } from "./RequestHistory";
import { TestResults } from "./TestResults";
import { EmptyState, IconButton, Kbd, Segmented, TabStrip } from "./ui";

type Section = "body" | "headers" | "cookies" | "tests" | "timing" | "history";
type BodyView = "pretty" | "raw" | "preview";

export function ResponsePanel({ tab }: { tab: Tab }) {
  const [section, setSection] = useState<Section>("body");
  const { response, error, tests } = tab;
  const loading = !!tab.inFlightId;
  const testCount = tests ? tests.assertions.length + tests.extracted.length : 0;
  const failedTests = tests?.assertions.filter((a) => !a.passed).length ?? 0;
  const hasResponse = !!response && !error;
  const shown: Section = !hasResponse && section !== "history" ? "body" : section;

  return (
    <div className="relative flex h-full flex-col bg-panel">
      {loading && (
        <div className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-accent/20">
          <div className="animate-indeterminate h-full w-2/5 bg-accent" />
        </div>
      )}

      <TabStrip<Section>
        items={
          hasResponse
            ? [
                { id: "body", label: "Body" },
                { id: "headers", label: "Headers", count: response.headers.length },
                { id: "cookies", label: "Cookies", count: response.cookies.length },
                ...(testCount > 0
                  ? [{ id: "tests" as const, label: failedTests ? `Tests · ${failedTests} failed` : "Tests", count: testCount }]
                  : []),
                { id: "timing", label: "Timing" },
                { id: "history", label: "History" },
              ]
            : [
                { id: "body", label: "Response" },
                { id: "history", label: "History" },
              ]
        }
        active={shown}
        onChange={setSection}
        right={hasResponse && shown !== "history" && <ResponseMeta response={response} />}
      />

      {shown === "history" ? (
        <div className="min-h-0 flex-1">
          <RequestHistory tab={tab} />
        </div>
      ) : hasResponse ? (
        <>
          <div className={clsx("min-h-0 flex-1 transition-opacity", loading && "opacity-50")}>
            {section === "body" && <BodyView response={response} />}
            {section === "headers" && (
              <Table rows={response.headers.map((h) => [h.name, h.value])} columns={["Name", "Value"]} />
            )}
            {section === "cookies" && <CookiesView response={response} />}
            {section === "tests" && tests && (
              <div className="h-full overflow-auto p-3">
                <TestResults assertions={tests.assertions} extracted={tests.extracted} savedTo={tab.savedTo} />
              </div>
            )}
            {section === "timing" && <TimingView response={response} />}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1">
          {error ? (
            <EmptyState
              icon={<AlertTriangle size={36} className="text-danger" />}
              title="Could not send request"
              hint={<span className="font-mono text-danger/90">{error}</span>}
            />
          ) : loading ? (
            <EmptyState icon={<Loader2 size={32} className="animate-spin" />} title="Sending request…" />
          ) : (
            <EmptyState
              icon={<Rocket size={40} />}
              title="Enter a URL and send the request"
              hint={
                <span>
                  Press <Kbd>⌘</Kbd> <Kbd>Enter</Kbd> to send
                </span>
              }
            />
          )}
        </div>
      )}
    </div>
  );
}

function ResponseMeta({ response }: { response: HttpResponse }) {
  return (
    <div className="flex items-center gap-3 font-mono text-[12px]">
      <span className={clsx("font-semibold", statusTone(response.status))}>
        {response.status} {response.statusText}
      </span>
      <span className="group relative cursor-default text-muted">
        <span className="text-success">{formatMs(response.timing.total)}</span>
        <div className="pointer-events-none absolute right-0 top-6 z-20 w-72 rounded-lg border border-line bg-panel p-3 opacity-0 shadow-xl transition-opacity group-hover:opacity-100">
          <Waterfall timing={response.timing} compact />
        </div>
      </span>
      <span className="text-muted" title={`Headers ${formatBytes(response.headerSize)} · Body ${formatBytes(response.bodySize)}`}>
        {formatBytes(response.bodySize + response.headerSize)}
      </span>
    </div>
  );
}

function BodyView({ response }: { response: HttpResponse }) {
  const language = bodyLanguage(response.contentType, response.body);
  const [view, setView] = useState<BodyView>("pretty");
  const [copied, setCopied] = useState(false);
  const pretty = useMemo(() => prettyBody(response.body, response.contentType), [response]);

  if (response.bodyIsBinary) {
    return (
      <EmptyState
        icon={<FileWarning size={32} />}
        title="Binary response"
        hint={`${response.contentType || "Unknown type"} · ${formatBytes(response.bodySize)}`}
      />
    );
  }

  const copy = async () => {
    await navigator.clipboard.writeText(response.body);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 px-3">
        <Segmented
          options={[
            { id: "pretty", label: "Pretty" },
            { id: "raw", label: "Raw" },
            ...(language === "html" ? [{ id: "preview" as const, label: "Preview" }] : []),
          ]}
          value={view}
          onChange={setView}
        />
        <span className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-muted">{language}</span>
        {response.bodyTruncated && <span className="text-[11.5px] text-warning">Body truncated for display</span>}
        <IconButton className="ml-auto" title="Copy body" onClick={copy}>
          {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 border-t border-line">
        {view === "preview" ? (
          <iframe title="Preview" sandbox="" srcDoc={response.body} className="h-full w-full bg-white" />
        ) : view === "raw" ? (
          <CodeEditor value={response.body} readOnly />
        ) : (
          <CodeEditor value={pretty} language={language} readOnly />
        )}
      </div>
    </div>
  );
}

function Table({ columns, rows }: { columns: string[]; rows: string[][] }) {
  if (rows.length === 0) return <EmptyState icon={<WrapText size={28} />} title="Nothing to show" />;
  return (
    <div className="h-full overflow-auto p-3">
      <table className="w-full border-collapse overflow-hidden rounded-md text-left font-mono text-[12px]">
        <thead>
          <tr className="text-[11px] uppercase tracking-wide text-muted">
            {columns.map((c) => (
              <th key={c} className="border border-line bg-elevated px-2 py-1.5 font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="hover:bg-elevated/60">
              {row.map((cell, j) => (
                <td key={j} className={clsx("select-text break-all border border-line px-2 py-1.5 align-top", j === 0 && "text-info")}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CookiesView({ response }: { response: HttpResponse }) {
  return (
    <Table
      columns={["Name", "Value", "Domain", "Path", "Expires", "HttpOnly", "Secure"]}
      rows={response.cookies.map((c) => [
        c.name,
        c.value,
        c.domain ?? "",
        c.path ?? "",
        c.expires ?? (c.maxAge ? `max-age ${c.maxAge}` : "Session"),
        c.httpOnly ? "✓" : "",
        c.secure ? "✓" : "",
      ])}
    />
  );
}

const PHASES: { key: keyof Timing; label: string; color: string }[] = [
  { key: "dns", label: "DNS Lookup", color: "bg-phase-dns" },
  { key: "tcp", label: "TCP Connect", color: "bg-phase-tcp" },
  { key: "tls", label: "TLS Handshake", color: "bg-phase-tls" },
  { key: "ttfb", label: "Waiting (TTFB)", color: "bg-phase-ttfb" },
  { key: "download", label: "Content Download", color: "bg-phase-download" },
];

function Waterfall({ timing, compact = false }: { timing: Timing; compact?: boolean }) {
  const total = Math.max(timing.total, 0.001);
  let offset = 0;
  return (
    <div className={clsx("flex flex-col", compact ? "gap-1.5" : "gap-2.5")}>
      {PHASES.map((phase) => {
        const value = timing[phase.key];
        const left = (offset / total) * 100;
        const width = Math.max((value / total) * 100, value > 0 ? 0.5 : 0);
        offset += value;
        return (
          <div key={phase.key} className={clsx("grid items-center gap-3", compact ? "grid-cols-[110px_1fr_56px]" : "grid-cols-[140px_1fr_80px]")}>
            <span className="text-[11.5px] text-muted">{phase.label}</span>
            <div className={clsx("relative rounded bg-elevated", compact ? "h-2" : "h-3")}>
              <div className={clsx("absolute inset-y-0 rounded", phase.color)} style={{ left: `${left}%`, width: `${width}%` }} />
            </div>
            <span className="text-right font-mono text-[11.5px]">{formatMs(value)}</span>
          </div>
        );
      })}
      <div
        className={clsx(
          "grid items-center gap-3 border-t border-line pt-2 font-medium",
          compact ? "grid-cols-[110px_1fr_56px]" : "grid-cols-[140px_1fr_80px]",
        )}
      >
        <span className="text-[11.5px]">Total</span>
        <span />
        <span className="text-right font-mono text-[11.5px] text-success">{formatMs(timing.total)}</span>
      </div>
    </div>
  );
}

function TimingView({ response }: { response: HttpResponse }) {
  const facts = [
    ["Remote address", response.remoteAddr || "—"],
    ["HTTP version", response.httpVersion || "—"],
    ["Final URL", response.finalUrl],
    ["Redirects", `${response.redirectCount}${response.timing.redirect ? ` (${formatMs(response.timing.redirect)})` : ""}`],
    // libcurl does not report request size for HTTP/2.
    ["Request size", response.requestSize ? formatBytes(response.requestSize) : "—"],
    ["Response size", `${formatBytes(response.headerSize)} headers + ${formatBytes(response.bodySize)} body`],
  ];
  return (
    <div className="h-full overflow-auto p-5">
      <div className="max-w-3xl">
        <Waterfall timing={response.timing} />
        <dl className="mt-6 grid grid-cols-[140px_1fr] gap-x-3 gap-y-2 text-[12px]">
          {facts.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{k}</dt>
              <dd className="select-text break-all font-mono">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
