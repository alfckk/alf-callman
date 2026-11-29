import clsx from "clsx";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { isUnary, OPS, SOURCES, sourceHasPath } from "../lib/checks";
import { newAssertion, newExtractor } from "../lib/request";
import type { Assertion, Extractor, RequestDraft } from "../types";
import { Checkbox, IconButton } from "./ui";

const cell = "h-8 min-w-0 bg-transparent px-2 font-mono text-[12.5px] outline-none placeholder:text-muted/50 focus:bg-elevated";
const select = "h-8 min-w-0 cursor-pointer bg-transparent px-1.5 text-[12px] outline-none hover:bg-hover";

const PRESETS: { label: string; make: () => Assertion }[] = [
  { label: "Status is 200", make: () => newAssertion({ source: "status", op: "eq", expected: "200" }) },
  { label: "Status < 400", make: () => newAssertion({ source: "status", op: "lt", expected: "400" }) },
  { label: "Time < 1000 ms", make: () => newAssertion({ source: "responseTime", op: "lt", expected: "1000" }) },
  { label: "JSON field exists", make: () => newAssertion({ source: "jsonBody", op: "exists", path: "" }) },
  {
    label: "Content-Type is JSON",
    make: () => newAssertion({ source: "header", path: "Content-Type", op: "contains", expected: "json" }),
  },
];

function Section({ title, hint, action, children }: { title: string; hint: string; action: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-5">
      <div className="mb-1.5 flex items-end justify-between gap-3">
        <div>
          <div className="text-[12.5px] font-medium text-fg">{title}</div>
          <div className="text-[11.5px] text-muted">{hint}</div>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex shrink-0 items-center gap-1 rounded-md border border-line px-2 py-1 text-[11.5px] text-muted hover:bg-hover hover:text-fg"
    >
      <Plus size={12} /> {children}
    </button>
  );
}

function SourceSelect({ value, onChange }: { value: Assertion["source"]; onChange: (v: Assertion["source"]) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as Assertion["source"])} className={clsx(select, "border-l border-line")}>
      {SOURCES.map((s) => (
        <option key={s.id} value={s.id} className="bg-panel">
          {s.label}
        </option>
      ))}
    </select>
  );
}

function PathInput({ source, value, onChange }: { source: Assertion["source"]; value: string; onChange: (v: string) => void }) {
  const hint = SOURCES.find((s) => s.id === source)?.pathHint;
  return sourceHasPath(source) ? (
    <input className={clsx(cell, "border-l border-line")} spellCheck={false} placeholder={hint} value={value} onChange={(e) => onChange(e.target.value)} />
  ) : (
    <div className="border-l border-line" />
  );
}

export function TestsEditor({ draft, update }: { draft: RequestDraft; update: (fn: (d: RequestDraft) => RequestDraft) => void }) {
  const setAssertions = (fn: (rows: Assertion[]) => Assertion[]) => update((d) => ({ ...d, assertions: fn(d.assertions) }));
  const setExtractors = (fn: (rows: Extractor[]) => Extractor[]) => update((d) => ({ ...d, extractors: fn(d.extractors) }));
  const patchAssertion = (id: string, patch: Partial<Assertion>) => setAssertions((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const patchExtractor = (id: string, patch: Partial<Extractor>) => setExtractors((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const [added, setAdded] = useState<string | null>(null);
  const addExtractor = () => {
    const x = newExtractor();
    setAdded(x.id);
    setExtractors((rows) => [...rows, x]);
  };

  return (
    <div className="h-full overflow-auto px-3 pb-4 pt-2">
      <Section
        title="Assertions"
        hint="Checked after every send and in collection runs. Expected values can use {{variables}}."
        action={<AddButton onClick={() => setAssertions((rows) => [...rows, newAssertion()])}>Assertion</AddButton>}
      >
        <div className="mb-2 flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => setAssertions((rows) => [...rows, p.make()])}
              className="rounded-full border border-dashed border-line px-2.5 py-0.5 text-[11.5px] text-muted transition-colors hover:border-accent hover:text-fg"
            >
              + {p.label}
            </button>
          ))}
        </div>
        {draft.assertions.length > 0 && (
          <div className="overflow-hidden rounded-md border border-line">
            {draft.assertions.map((a, i) => (
              <div
                key={a.id}
                className={clsx(
                  "group grid grid-cols-[32px_150px_1.2fr_120px_1fr_32px]",
                  i > 0 && "border-t border-line",
                  !a.enabled && "opacity-50",
                )}
              >
                <div className="flex items-center justify-center">
                  <Checkbox checked={a.enabled} onChange={(enabled) => patchAssertion(a.id, { enabled })} />
                </div>
                <SourceSelect value={a.source} onChange={(source) => patchAssertion(a.id, { source })} />
                <PathInput source={a.source} value={a.path} onChange={(path) => patchAssertion(a.id, { path })} />
                <select
                  value={a.op}
                  onChange={(e) => patchAssertion(a.id, { op: e.target.value as Assertion["op"] })}
                  className={clsx(select, "border-l border-line")}
                >
                  {OPS.map((o) => (
                    <option key={o.id} value={o.id} className="bg-panel">
                      {o.label}
                    </option>
                  ))}
                </select>
                {isUnary(a.op) ? (
                  <div className="border-l border-line" />
                ) : (
                  <input
                    className={clsx(cell, "border-l border-line")}
                    spellCheck={false}
                    placeholder="Expected"
                    value={a.expected}
                    onChange={(e) => patchAssertion(a.id, { expected: e.target.value })}
                  />
                )}
                <div className="flex items-center justify-center border-l border-line">
                  <IconButton className="h-6 w-6 opacity-0 group-hover:opacity-100" title="Remove" onClick={() => setAssertions((rows) => rows.filter((r) => r.id !== a.id))}>
                    <Trash2 size={13} />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title="Extract variables"
        hint="Save values from the response. Runs pass them to later requests; a manual send saves them to the active environment (or Globals)."
        action={<AddButton onClick={addExtractor}>Variable</AddButton>}
      >
        {draft.extractors.length > 0 && (
          <div className="overflow-hidden rounded-md border border-line">
            {draft.extractors.map((x, i) => (
              <div
                key={x.id}
                className={clsx("group grid grid-cols-[32px_1fr_28px_150px_1.4fr_32px]", i > 0 && "border-t border-line", !x.enabled && "opacity-50")}
              >
                <div className="flex items-center justify-center">
                  <Checkbox checked={x.enabled} onChange={(enabled) => patchExtractor(x.id, { enabled })} />
                </div>
                <input
                  className={clsx(cell, "border-l border-line text-info")}
                  spellCheck={false}
                  placeholder="variableName"
                  autoFocus={x.id === added}
                  value={x.name}
                  onChange={(e) => patchExtractor(x.id, { name: e.target.value.replace(/[{}\s]/g, "") })}
                />
                <div className="flex items-center justify-center text-muted">
                  <ArrowLeft size={13} />
                </div>
                <SourceSelect value={x.source} onChange={(source) => patchExtractor(x.id, { source })} />
                <PathInput source={x.source} value={x.path} onChange={(path) => patchExtractor(x.id, { path })} />
                <div className="flex items-center justify-center border-l border-line">
                  <IconButton className="h-6 w-6 opacity-0 group-hover:opacity-100" title="Remove" onClick={() => setExtractors((rows) => rows.filter((r) => r.id !== x.id))}>
                    <Trash2 size={13} />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
