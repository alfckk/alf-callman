import { ask } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  ChevronRight,
  FileSpreadsheet,
  Loader2,
  PauseCircle,
  Pencil,
  Play,
  RotateCcw,
  Square,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { parseDataFile } from "../lib/data";
import { formatBytes, formatMs, methodColor, statusTone } from "../lib/format";
import { normalizeDraft } from "../lib/request";
import { type RunnerForm, sortResults, useRunner } from "../runner";
import type { Run, RunConfig, RunResult, TreeNode } from "../types";
import { childrenOf, type NestedRequest, requestsUnder, useWorkspace } from "../workspace";
import { Button, toast, toastError } from "./overlays";
import { TestResults } from "./TestResults";
import { Checkbox, EmptyState, Segmented, Switch } from "./ui";

/* ---------- Tree helpers ---------- */

function groupOptions(nodes: TreeNode[]): { node: TreeNode; depth: number }[] {
  const out: { node: TreeNode; depth: number }[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const node of childrenOf(nodes, parentId)) {
      if (node.kind === "request") continue;
      out.push({ node, depth });
      walk(node.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function runTone(run: Run): { label: string; className: string; icon: ReactNode } {
  const { summary } = run;
  switch (run.status) {
    case "running":
      return { label: "Running", className: "text-accent", icon: <Loader2 size={14} className="animate-spin" /> };
    case "completed":
      return summary.failed === 0
        ? { label: "Passed", className: "text-success", icon: <CheckCircle2 size={14} /> }
        : { label: `${summary.failed} failed`, className: "text-danger", icon: <XCircle size={14} /> };
    case "stopped":
      return { label: "Stopped on failure", className: "text-danger", icon: <PauseCircle size={14} /> };
    case "cancelled":
      return { label: "Cancelled", className: "text-muted", icon: <Ban size={14} /> };
    default:
      return { label: "Interrupted", className: "text-warning", icon: <Ban size={14} /> };
  }
}

/* ---------- View ---------- */

export function RunnerView() {
  const selectedRunId = useRunner((s) => s.selectedRunId);
  const run = useRunner((s) => s.runs.find((r) => r.id === s.selectedRunId));
  return <div className="h-full bg-panel">{selectedRunId && run ? <RunReport key={run.id} run={run} /> : <RunConfigurator />}</div>;
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[12px] font-medium text-fg">{label}</div>
      {children}
      {hint && <div className="mt-1 text-[11.5px] text-muted">{hint}</div>}
    </div>
  );
}

const numberInput =
  "h-8 w-full rounded-md border border-line bg-elevated px-2.5 font-mono text-[12.5px] outline-none focus:border-accent disabled:opacity-50";

function NumberInput({ value, min, max, disabled, onChange }: { value: number; min: number; max: number; disabled?: boolean; onChange: (v: number) => void }) {
  return (
    <input
      type="number"
      min={min}
      max={max}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Math.min(max, Math.max(min, Math.round(Number(e.target.value) || min))))}
      className={numberInput}
    />
  );
}

function RunConfigurator() {
  const nodes = useWorkspace((s) => s.nodes);
  const environments = useWorkspace((s) => s.environments);
  const activeEnvironmentId = useWorkspace((s) => s.activeEnvironmentId);
  const setActiveEnvironment = useWorkspace((s) => s.setActiveEnvironment);
  const form = useRunner((s) => s.form);
  const setForm = useRunner((s) => s.setForm);
  const start = useRunner((s) => s.start);
  const fileInput = useRef<HTMLInputElement>(null);
  const [starting, setStarting] = useState(false);

  const groups = useMemo(() => groupOptions(nodes), [nodes]);
  const requests = useMemo(() => requestsUnder(nodes, form.targetId), [nodes, form.targetId]);
  const target = nodes.find((n) => n.id === form.targetId);
  const included = requests.filter((r) => !form.excluded.includes(r.node.id));
  const iterations = form.data.length || form.iterations;

  const loadData = async (file: File) => {
    try {
      const data = parseDataFile(await file.text());
      if (data.length === 0) throw new Error("The data file has no rows");
      setForm({ data, dataName: file.name });
    } catch (err) {
      toastError(err);
    }
  };

  const run = async () => {
    if (!target) return;
    const config: RunConfig = {
      targetId: target.id,
      environmentId: activeEnvironmentId,
      requestIds: form.excluded.length ? included.map((r) => r.node.id) : null,
      iterations,
      delayMs: form.delayMs,
      concurrency: form.parallel ? form.concurrency : 1,
      stopOnFailure: form.stopOnFailure,
      data: form.data,
    };
    setStarting(true);
    try {
      await start(config);
    } catch (err) {
      toastError(err);
    } finally {
      setStarting(false);
    }
  };

  const columns = form.data.length ? Object.keys(form.data[0]) : [];

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-line px-6 py-4">
        <div className="text-[15px] font-semibold">Collection Runner</div>
        <div className="text-[12px] text-muted">
          Run every request in a collection or folder in order. Values extracted by one request are available to the next as {"{{variables}}"}.
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(300px,380px)_1fr]">
        <div className="flex min-h-0 flex-col border-r border-line">
          <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
            <Field label="Run">
              <select
                value={form.targetId ?? ""}
                onChange={(e) => setForm({ targetId: e.target.value || null, excluded: [] })}
                className={clsx(numberInput, "cursor-pointer font-sans")}
              >
                <option value="">Choose a collection or folder…</option>
                {groups.map(({ node, depth }) => (
                  <option key={node.id} value={node.id}>
                    {`${"\u00A0\u00A0\u00A0".repeat(depth)}${node.name}`}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Environment">
              <select
                value={activeEnvironmentId ?? ""}
                onChange={(e) => setActiveEnvironment(e.target.value || null)}
                className={clsx(numberInput, "cursor-pointer font-sans")}
              >
                <option value="">No environment</option>
                {environments
                  .filter((e) => e.id !== "globals")
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
              </select>
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Iterations" hint={form.data.length ? "Set by data file" : undefined}>
                <NumberInput value={iterations} min={1} max={10000} disabled={form.data.length > 0} onChange={(v) => setForm({ iterations: v })} />
              </Field>
              <Field label="Delay (ms)" hint="Wait between requests">
                <NumberInput value={form.delayMs} min={0} max={600000} onChange={(v) => setForm({ delayMs: v })} />
              </Field>
            </div>

            <Field label="Execution">
              <div className="flex items-center gap-3">
                <Segmented
                  options={[
                    { id: "sequential", label: "Sequential" },
                    { id: "parallel", label: "Parallel" },
                  ]}
                  value={form.parallel ? "parallel" : "sequential"}
                  onChange={(v) => setForm({ parallel: v === "parallel" })}
                />
                {form.parallel && (
                  <div className="flex items-center gap-2 text-[12px] text-muted">
                    <span>up to</span>
                    <div className="w-16">
                      <NumberInput value={form.concurrency} min={2} max={64} onChange={(v) => setForm({ concurrency: v })} />
                    </div>
                    <span>at once</span>
                  </div>
                )}
              </div>
              <div className="mt-1 text-[11.5px] text-muted">
                {form.parallel
                  ? "Requests within an iteration run concurrently; chained variables may not be ready yet."
                  : "Requests run one after another, in tree order."}
              </div>
            </Field>

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-[12px] font-medium">Stop on first failure</div>
                <div className="text-[11.5px] text-muted">A failed assertion, error status or network error ends the run.</div>
              </div>
              <Switch checked={form.stopOnFailure} onChange={(stopOnFailure) => setForm({ stopOnFailure })} />
            </div>

            <Field label="Data file" hint="CSV with a header row, or a JSON array of objects. Each row is one iteration; columns become variables.">
              <input
                ref={fileInput}
                type="file"
                accept=".csv,.json,text/csv,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void loadData(file);
                  e.target.value = "";
                }}
              />
              {form.data.length ? (
                <div className="rounded-md border border-line bg-elevated p-2.5">
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet size={15} className="text-accent" />
                    <span className="min-w-0 flex-1 truncate text-[12.5px]">{form.dataName}</span>
                    <span className="text-[11.5px] text-muted">{form.data.length} rows</span>
                    <button type="button" className="text-muted hover:text-danger" title="Remove data file" onClick={() => setForm({ data: [], dataName: null })}>
                      <X size={13} />
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {columns.map((c) => (
                      <span key={c} className="rounded bg-panel px-1.5 py-0.5 font-mono text-[11px] text-info">{`{{${c}}}`}</span>
                    ))}
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInput.current?.click()}
                  className="flex w-full items-center justify-center gap-2 rounded-md border border-dashed border-line py-3 text-[12px] text-muted transition-colors hover:border-accent hover:text-fg"
                >
                  <FileSpreadsheet size={14} /> Choose CSV or JSON file
                </button>
              )}
            </Field>
          </div>

          <div className="shrink-0 border-t border-line p-4">
            <button
              type="button"
              disabled={!target || included.length === 0 || starting}
              onClick={() => void run()}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent font-medium text-accent-fg shadow-sm transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
            >
              {starting ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
              {target ? `Run ${target.name}` : "Run"}
            </button>
            {target && (
              <div className="mt-2 text-center text-[11.5px] text-muted">
                {included.length} request{included.length === 1 ? "" : "s"} × {iterations} iteration{iterations === 1 ? "" : "s"} ={" "}
                {included.length * iterations} calls
              </div>
            )}
          </div>
        </div>

        <RequestPicker requests={requests} form={form} setForm={setForm} />
      </div>
    </div>
  );
}

function RequestPicker({ requests, form, setForm }: { requests: NestedRequest[]; form: RunnerForm; setForm: (patch: Partial<RunnerForm>) => void }) {
  if (!form.targetId) {
    return <EmptyState icon={<Play size={36} />} title="Choose what to run" hint="Pick a collection or folder, or right-click one in the sidebar and choose Run" />;
  }
  if (requests.length === 0) {
    return <EmptyState icon={<Play size={36} />} title="No requests here yet" hint="Add requests to this collection or folder first" />;
  }
  const includedCount = requests.filter((r) => !form.excluded.includes(r.node.id)).length;
  const toggle = (id: string, include: boolean) =>
    setForm({ excluded: include ? form.excluded.filter((e) => e !== id) : [...form.excluded, id] });

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line px-4 text-[12px]">
        <Checkbox
          checked={includedCount === requests.length}
          title="Toggle all"
          onChange={(all) => setForm({ excluded: all ? [] : requests.map((r) => r.node.id) })}
        />
        <span className="font-medium">Requests</span>
        <span className="text-muted">
          {includedCount} of {requests.length} selected
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {requests.map(({ node, path }, i) => {
          const draft = normalizeDraft(node.data);
          const included = !form.excluded.includes(node.id);
          const checks = draft.assertions.filter((a) => a.enabled).length;
          const extracts = draft.extractors.filter((x) => x.enabled && x.name).length;
          return (
            <div
              key={node.id}
              onClick={() => toggle(node.id, !included)}
              className={clsx("flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-hover", !included && "opacity-45")}
            >
              <Checkbox checked={included} onChange={(v) => toggle(node.id, v)} />
              <span className="w-5 text-right font-mono text-[11px] text-muted">{i + 1}</span>
              <span className={clsx("w-14 shrink-0 font-mono text-[11px] font-bold", methodColor(draft.method))}>{draft.method}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px]">
                  {path.length > 0 && <span className="text-muted">{path.join(" / ")} / </span>}
                  {node.name}
                </div>
                <div className="truncate font-mono text-[11px] text-muted">{draft.url || "No URL"}</div>
              </div>
              {checks > 0 && <span className="rounded bg-elevated px-1.5 py-0.5 text-[10.5px] text-muted">{checks} assert</span>}
              {extracts > 0 && <span className="rounded bg-elevated px-1.5 py-0.5 text-[10.5px] text-info">{extracts} extract</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- Report ---------- */

function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string }) {
  return (
    <div className="rounded-lg border border-line bg-elevated/50 px-3 py-2.5">
      <div className="text-[11px] uppercase tracking-wide text-muted">{label}</div>
      <div className={clsx("mt-0.5 font-mono text-[17px] font-semibold", tone)}>{value}</div>
      {sub && <div className="truncate text-[11px] text-muted">{sub}</div>}
    </div>
  );
}

type Filter = "all" | "failed" | "passed";

function RunReport({ run }: { run: Run }) {
  const results = useRunner((s) => s.results[run.id]);
  const nodes = useWorkspace((s) => s.nodes);
  const environments = useWorkspace((s) => s.environments);
  const { selectRun, start, cancel, deleteRun, setForm } = useRunner.getState();
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState<string | null>(null);

  const { summary } = run;
  const tone = runTone(run);
  const running = run.status === "running";
  const timed = summary.executed > summary.errors;
  const environment = environments.find((e) => e.id === run.environmentId)?.name;
  const sorted = useMemo(() => sortResults(results ?? []), [results]);
  const visible = sorted.filter((r) => filter === "all" || (filter === "failed" ? !r.passed : r.passed));
  const multiIteration = run.config.iterations > 1;
  const pct = (n: number) => `${summary.planned ? (n / summary.planned) * 100 : 0}%`;

  const edit = () => {
    const under = requestsUnder(nodes, run.config.targetId).map((r) => r.node.id);
    const chosen = run.config.requestIds;
    setForm({
      targetId: run.config.targetId,
      excluded: chosen ? under.filter((id) => !chosen.includes(id)) : [],
      iterations: run.config.iterations,
      delayMs: run.config.delayMs,
      parallel: run.config.concurrency > 1,
      concurrency: Math.max(2, run.config.concurrency),
      stopOnFailure: run.config.stopOnFailure,
      data: run.config.data,
      dataName: run.config.data.length ? `Data from run (${run.config.data.length} rows)` : null,
    });
    void selectRun(null);
  };

  const remove = async () => {
    if (await ask(`Delete this run of "${run.name}"?`, { title: "Delete run", kind: "warning", okLabel: "Delete" })) {
      await deleteRun(run.id).catch(toastError);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-line px-5 py-3">
        <button type="button" title="New run" onClick={() => void selectRun(null)} className="rounded-md p-1 text-muted hover:bg-hover hover:text-fg">
          <ArrowLeft size={16} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[15px] font-semibold">{run.name}</span>
            <span className={clsx("flex items-center gap-1 rounded-full bg-elevated px-2 py-0.5 text-[11.5px] font-medium", tone.className)}>
              {tone.icon}
              {tone.label}
            </span>
          </div>
          <div className="text-[11.5px] text-muted">
            {new Date(run.startedAt).toLocaleString()} · {environment ?? "No environment"} · {run.config.iterations} iteration
            {multiIteration ? "s" : ""}
            {run.config.concurrency > 1 ? ` · ${run.config.concurrency} parallel` : ""}
            {run.config.delayMs ? ` · ${run.config.delayMs} ms delay` : ""}
          </div>
        </div>
        {running ? (
          <Button variant="danger" onClick={() => void cancel(run.id).catch(toastError)}>
            <Square size={12} /> Stop
          </Button>
        ) : (
          <>
            <Button onClick={edit}>
              <Pencil size={12} /> Edit
            </Button>
            <Button
              variant="primary"
              onClick={() =>
                void start(run.config)
                  .then(() => toast(`Started ${run.name}`))
                  .catch(toastError)
              }
            >
              <RotateCcw size={12} /> Run again
            </Button>
            <Button variant="danger" onClick={() => void remove()} title="Delete run">
              <Trash2 size={12} />
            </Button>
          </>
        )}
      </div>

      <div className="shrink-0 space-y-3 px-5 pt-4">
        <div className="relative h-1.5 overflow-hidden rounded-full bg-elevated">
          <div className="absolute inset-y-0 left-0 bg-success transition-all" style={{ width: pct(summary.passed) }} />
          <div className="absolute inset-y-0 bg-danger transition-all" style={{ left: pct(summary.passed), width: pct(summary.failed) }} />
          {running && <div className="animate-indeterminate absolute inset-y-0 w-1/5 bg-accent/40" />}
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-2">
          <Stat label="Requests" value={`${summary.executed}/${summary.planned}`} sub="executed" />
          <Stat label="Passed" value={summary.passed} tone="text-success" />
          <Stat label="Failed" value={summary.failed} tone={summary.failed ? "text-danger" : undefined} sub={summary.errors ? `${summary.errors} network errors` : undefined} />
          <Stat
            label="Assertions"
            value={`${summary.assertionsPassed}/${summary.assertionsPassed + summary.assertionsFailed}`}
            tone={summary.assertionsFailed ? "text-danger" : undefined}
            sub="passed"
          />
          {timed ? (
            <>
              <Stat label="Avg time" value={formatMs(summary.avgMs)} sub={`min ${formatMs(summary.minMs)} · max ${formatMs(summary.maxMs)}`} />
              <Stat label="P95" value={formatMs(summary.p95Ms)} sub={`p50 ${formatMs(summary.p50Ms)} · p99 ${formatMs(summary.p99Ms)}`} />
            </>
          ) : (
            <>
              <Stat label="Avg time" value="—" />
              <Stat label="P95" value="—" />
            </>
          )}
          <Stat label="Duration" value={summary.durationMs > 0 ? formatMs(summary.durationMs) : "—"} />
        </div>
        <div className="flex items-center justify-between pb-1">
          <Segmented
            options={[
              { id: "all", label: `All ${sorted.length}` },
              { id: "failed", label: `Failed ${summary.failed}` },
              { id: "passed", label: `Passed ${summary.passed}` },
            ]}
            value={filter}
            onChange={setFilter}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-5 pb-5">
        {!results ? (
          <EmptyState icon={<Loader2 size={28} className="animate-spin" />} title="Loading results…" />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={running ? <Loader2 size={28} className="animate-spin" /> : <CheckCircle2 size={28} />}
            title={running ? "Waiting for the first response…" : filter === "failed" ? "Nothing failed" : "No results"}
          />
        ) : (
          <ResultList results={visible} run={run} grouped={multiIteration} expanded={expanded} onToggle={(id) => setExpanded(expanded === id ? null : id)} />
        )}
      </div>
    </div>
  );
}

function ResultList({
  results,
  run,
  grouped,
  expanded,
  onToggle,
}: {
  results: RunResult[];
  run: Run;
  grouped: boolean;
  expanded: string | null;
  onToggle: (id: string) => void;
}) {
  const rows: ReactNode[] = [];
  let iteration = -1;
  for (const r of results) {
    if (grouped && r.iteration !== iteration) {
      iteration = r.iteration;
      const data = run.config.data[r.iteration];
      rows.push(
        <div key={`it-${r.iteration}`} className="sticky top-0 z-10 flex items-center gap-2 bg-panel pb-1 pt-3 text-[11.5px]">
          <span className="font-medium text-fg">Iteration {r.iteration + 1}</span>
          {data &&
            Object.entries(data)
              .slice(0, 4)
              .map(([k, v]) => (
                <span key={k} className="truncate rounded bg-elevated px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                  {k}={v}
                </span>
              ))}
        </div>,
      );
    }
    rows.push(<ResultRow key={r.id} result={r} open={expanded === r.id} onToggle={() => onToggle(r.id)} />);
  }
  return <div className="flex flex-col gap-1 pt-1">{rows}</div>;
}

function ResultRow({ result: r, open, onToggle }: { result: RunResult; open: boolean; onToggle: () => void }) {
  const passedAssertions = r.assertions.filter((a) => a.passed).length;
  return (
    <div className={clsx("rounded-md border", open ? "border-line bg-elevated/40" : "border-transparent")}>
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-3 rounded-md px-2.5 py-1.5 text-left hover:bg-hover">
        {r.passed ? <CheckCircle2 size={15} className="shrink-0 text-success" /> : <XCircle size={15} className="shrink-0 text-danger" />}
        <span className={clsx("w-14 shrink-0 font-mono text-[11px] font-bold", methodColor(r.method))}>{r.method}</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px]">{r.name}</div>
          <div className="truncate font-mono text-[11px] text-muted">{r.url}</div>
        </div>
        {r.assertions.length > 0 && (
          <span className={clsx("shrink-0 text-[11.5px]", passedAssertions === r.assertions.length ? "text-success" : "text-danger")}>
            {passedAssertions}/{r.assertions.length} tests
          </span>
        )}
        <span className={clsx("w-12 shrink-0 text-right font-mono text-[12px] font-semibold", statusTone(r.status))}>{r.status ?? "ERR"}</span>
        <span className="w-16 shrink-0 text-right font-mono text-[12px] text-muted">{r.timing ? formatMs(r.timing.total) : "—"}</span>
        <span className="w-16 shrink-0 text-right font-mono text-[12px] text-muted">{r.bodySize != null ? formatBytes(r.bodySize) : "—"}</span>
        <ChevronRight size={14} className={clsx("shrink-0 text-muted transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="space-y-3 border-t border-line px-3 py-3">
          {r.error && <div className="select-text rounded-md bg-danger/10 px-2.5 py-1.5 font-mono text-[12px] text-danger">{r.error}</div>}
          {(r.assertions.length > 0 || r.extracted.length > 0) && <TestResults assertions={r.assertions} extracted={r.extracted} />}
          {!r.error && r.assertions.length === 0 && (
            <div className="text-[12px] text-muted">
              No assertions: {r.passed ? "passed because the status is below 400." : "failed because of the error status."}
            </div>
          )}
          {r.bodyExcerpt && (
            <div>
              <div className="mb-1 text-[11.5px] font-medium uppercase tracking-wide text-muted">Response body</div>
              <pre className="max-h-64 select-text overflow-auto whitespace-pre-wrap break-all rounded-md border border-line bg-base p-2.5 font-mono text-[11.5px]">
                {r.bodyExcerpt}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
