import { open } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import { Check, FileUp, Loader2, Save, Send, Sparkles, Terminal, X } from "lucide-react";
import { useMemo, useState } from "react";
import { toCurl } from "../lib/curl";
import { methodColor } from "../lib/format";
import { paramsFromUrl, urlWithParams } from "../lib/request";
import { buildScope, groupOverrides, inheritedHeaders, resolveDraft, resolveUrl, tokenize } from "../lib/variables";
import { isDirty, type Tab, useApp } from "../store";
import { type BodyMode, HTTP_METHODS, type KeyValue, type RawType, type RequestDraft } from "../types";
import { useWorkspace } from "../workspace";
import { CodeEditor } from "./CodeEditor";
import { useLoadTests } from "../loadtest";
import { KeyValueEditor } from "./KeyValueEditor";
import { LoadTestPanel } from "./LoadTestPanel";
import { TestsEditor } from "./TestsEditor";
import { toast, toastError } from "./overlays";
import { IconButton, OverflowText, Segmented, Switch, TabStrip } from "./ui";
import { VariableInput } from "./VariableInput";

/** Saves the tab, asking for a destination when it is not linked to a saved request yet. */
export async function saveTab(tabId: string, quiet = false) {
  try {
    const saved = await useApp.getState().save(tabId);
    if (saved) {
      if (!quiet) toast("Saved");
    } else useWorkspace.getState().openModal({ type: "save", tabId });
  } catch (err) {
    toastError(err);
  }
}

type Section = "params" | "headers" | "cookies" | "body" | "tests" | "settings" | "load";

const BODY_MODES: { id: BodyMode; label: string }[] = [
  { id: "none", label: "None" },
  { id: "raw", label: "Raw" },
  { id: "form-data", label: "Form Data" },
  { id: "url-encoded", label: "URL Encoded" },
  { id: "binary", label: "Binary" },
];

const RAW_TYPES: { id: RawType; label: string }[] = [
  { id: "json", label: "JSON" },
  { id: "text", label: "Text" },
  { id: "xml", label: "XML" },
  { id: "html", label: "HTML" },
  { id: "javascript", label: "JavaScript" },
];

const activeCount = (rows: KeyValue[]) => rows.filter((r) => r.enabled && r.key).length;

export function RequestPanel({ tab }: { tab: Tab }) {
  const [section, setSection] = useState<Section>("params");
  const updateDraft = useApp((s) => s.updateDraft);
  const send = useApp((s) => s.send);
  const cancel = useApp((s) => s.cancel);
  const nodes = useWorkspace((s) => s.nodes);
  const environments = useWorkspace((s) => s.environments);
  const environmentId = useWorkspace((s) => s.activeEnvironmentId);
  const groupEdits = useApp((s) => s.tabs);
  const [copied, setCopied] = useState(false);
  const loadRunning = useLoadTests((s) => s.results[tab.id]?.status === "running");
  const { draft } = tab;
  const loading = !!tab.inFlightId;
  const dirty = isDirty(tab);

  const overrides = useMemo(() => groupOverrides(groupEdits), [groupEdits]);
  const scope = useMemo(
    () => buildScope(nodes, environments, tab.nodeId, environmentId, overrides),
    [nodes, environments, tab.nodeId, environmentId, overrides],
  );
  const resolvedUrl = resolveUrl(draft.url, scope);
  const urlHasVariables = resolvedUrl !== draft.url || /\{\{[^{}]*\}\}/.test(draft.url);
  const unresolved = urlHasVariables ? tokenize(draft.url, scope).filter((s) => s.variable && !s.variable.resolved) : [];

  const copyCurl = async () => {
    await navigator.clipboard.writeText(toCurl(resolveDraft(draft, scope, inheritedHeaders(nodes, tab.nodeId, overrides))));
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const update = (fn: (d: RequestDraft) => RequestDraft) => updateDraft(tab.id, fn);
  const setBody = (patch: Partial<RequestDraft["body"]>) => update((d) => ({ ...d, body: { ...d.body, ...patch } }));

  const sections = [
    { id: "params" as const, label: "Params", count: activeCount(draft.params) },
    { id: "headers" as const, label: "Headers", count: activeCount(draft.headers) },
    { id: "cookies" as const, label: "Cookies", count: activeCount(draft.cookies) },
    { id: "body" as const, label: "Body", dot: draft.body.mode !== "none" },
    {
      id: "tests" as const,
      label: "Tests",
      count: draft.assertions.filter((a) => a.enabled).length + draft.extractors.filter((x) => x.enabled && x.name).length,
    },
    { id: "settings" as const, label: "Settings" },
    { id: "load" as const, label: "Load Test", dot: loadRunning },
  ];

  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex shrink-0 items-center gap-2 p-3">
        <div className="flex h-9 flex-1 items-center rounded-lg border border-line bg-elevated transition-colors focus-within:border-accent">
          <select
            value={draft.method}
            onChange={(e) => update((d) => ({ ...d, method: e.target.value }))}
            className={clsx(
              "h-full cursor-pointer appearance-none rounded-l-lg border-r border-line bg-transparent pl-3 pr-2 font-mono text-[12.5px] font-bold outline-none hover:bg-hover",
              methodColor(draft.method),
            )}
          >
            {HTTP_METHODS.map((m) => (
              <option key={m} value={m} className="bg-panel text-fg">
                {m}
              </option>
            ))}
          </select>
          <VariableInput
            autoFocus
            value={draft.url}
            scope={scope}
            placeholder="Enter URL, e.g. https://httpbin.org/get or {{baseUrl}}/users"
            onChange={(url) => update((d) => ({ ...d, url, params: paramsFromUrl(url, d.params) }))}
            onEnter={() => void send(tab.id)}
          />
        </div>
        {loading ? (
          <button
            type="button"
            onClick={() => cancel(tab.id)}
            className="flex h-9 items-center gap-1.5 rounded-lg border border-line bg-elevated px-4 font-medium text-fg transition-colors hover:bg-hover"
          >
            <Loader2 size={14} className="animate-spin" />
            Cancel
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void send(tab.id)}
            disabled={!draft.url.trim()}
            title="Send (⌘ Enter)"
            className="flex h-9 items-center gap-1.5 rounded-lg bg-accent px-5 font-medium text-accent-fg shadow-sm transition-all hover:brightness-110 active:scale-[0.97] disabled:opacity-50"
          >
            <Send size={14} />
            Send
          </button>
        )}
        <IconButton
          className={clsx("h-9 w-9 border border-line", dirty && "text-accent")}
          title={tab.nodeId ? (dirty ? "Save changes (⌘S)" : "Saved") : "Save to collection (⌘S)"}
          onClick={() => void saveTab(tab.id)}
        >
          <Save size={15} />
        </IconButton>
      </div>

      {urlHasVariables && (
        <div className="-mt-1.5 flex items-center gap-2 px-4 pb-2 font-mono text-[11.5px] text-muted">
          <span className="shrink-0">→</span>
          <OverflowText text={resolvedUrl} className="min-w-0 flex-1">
            <span className="block select-text truncate">{resolvedUrl}</span>
          </OverflowText>
          {unresolved.length > 0 && (
            <span className="shrink-0 font-sans text-danger">
              {unresolved.length} unknown variable{unresolved.length > 1 ? "s" : ""}
            </span>
          )}
        </div>
      )}

      <TabStrip
        items={sections}
        active={section}
        onChange={setSection}
        right={
          <button
            type="button"
            onClick={() => void copyCurl().catch(toastError)}
            disabled={!draft.url.trim()}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-muted hover:bg-hover hover:text-fg disabled:opacity-40"
          >
            {copied ? <Check size={12} className="text-success" /> : <Terminal size={12} />}
            {copied ? "Copied" : "Copy as cURL"}
          </button>
        }
      />

      <div className="min-h-0 flex-1 pt-1">
        {section === "params" && (
          <KeyValueEditor
            rows={draft.params}
            keyPlaceholder="Query parameter"
            onChange={(params) => update((d) => ({ ...d, params, url: urlWithParams(d.url, params) }))}
          />
        )}
        {section === "headers" && (
          <KeyValueEditor
            rows={draft.headers}
            keyPlaceholder="Header"
            onChange={(headers) => update((d) => ({ ...d, headers }))}
          />
        )}
        {section === "cookies" && (
          <KeyValueEditor
            rows={draft.cookies}
            keyPlaceholder="Cookie name"
            onChange={(cookies) => update((d) => ({ ...d, cookies }))}
          />
        )}
        {section === "body" && <BodyEditor draft={draft} setBody={setBody} />}
        {section === "tests" && <TestsEditor draft={draft} update={update} />}
        {section === "settings" && <SettingsEditor draft={draft} update={update} />}
        {section === "load" && <LoadTestPanel tab={tab} />}
      </div>
    </div>
  );
}

function BodyEditor({ draft, setBody }: { draft: RequestDraft; setBody: (patch: Partial<RequestDraft["body"]>) => void }) {
  const { body } = draft;
  const beautify = () => {
    try {
      setBody({ raw: JSON.stringify(JSON.parse(body.raw), null, 2) });
    } catch {
      /* leave invalid JSON untouched */
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 px-3">
        <Segmented options={BODY_MODES} value={body.mode} onChange={(mode) => setBody({ mode })} />
        {body.mode === "raw" && (
          <>
            <select
              value={body.rawType}
              onChange={(e) => setBody({ rawType: e.target.value as RawType })}
              className="h-6 rounded-md border border-line bg-elevated px-1.5 text-[11.5px] text-fg outline-none"
            >
              {RAW_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            {body.rawType === "json" && (
              <button
                type="button"
                onClick={beautify}
                className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-muted hover:bg-hover hover:text-fg"
              >
                <Sparkles size={12} /> Beautify
              </button>
            )}
          </>
        )}
      </div>
      <div className="min-h-0 flex-1">
        {body.mode === "none" && (
          <div className="flex h-full items-center justify-center text-muted">This request does not have a body</div>
        )}
        {body.mode === "raw" && (
          <div className="mx-3 mb-3 h-[calc(100%-12px)] overflow-hidden rounded-md border border-line">
            <CodeEditor
              value={body.raw}
              onChange={(raw) => setBody({ raw })}
              language={body.rawType === "javascript" ? "javascript" : body.rawType}
              placeholder={body.rawType === "json" ? '{\n  "key": "value"\n}' : ""}
            />
          </div>
        )}
        {body.mode === "url-encoded" && (
          <KeyValueEditor rows={body.urlEncoded} onChange={(urlEncoded) => setBody({ urlEncoded })} />
        )}
        {body.mode === "form-data" && (
          <KeyValueEditor rows={body.formData} allowFiles onChange={(formData) => setBody({ formData })} />
        )}
        {body.mode === "binary" && (
          <div className="flex h-full flex-col items-center justify-center gap-3">
            <button
              type="button"
              onClick={async () => {
                const path = await open({ multiple: false, directory: false });
                if (typeof path === "string") setBody({ binaryPath: path });
              }}
              className="flex items-center gap-2 rounded-lg border border-dashed border-line px-5 py-4 text-muted transition-colors hover:border-accent hover:text-fg"
            >
              <FileUp size={18} />
              {body.binaryPath ? "Change file" : "Select a file to send"}
            </button>
            {body.binaryPath && (
              <div className="flex items-center gap-2 font-mono text-[12px]">
                {body.binaryPath}
                <button type="button" className="text-muted hover:text-danger" onClick={() => setBody({ binaryPath: "" })}>
                  <X size={13} />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SettingsEditor({ draft, update }: { draft: RequestDraft; update: (fn: (d: RequestDraft) => RequestDraft) => void }) {
  const set = (patch: Partial<RequestDraft["settings"]>) => update((d) => ({ ...d, settings: { ...d.settings, ...patch } }));
  const { settings } = draft;
  const rows = [
    {
      title: "Request timeout",
      hint: "Abort the request after this many milliseconds. Use 0 for no timeout.",
      control: (
        <input
          type="number"
          min={0}
          value={settings.timeoutMs}
          onChange={(e) => set({ timeoutMs: Math.max(0, Number(e.target.value) || 0) })}
          className="h-7 w-28 rounded-md border border-line bg-elevated px-2 text-right font-mono outline-none focus:border-accent"
        />
      ),
    },
    {
      title: "Follow redirects",
      hint: "Automatically follow 3xx responses (up to 20 hops).",
      control: <Switch checked={settings.followRedirects} onChange={(followRedirects) => set({ followRedirects })} />,
    },
    {
      title: "Verify SSL certificates",
      hint: "Turn off to allow self-signed or invalid certificates.",
      control: <Switch checked={settings.verifySsl} onChange={(verifySsl) => set({ verifySsl })} />,
    },
    {
      title: "Use cookie jar",
      hint: "Send stored cookies for this domain and save cookies set by the response.",
      control: <Switch checked={settings.useCookieJar} onChange={(useCookieJar) => set({ useCookieJar })} />,
    },
  ];
  return (
    <div className="divide-y divide-line px-4">
      {rows.map((r) => (
        <div key={r.title} className="flex items-center justify-between gap-6 py-3">
          <div>
            <div className="text-fg">{r.title}</div>
            <div className="text-[12px] text-muted">{r.hint}</div>
          </div>
          {r.control}
        </div>
      ))}
    </div>
  );
}
