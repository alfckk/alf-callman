import clsx from "clsx";
import { Ban, CheckCircle2, Loader2, Play, Square, X } from "lucide-react";
import type { ReactNode } from "react";
import { formatBytes, formatMs, statusTone } from "../lib/format";
import { defaultLoadConfig, useLoadTests } from "../loadtest";
import type { Tab } from "../store";
import type { LoadBucket, LoadSnapshot } from "../types";
import { toastError } from "./overlays";
import { Segmented } from "./ui";

const MAX_CONCURRENCY = 200;

function NumberField({ label, value, min, max, suffix, disabled, onChange }: {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted">{label}</span>
      <span className="flex h-7 items-center rounded-md border border-line bg-elevated focus-within:border-accent">
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(Math.min(max, Math.max(min, Math.round(Number(e.target.value) || min))))}
          className="h-full w-20 bg-transparent px-2 text-right font-mono text-[12.5px] outline-none disabled:opacity-50"
        />
        {suffix && <span className="pr-2 text-[11.5px] text-muted">{suffix}</span>}
      </span>
    </label>
  );
}

export function LoadTestPanel({ tab }: { tab: Tab }) {
  const config = useLoadTests((s) => s.configs[tab.id]) ?? defaultLoadConfig;
  const result = useLoadTests((s) => s.results[tab.id]);
  const { setConfig, start, stop, clear } = useLoadTests.getState();
  const running = result?.status === "running";
  const byDuration = config.durationSecs > 0;
  const set = (patch: Partial<typeof config>) => setConfig(tab.id, patch);

  return (
    <div className="h-full overflow-auto px-4 pb-4 pt-2">
      <div className="flex flex-wrap items-end gap-3">
        <NumberField label="Virtual users" value={config.concurrency} min={1} max={MAX_CONCURRENCY} disabled={running} onChange={(concurrency) => set({ concurrency })} />
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted">Stop after</span>
          <Segmented
            options={[
              { id: "requests", label: "Requests" },
              { id: "duration", label: "Duration" },
            ]}
            value={byDuration ? "duration" : "requests"}
            onChange={(mode) => (mode === "duration" ? set({ durationSecs: 10, requests: 0 }) : set({ requests: 100, durationSecs: 0 }))}
          />
        </div>
        {byDuration ? (
          <NumberField label="Duration" value={config.durationSecs} min={1} max={3600} suffix="s" disabled={running} onChange={(durationSecs) => set({ durationSecs })} />
        ) : (
          <NumberField label="Requests" value={config.requests} min={1} max={1_000_000} disabled={running} onChange={(requests) => set({ requests })} />
        )}
        <div className="ml-auto flex gap-2">
          {result && !running && (
            <button
              type="button"
              onClick={() => clear(tab.id)}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-[12.5px] text-muted hover:bg-hover hover:text-fg"
            >
              <X size={13} /> Clear
            </button>
          )}
          {running ? (
            <button
              type="button"
              onClick={() => stop(tab.id)}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-danger/50 px-4 text-[12.5px] font-medium text-danger hover:bg-danger/10"
            >
              <Square size={12} /> Stop
            </button>
          ) : (
            <button
              type="button"
              disabled={!tab.draft.url.trim()}
              onClick={() => void start(tab).catch(toastError)}
              className="flex h-8 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium text-accent-fg hover:brightness-110 disabled:opacity-50"
            >
              <Play size={12} /> Start load test
            </button>
          )}
        </div>
      </div>
      <p className="mt-2 text-[11.5px] text-muted">
        Sends the request as currently edited, repeatedly, from {config.concurrency} parallel worker{config.concurrency > 1 ? "s" : ""}. A call
        succeeds when its assertions pass (or, without assertions, on a status below 400). Load test calls are not added to history and do not
        change the cookie jar.
      </p>
      {result ? <Report result={result} /> : null}
    </div>
  );
}

function Card({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string }) {
  return (
    <div className="rounded-lg border border-line bg-elevated/40 px-3 py-2">
      <div className="text-[10.5px] uppercase tracking-wide text-muted">{label}</div>
      <div className={clsx("font-mono text-[15px]", tone)}>{value}</div>
      {sub && <div className="truncate text-[10.5px] text-muted">{sub}</div>}
    </div>
  );
}

function Report({ result: r }: { result: LoadSnapshot }) {
  const running = r.status === "running";
  const progress = r.config.requests > 0 ? r.completed / r.config.requests : r.elapsedMs / (r.config.durationSecs * 1000);
  const successRate = r.completed ? (r.succeeded / r.completed) * 100 : 0;
  const hasTimes = r.completed > r.errors;
  const ms = (v: number) => (hasTimes ? formatMs(v) : "—");

  return (
    <div className="mt-4 space-y-4">
      <div>
        <div className="mb-1.5 flex items-center gap-2 text-[12px]">
          {running ? (
            <span className="flex items-center gap-1.5 text-accent">
              <Loader2 size={13} className="animate-spin" /> Running
            </span>
          ) : r.status === "cancelled" ? (
            <span className="flex items-center gap-1.5 text-muted">
              <Ban size={13} /> Stopped
            </span>
          ) : (
            <span className="flex items-center gap-1.5 text-success">
              <CheckCircle2 size={13} /> Completed
            </span>
          )}
          <span className="text-muted">
            {(r.elapsedMs / 1000).toFixed(1)} s · {r.config.concurrency} virtual users
          </span>
          {r.config.requests > 0 && <span className="ml-auto font-mono text-muted">{r.completed} / {r.config.requests}</span>}
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-elevated">
          <div
            className={clsx("h-full transition-all", running ? "bg-accent" : r.failed ? "bg-warning" : "bg-success")}
            style={{ width: `${Math.min(running ? progress : 1, 1) * 100}%` }}
          />
        </div>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-2">
        <Card label="Requests" value={r.completed} sub={`${formatBytes(r.bytes)} received`} />
        <Card label="Throughput" value={`${r.rps.toFixed(1)}/s`} />
        <Card
          label="Success"
          value={r.completed ? `${successRate.toFixed(1)}%` : "—"}
          tone={r.failed ? "text-warning" : r.completed ? "text-success" : undefined}
          sub={r.failed ? `${r.failed} failed${r.errors ? ` · ${r.errors} errors` : ""}` : undefined}
        />
        <Card label="Avg" value={ms(r.avgMs)} sub={hasTimes ? `min ${formatMs(r.minMs)} · max ${formatMs(r.maxMs)}` : undefined} />
        <Card label="P50" value={ms(r.p50Ms)} />
        <Card label="P90" value={ms(r.p90Ms)} />
        <Card label="P95" value={ms(r.p95Ms)} />
        <Card label="P99" value={ms(r.p99Ms)} />
      </div>

      {r.timeline.length > 0 && <Timeline buckets={r.timeline} />}

      <div className="grid gap-4 md:grid-cols-2">
        {r.statusCodes.length > 0 && (
          <section>
            <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Status codes</h4>
            <div className="space-y-1">
              {r.statusCodes.map((c) => (
                <div key={c.label} className="grid grid-cols-[56px_1fr_80px] items-center gap-2 font-mono text-[12px]">
                  <span className={c.label === "Error" ? "text-danger" : statusTone(Number(c.label))}>{c.label}</span>
                  <div className="h-2 overflow-hidden rounded bg-elevated">
                    <div
                      className={clsx("h-full", c.label === "Error" || Number(c.label) >= 400 ? "bg-danger/70" : "bg-success/70")}
                      style={{ width: `${(c.count / Math.max(r.completed, 1)) * 100}%` }}
                    />
                  </div>
                  <span className="text-right text-muted">
                    {c.count} · {((c.count / Math.max(r.completed, 1)) * 100).toFixed(0)}%
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}
        {r.errorMessages.length > 0 && (
          <section>
            <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Errors</h4>
            <div className="space-y-1">
              {r.errorMessages.map((e) => (
                <div key={e.label} className="flex gap-2 text-[12px]">
                  <span className="shrink-0 font-mono text-danger">{e.count}×</span>
                  <span className="min-w-0 select-text break-words text-muted">{e.label}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

/** Requests per second (bars, failures in red) with average latency (line). */
function Timeline({ buckets }: { buckets: LoadBucket[] }) {
  const width = Math.max(buckets.length, 10);
  const height = 100;
  const maxRequests = Math.max(...buckets.map((b) => b.requests), 1);
  const maxLatency = Math.max(...buckets.map((b) => b.avgMs), 1);
  const barWidth = 0.8;
  const latencyPoints = buckets
    .filter((b) => b.requests > b.failed || b.avgMs > 0)
    .map((b) => `${b.second + 0.5},${height - (b.avgMs / maxLatency) * (height - 4)}`)
    .join(" ");

  return (
    <section>
      <div className="mb-1.5 flex items-center gap-4 text-[11px] text-muted">
        <h4 className="font-semibold uppercase tracking-wider">Timeline</h4>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-sm bg-accent/70" /> requests/s (max {maxRequests})
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-sm bg-danger/70" /> failed
        </span>
        <span className="flex items-center gap-1">
          <span className="h-0.5 w-3 bg-info" /> avg latency (max {formatMs(maxLatency)})
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="h-28 w-full rounded-md border border-line bg-elevated/30">
        {buckets.map((b) => {
          const total = (b.requests / maxRequests) * height;
          const bad = (b.failed / maxRequests) * height;
          const x = b.second + (1 - barWidth) / 2;
          return (
            <g key={b.second}>
              <title>{`${b.second}s: ${b.requests} requests, ${b.failed} failed, avg ${formatMs(b.avgMs)}`}</title>
              <rect x={x} y={height - total} width={barWidth} height={total - bad} className="fill-accent/60" />
              <rect x={x} y={height - bad} width={barWidth} height={bad} className="fill-danger/70" />
            </g>
          );
        })}
        {latencyPoints && (
          <polyline points={latencyPoints} fill="none" vectorEffect="non-scaling-stroke" strokeWidth={1.5} className="stroke-info" />
        )}
      </svg>
    </section>
  );
}
