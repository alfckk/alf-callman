import { ask } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import {
  CalendarClock,
  Clock,
  Copy,
  ExternalLink,
  FolderTree,
  Gauge,
  History,
  ListChecks,
  Plus,
  RotateCcw,
  Search,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toCurl } from "../lib/curl";
import { formatMs, formatRelativeTime, methodColor, statusTone } from "../lib/format";
import { fromWireRequest } from "../lib/request";
import { useRunner } from "../runner";
import { useApp, type View } from "../store";
import type { HistoryEntry } from "../types";
import { CollectionsView } from "./CollectionsView";
import { copyText } from "./globalMenu";
import { type MenuEntry, menuHandler, toastError } from "./overlays";
import { runTone } from "./RunnerView";
import { EmptyState, IconButton } from "./ui";

const NAV: { id: View; label: string; icon: typeof History }[] = [
  { id: "collections", label: "Collections", icon: FolderTree },
  { id: "history", label: "History", icon: History },
  { id: "runner", label: "Runner", icon: ListChecks },
  { id: "schedules", label: "Schedules", icon: CalendarClock },
  { id: "performance", label: "Performance", icon: Gauge },
];

export function Sidebar() {
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  return (
    <div className="flex h-full bg-base">
      <nav className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line py-2">
        {NAV.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            title={label}
            onClick={() => setView(id)}
            className={clsx(
              "relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors",
              view === id ? "bg-elevated text-fg" : "text-muted hover:bg-hover hover:text-fg",
            )}
          >
            {view === id && <span className="absolute -left-1.5 h-5 w-0.5 rounded-full bg-accent" />}
            <Icon size={18} />
          </button>
        ))}
      </nav>
      <div className="min-w-0 flex-1">
        {view === "history" ? (
          <HistoryView />
        ) : view === "runner" ? (
          <RunsView />
        ) : view === "collections" ? (
          <CollectionsView />
        ) : (
          <EmptyState
            icon={(() => {
              const Icon = NAV.find((n) => n.id === view)!.icon;
              return <Icon size={32} />;
            })()}
            title={`${NAV.find((n) => n.id === view)!.label} coming soon`}
            hint="Planned in an upcoming milestone"
          />
        )}
      </div>
    </div>
  );
}

function RunsView() {
  const runs = useRunner((s) => s.runs);
  const selectedRunId = useRunner((s) => s.selectedRunId);
  const { selectRun, deleteRun, loadRuns } = useRunner.getState();

  useEffect(() => {
    void loadRuns().catch(toastError);
  }, [loadRuns]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">Runs</span>
        <IconButton title="New run" onClick={() => void selectRun(null)}>
          <Plus size={15} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {runs.length === 0 && <EmptyState icon={<ListChecks size={28} />} title="No runs yet" hint="Run a collection or folder to see results here" />}
        {runs.map((run) => {
          const tone = runTone(run);
          const { summary } = run;
          return (
            <div
              key={run.id}
              role="button"
              tabIndex={0}
              onClick={() => void selectRun(run.id).catch(toastError)}
              onContextMenu={menuHandler(() => [
                { label: "Open Report", icon: <ExternalLink size={13} />, onSelect: () => void selectRun(run.id).catch(toastError) },
                {
                  label: "Run Again",
                  icon: <RotateCcw size={13} />,
                  disabled: run.status === "running",
                  onSelect: () => void useRunner.getState().start(run.config).catch(toastError),
                },
                "separator",
                {
                  label: "Delete",
                  icon: <Trash2 size={13} />,
                  danger: true,
                  disabled: run.status === "running",
                  onSelect: () => void deleteRun(run.id).catch(toastError),
                },
              ])}
              className={clsx(
                "group flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5",
                run.id === selectedRunId ? "bg-elevated" : "hover:bg-hover",
              )}
            >
              <span className={clsx("shrink-0", tone.className)}>{tone.icon}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px]">{run.name}</div>
                <div className="flex gap-2 text-[10.5px] text-muted">
                  <span className={tone.className}>
                    {summary.passed}/{summary.planned} passed
                  </span>
                  {summary.durationMs > 0 && <span>{formatMs(summary.durationMs)}</span>}
                  <span className="ml-auto">{formatRelativeTime(run.startedAt)}</span>
                </div>
              </div>
              {run.status !== "running" && (
                <IconButton
                  className="h-6 w-6 opacity-0 group-hover:opacity-100"
                  title="Delete run"
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteRun(run.id).catch(toastError);
                  }}
                >
                  <Trash2 size={12} />
                </IconButton>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Context menu for a recorded execution. */
export function historyMenu(entry: HistoryEntry): MenuEntry[] {
  return [
    { label: "Open in New Tab", icon: <ExternalLink size={13} />, onSelect: () => useApp.getState().openHistory(entry) },
    { label: "Copy URL", icon: <Copy size={13} />, onSelect: () => void copyText(entry.url).catch(toastError) },
    {
      label: "Copy as cURL",
      icon: <Terminal size={13} />,
      onSelect: () => void copyText(toCurl(fromWireRequest(entry.request))).catch(toastError),
    },
  ];
}

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function HistoryView() {
  const history = useApp((s) => s.history);
  const refreshHistory = useApp((s) => s.refreshHistory);
  const clearHistory = useApp((s) => s.clearHistory);
  const openHistory = useApp((s) => s.openHistory);
  const [query, setQuery] = useState("");

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q ? history.filter((h) => `${h.method} ${h.url}`.toLowerCase().includes(q)) : history;
    const map = new Map<string, HistoryEntry[]>();
    for (const entry of filtered) {
      const label = dayLabel(entry.createdAt);
      map.set(label, [...(map.get(label) ?? []), entry]);
    }
    return [...map.entries()];
  }, [history, query]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">History</span>
        <IconButton
          title="Clear history"
          disabled={history.length === 0}
          onClick={async () => {
            if (await ask("Clear all request history?", { title: "Clear history", kind: "warning", okLabel: "Clear" })) {
              void clearHistory();
            }
          }}
        >
          <Trash2 size={14} />
        </IconButton>
      </div>
      <div className="px-3 pb-2">
        <div className="flex h-7 items-center gap-1.5 rounded-md border border-line bg-panel px-2 focus-within:border-accent">
          <Search size={13} className="text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter history"
            className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-muted/60"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {groups.length === 0 && (
          <EmptyState icon={<Clock size={28} />} title={query ? "No matches" : "No requests yet"} hint="Sent requests appear here" />
        )}
        {groups.map(([label, entries]) => (
          <div key={label} className="mb-2">
            <div className="px-1.5 py-1 text-[11px] font-medium text-muted">{label}</div>
            {entries.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => openHistory(entry)}
                onContextMenu={menuHandler(() => historyMenu(entry))}
                title={entry.error ?? entry.url}
                className="group flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-hover"
              >
                <span className={clsx("w-11 shrink-0 font-mono text-[10.5px] font-bold", methodColor(entry.method))}>
                  {entry.method.slice(0, 6)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-[12px]">{entry.url.replace(/^https?:\/\//, "")}</div>
                  <div className="flex gap-2 text-[10.5px] text-muted">
                    <span className={statusTone(entry.status)}>{entry.status ?? "Error"}</span>
                    {entry.totalMs != null && <span>{formatMs(entry.totalMs)}</span>}
                    <span className="ml-auto">{formatRelativeTime(entry.createdAt)}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
