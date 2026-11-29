import clsx from "clsx";
import { CheckCircle2, CircleDashed, Variable, XCircle } from "lucide-react";
import { describeAssertion } from "../lib/checks";
import type { AssertionResult, Extracted } from "../types";

export function TestResults({
  assertions,
  extracted,
  savedTo,
}: {
  assertions: AssertionResult[];
  extracted: Extracted[];
  /** Environment the extracted values were written to, shown as a note. */
  savedTo?: string | null;
}) {
  if (assertions.length === 0 && extracted.length === 0) {
    return <div className="py-2 text-[12px] text-muted">No assertions or extractors on this request.</div>;
  }
  const passed = assertions.filter((a) => a.passed).length;
  return (
    <div className="flex flex-col gap-4">
      {assertions.length > 0 && (
        <div>
          <div className="mb-1.5 flex items-center gap-2 text-[11.5px] text-muted">
            <span className="font-medium uppercase tracking-wide">Assertions</span>
            <span className={passed === assertions.length ? "text-success" : "text-danger"}>
              {passed}/{assertions.length} passed
            </span>
          </div>
          <div className="overflow-hidden rounded-md border border-line">
            {assertions.map((a, i) => (
              <div key={i} className={clsx("flex items-start gap-2 px-2.5 py-1.5", i > 0 && "border-t border-line")}>
                {a.passed ? (
                  <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-success" />
                ) : (
                  <XCircle size={14} className="mt-0.5 shrink-0 text-danger" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="select-text break-all font-mono text-[12px]">{describeAssertion(a)}</div>
                  {!a.passed && (
                    <div className="select-text break-all text-[11.5px] text-danger/90">
                      {a.error ?? `Actual: ${a.actual ?? "—"}`}
                      {a.error && a.actual != null && ` (actual: ${a.actual})`}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {extracted.length > 0 && (
        <div>
          <div className="mb-1.5 flex items-center gap-2 text-[11.5px] text-muted">
            <span className="font-medium uppercase tracking-wide">Extracted variables</span>
            {savedTo && <span>saved to {savedTo}</span>}
          </div>
          <div className="overflow-hidden rounded-md border border-line">
            {extracted.map((x, i) => (
              <div key={i} className={clsx("grid grid-cols-[18px_minmax(120px,auto)_1fr] items-start gap-2 px-2.5 py-1.5", i > 0 && "border-t border-line")}>
                {x.value != null ? (
                  <Variable size={14} className="mt-0.5 text-info" />
                ) : (
                  <CircleDashed size={14} className="mt-0.5 text-warning" />
                )}
                <span className="font-mono text-[12px] text-info">{`{{${x.name}}}`}</span>
                <span className={clsx("select-text break-all font-mono text-[12px]", x.value == null && "text-warning")}>
                  {x.value ?? "not found"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
