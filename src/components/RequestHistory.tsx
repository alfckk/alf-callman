import clsx from "clsx";
import { History, ListChecks, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { formatBytes, formatMs, formatRelativeTime, statusTone } from "../lib/format";
import { percentile } from "../lib/stats";
import { useRunner } from "../runner";
import { type Tab, useApp } from "../store";
import type { HistoryEntry } from "../types";
import { menuHandler, toastError } from "./overlays";
import { historyMenu } from "./Sidebar";
import { EmptyState, IconButton } from "./ui";

const CHART_SIZE = 60;

const failed = (e: HistoryEntry) => e.status == null || e.status >= 400;

/** Past executions of the tab's saved request: manual sends and collection runs. */
export function RequestHistory({ tab }: { tab: Tab }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  // Refresh after this tab sends, or when a run finishes.
  const runsVersion = useRunner((s) => s.runs.filter((r) => r.status !== "running").length);
  const nodeId = tab.nodeId;

  const load = useCallback(() => {
    if (!nodeId) return;
    setLoading(true);
    void api
      .requestHistory(nodeId)
      .then(setEntries)
      .catch(toastError)
      .finally(() => setLoading(false));
  }, [nodeId]);

  useEffect(load, [load, tab.response, tab.error, runsVersion]);

  const stats = useMemo(() => {
    if (!entries?.length) return null;
    const times = entries.filter((e) => e.totalMs != null).map((e) => e.totalMs!);
    times.sort((a, b) => a - b);
    const ok = entries.filter((e) => !failed(e)).length;
    return {
      count: entries.length,
      successRate: (ok / entries.length) * 100,
      avg: times.length ? times.reduce((a, b) => a + b, 0) / times.length : 0,
      p95: percentile(times, 95),
    };
  }, [entries]);

  if (!nodeId) {
    return <EmptyState icon={<History size={30} />} title="Save this request to keep its history" hint="History is tracked per saved request, across sends and collection runs" />;
  }
  if (!entries) return <EmptyState icon={<RefreshCw size={24} className="animate-spin" />} title="Loading history…" />;
  if (entries.length === 0) return <EmptyState icon={<History size={30} />} title="No history yet" hint="Send this request to start recording" />;

  const chart = entries.slice(0, CHART_SIZE).reverse();
  const max = Math.max(...chart.map((e) => e.totalMs ?? 0), 1);

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-end gap-5 border-b border-line px-4 py-3">
        <Metric label="Executions" value={String(stats!.count)} />
        <Metric label="Success" value={`${stats!.successRate.toFixed(0)}%`} tone={stats!.successRate < 100 ? "text-warning" : "text-success"} />
        <Metric label="Avg" value={formatMs(stats!.avg)} />
        <Metric label="P95" value={formatMs(stats!.p95)} />
        <div className="flex h-10 min-w-0 flex-1 items-end gap-px" title={`Response times of the last ${chart.length} executions`}>
          {chart.map((e) => (
            <div
              key={e.id}
              title={`${e.status ?? "Error"} · ${e.totalMs != null ? formatMs(e.totalMs) : "no response"} · ${new Date(e.createdAt).toLocaleString()}`}
              className={clsx("min-w-[3px] max-w-3 flex-1 rounded-t-sm", failed(e) ? "bg-danger/70" : "bg-success/60")}
              style={{ height: `${Math.max(((e.totalMs ?? max) / max) * 100, 4)}%` }}
            />
          ))}
        </div>
        <IconButton title="Refresh" onClick={load}>
          <RefreshCw size={13} className={clsx(loading && "animate-spin")} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {entries.map((e) => (
          <button
            key={e.id}
            type="button"
            title="Open in a new tab"
            onClick={() => useApp.getState().openHistory(e)}
            onContextMenu={menuHandler(() => historyMenu(e))}
            className="flex w-full items-center gap-3 border-b border-line/60 px-4 py-1.5 text-left font-mono text-[12px] hover:bg-hover"
          >
            <span className={clsx("w-12 font-semibold", statusTone(e.status))}>{e.status ?? "ERR"}</span>
            <span className="w-20 text-right">{e.totalMs != null ? formatMs(e.totalMs) : "—"}</span>
            <span className="w-16 text-right text-muted">{e.bodySize != null ? formatBytes(e.bodySize) : "—"}</span>
            <span className="min-w-0 flex-1 truncate font-sans text-muted" title={e.error ?? e.url}>
              {e.error ?? e.url}
            </span>
            {e.runId && (
              <span className="flex shrink-0 items-center gap-1 rounded bg-elevated px-1.5 py-0.5 font-sans text-[10.5px] text-muted">
                <ListChecks size={11} /> Run
              </span>
            )}
            <span className="w-24 shrink-0 text-right font-sans text-[11.5px] text-muted" title={new Date(e.createdAt).toLocaleString()}>
              {formatRelativeTime(e.createdAt)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="shrink-0">
      <div className="text-[10.5px] uppercase tracking-wide text-muted">{label}</div>
      <div className={clsx("font-mono text-[14px]", tone)}>{value}</div>
    </div>
  );
}
