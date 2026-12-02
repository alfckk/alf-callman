import { open } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import { FileText, ListChecks, Paperclip, Trash2, Type } from "lucide-react";
import { useState } from "react";
import { newKeyValue, uid } from "../lib/request";
import type { KeyValue } from "../types";
import { Checkbox, IconButton, OverflowText, WrapInput } from "./ui";

function toBulkText(rows: KeyValue[]): string {
  return rows
    .filter((r) => r.key || r.value)
    .map((r) => `${r.enabled ? "" : "// "}${r.key}: ${r.value}`)
    .join("\n");
}

function fromBulkText(text: string, previous: KeyValue[]): KeyValue[] {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line, i) => {
      const disabled = line.trimStart().startsWith("//");
      const content = disabled ? line.trimStart().slice(2).trimStart() : line;
      const colon = content.indexOf(":");
      const key = (colon >= 0 ? content.slice(0, colon) : content).trim();
      const value = colon >= 0 ? content.slice(colon + 1).trim() : "";
      return { ...(previous[i] ?? newKeyValue()), key, value, enabled: !disabled, isFile: false };
    });
}

const valueInput =
  "w-full min-w-0 bg-transparent px-2 font-mono text-[12.5px] outline-none placeholder:text-muted/50 focus:bg-elevated";
const cellInput = `h-8 ${valueInput}`;

export function KeyValueEditor({
  rows,
  onChange,
  keyPlaceholder = "Key",
  valuePlaceholder = "Value",
  allowFiles = false,
}: {
  rows: KeyValue[];
  onChange: (rows: KeyValue[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  allowFiles?: boolean;
}) {
  const [bulk, setBulk] = useState(false);
  const [bulkText, setBulkText] = useState("");
  // The trailing empty row is promoted in place, so it keeps its React key (and input focus).
  const [ghostId, setGhostId] = useState(uid);

  const update = (id: string, patch: Partial<KeyValue>) => onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const remove = (id: string) => onChange(rows.filter((r) => r.id !== id));
  const appendFromGhost = (patch: Partial<KeyValue>) => {
    onChange([...rows, newKeyValue({ ...patch, id: ghostId })]);
    setGhostId(uid());
  };

  const pickFile = async (row: KeyValue) => {
    const path = await open({ multiple: false, directory: false });
    if (typeof path === "string") update(row.id, { value: path, isFile: true });
  };

  const enabledCount = rows.filter((r) => r.enabled && r.key).length;
  const allEnabled = rows.length > 0 && rows.every((r) => r.enabled);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center justify-between px-3 text-[11.5px] text-muted">
        <span>
          {enabledCount} active {enabledCount === 1 ? "entry" : "entries"}
        </span>
        <button
          type="button"
          className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-fg"
          onClick={() => {
            if (!bulk) setBulkText(toBulkText(rows));
            setBulk(!bulk);
          }}
        >
          {bulk ? <ListChecks size={13} /> : <FileText size={13} />}
          {bulk ? "Key-Value Edit" : "Bulk Edit"}
        </button>
      </div>

      {bulk ? (
        <textarea
          className="mx-3 mb-3 flex-1 resize-none rounded-md border border-line bg-elevated p-2 font-mono text-[12.5px] outline-none focus:border-accent"
          spellCheck={false}
          placeholder={"key: value\n// disabled-key: value"}
          value={bulkText}
          onChange={(e) => {
            setBulkText(e.target.value);
            onChange(fromBulkText(e.target.value, rows));
          }}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
          <div className="overflow-hidden rounded-md border border-line">
            <div className="grid grid-cols-[32px_minmax(0,1fr)_minmax(0,1.4fr)_auto] border-b border-line bg-elevated text-[11px] font-medium uppercase tracking-wide text-muted">
              <div className="flex items-center justify-center">
                {rows.length > 0 && (
                  <Checkbox
                    checked={allEnabled}
                    title="Toggle all"
                    onChange={(v) => onChange(rows.map((r) => ({ ...r, enabled: v })))}
                  />
                )}
              </div>
              <div className="border-l border-line px-2 py-1.5">Key</div>
              <div className="border-l border-line px-2 py-1.5">Value</div>
              <div className={clsx("border-l border-line", allowFiles ? "w-[60px]" : "w-[32px]")} />
            </div>

            {[...rows, null].map((row, i) => {
              return (
                <div
                  key={row?.id ?? ghostId}
                  className={clsx(
                    "group grid grid-cols-[32px_minmax(0,1fr)_minmax(0,1.4fr)_auto] border-line",
                    i < rows.length && "border-b",
                    row && !row.enabled && "opacity-50",
                  )}
                >
                  <div className="flex items-center justify-center">
                    {row && <Checkbox checked={row.enabled} onChange={(v) => update(row.id, { enabled: v })} />}
                  </div>
                  <input
                    className={clsx(cellInput, "border-l border-line")}
                    placeholder={keyPlaceholder}
                    spellCheck={false}
                    value={row?.key ?? ""}
                    onChange={(e) => (row ? update(row.id, { key: e.target.value }) : appendFromGhost({ key: e.target.value }))}
                  />
                  <div className="flex min-w-0 items-center border-l border-line">
                    {row?.isFile ? (
                      <OverflowText text={row.value} className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => pickFile(row)}
                          className="flex h-8 w-full min-w-0 items-center gap-1.5 px-2 text-left font-mono text-[12.5px] hover:bg-elevated"
                        >
                          <Paperclip size={12} className="shrink-0 text-accent" />
                          <span className="truncate">{row.value ? row.value.split("/").pop() : "Select file…"}</span>
                        </button>
                      </OverflowText>
                    ) : (
                      <OverflowText text={row?.value ?? ""} className="min-w-0 flex-1">
                        <WrapInput
                          className={valueInput}
                          placeholder={valuePlaceholder}
                          value={row?.value ?? ""}
                          onChange={(value) => (row ? update(row.id, { value }) : appendFromGhost({ value }))}
                        />
                      </OverflowText>
                    )}
                  </div>
                  <div className={clsx("flex items-center justify-end gap-0.5 border-l border-line px-0.5", allowFiles ? "w-[60px]" : "w-[32px]")}>
                    {row && allowFiles && (
                      <IconButton
                        className="h-6 w-6 opacity-0 group-hover:opacity-100"
                        title={row.isFile ? "Switch to text" : "Switch to file"}
                        onClick={() => update(row.id, { isFile: !row.isFile, value: "" })}
                      >
                        {row.isFile ? <Type size={13} /> : <Paperclip size={13} />}
                      </IconButton>
                    )}
                    {row && (
                      <IconButton className="h-6 w-6 opacity-0 group-hover:opacity-100" title="Remove" onClick={() => remove(row.id)}>
                        <Trash2 size={13} />
                      </IconButton>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
