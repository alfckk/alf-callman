import { ask } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import { Box, Cookie, FileUp, Folder, Globe, Layers, Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { parseCurl } from "../lib/curl";
import { isPostmanCollection, isPostmanEnvironment, parsePostmanCollection, parsePostmanEnvironment } from "../lib/postman";
import { sameRows } from "../lib/request";
import { useApp } from "../store";
import { type Environment, GLOBALS_ID, type TreeNode } from "../types";
import { childrenOf, useWorkspace } from "../workspace";
import { KeyValueEditor } from "./KeyValueEditor";
import { Button, inputClass, Modal, toast, toastError } from "./overlays";
import { EmptyState, IconButton } from "./ui";

export function ModalHost() {
  const modal = useWorkspace((s) => s.modal);
  const close = useWorkspace((s) => s.closeModal);
  if (!modal) return null;
  switch (modal.type) {
    case "environments":
      return <EnvironmentsModal initialId={modal.environmentId} onClose={close} />;
    case "cookies":
      return <CookieJarModal onClose={close} />;
    case "import":
      return <ImportModal onClose={close} />;
    case "save":
      return <SaveRequestModal tabId={modal.tabId} onClose={close} />;
  }
}

/* ---------- Environments ---------- */

function EnvironmentsModal({ initialId, onClose }: { initialId?: string; onClose: () => void }) {
  const environments = useWorkspace((s) => s.environments);
  const activeId = useWorkspace((s) => s.activeEnvironmentId);
  const ws = useWorkspace.getState();
  const [selectedId, setSelectedId] = useState(initialId ?? activeId ?? GLOBALS_ID);
  const selected = environments.find((e) => e.id === selectedId) ?? environments[0];
  const [edit, setEdit] = useState<Environment | null>(selected ?? null);

  useEffect(() => {
    setEdit(selected ?? null);
    // Only reset the editor when switching environments, not on every reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  const dirty = !!edit && !!selected && (edit.name !== selected.name || !sameRows(edit.variables, selected.variables));

  const save = async () => {
    if (!edit || !dirty) return;
    await ws.saveEnvironment({ ...edit, name: edit.name.trim() || "Untitled" });
  };

  const select = (id: string) =>
    void save()
      .then(() => setSelectedId(id))
      .catch(toastError);

  const create = () =>
    void save()
      .then(() => ws.saveEnvironment({ id: "", name: "New Environment", sort: 0, variables: [] }))
      .then((env) => setSelectedId(env.id))
      .catch(toastError);

  const remove = async () => {
    if (!edit || edit.id === GLOBALS_ID) return;
    if (!(await ask(`Delete environment "${edit.name}"?`, { title: "Delete", kind: "warning", okLabel: "Delete" }))) return;
    await ws.deleteEnvironment(edit.id).catch(toastError);
    setSelectedId(GLOBALS_ID);
  };

  return (
    <Modal
      title="Environments"
      onClose={onClose}
      width="max-w-4xl"
      height="h-[600px]"
      footer={
        <>
          {edit && edit.id !== GLOBALS_ID && (
            <Button variant="danger" className="mr-auto" onClick={remove}>
              <Trash2 size={13} /> Delete
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" disabled={!dirty} onClick={() => void save().then(() => toast("Environment saved")).catch(toastError)}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex h-full">
        <div className="flex w-56 shrink-0 flex-col border-r border-line">
          <div className="min-h-0 flex-1 overflow-auto p-2">
            {environments.map((env) => (
              <button
                key={env.id}
                type="button"
                onClick={() => select(env.id)}
                className={clsx(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px]",
                  env.id === selectedId ? "bg-elevated text-fg" : "text-muted hover:bg-hover hover:text-fg",
                )}
              >
                {env.id === GLOBALS_ID ? <Globe size={13} /> : <Layers size={13} />}
                <span className="min-w-0 flex-1 truncate">{env.name}</span>
                {env.id === activeId && <span className="h-1.5 w-1.5 rounded-full bg-success" title="Active" />}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={create}
            className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-[12.5px] text-muted hover:bg-hover hover:text-fg"
          >
            <Plus size={13} /> New environment
          </button>
        </div>
        {edit && (
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-3 p-4 pb-2">
              <input
                value={edit.name}
                disabled={edit.id === GLOBALS_ID}
                onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                className={clsx(inputClass, "max-w-xs font-medium disabled:opacity-70")}
              />
              {edit.id !== GLOBALS_ID && (
                <Button onClick={() => ws.setActiveEnvironment(edit.id === activeId ? null : edit.id)}>
                  {edit.id === activeId ? "Deactivate" : "Set active"}
                </Button>
              )}
            </div>
            <p className="px-4 pb-1 text-[11.5px] text-muted">
              {edit.id === GLOBALS_ID
                ? "Globals are available everywhere and have the lowest priority."
                : "Environment variables override collection, folder and global variables. Use them as {{name}}."}
            </p>
            <div className="min-h-0 flex-1">
              <KeyValueEditor
                rows={edit.variables}
                keyPlaceholder="Variable"
                onChange={(variables) => setEdit({ ...edit, variables })}
              />
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ---------- Cookie jar ---------- */

function formatExpiry(expires: number) {
  if (!expires) return "Session";
  const d = new Date(expires * 1000);
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function CookieJarModal({ onClose }: { onClose: () => void }) {
  const cookies = useWorkspace((s) => s.cookies);
  const ws = useWorkspace.getState();
  const [query, setQuery] = useState("");

  useEffect(() => {
    void ws.reloadCookies().catch(toastError);
  }, [ws]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, typeof cookies>();
    for (const c of cookies) {
      if (q && !`${c.domain} ${c.name} ${c.value}`.toLowerCase().includes(q)) continue;
      map.set(c.domain, [...(map.get(c.domain) ?? []), c]);
    }
    return [...map.entries()];
  }, [cookies, query]);

  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <Cookie size={15} /> Cookie Jar
        </span>
      }
      onClose={onClose}
      width="max-w-4xl"
      height="h-[560px]"
      footer={
        <>
          <span className="mr-auto text-[11.5px] text-muted">
            Cookies set by responses are stored here and sent automatically to matching domains.
          </span>
          <Button
            variant="danger"
            disabled={cookies.length === 0}
            onClick={async () => {
              if (await ask("Remove all cookies?", { title: "Clear cookies", kind: "warning", okLabel: "Clear" })) {
                await ws.clearCookies().catch(toastError);
              }
            }}
          >
            Clear all
          </Button>
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="flex h-full flex-col">
        <div className="p-3 pb-0">
          <div className="flex h-8 items-center gap-1.5 rounded-md border border-line bg-elevated px-2 focus-within:border-accent">
            <Search size={13} className="text-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by domain, name or value"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-muted/60"
            />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {groups.length === 0 ? (
            <EmptyState icon={<Cookie size={30} />} title={query ? "No matches" : "The cookie jar is empty"} hint="Send a request that sets cookies" />
          ) : (
            groups.map(([domain, list]) => (
              <div key={domain} className="mb-3 overflow-hidden rounded-lg border border-line">
                <div className="flex items-center justify-between bg-elevated px-3 py-1.5">
                  <span className="font-mono text-[12px] font-medium">{domain}</span>
                  <button
                    type="button"
                    className="text-[11.5px] text-muted hover:text-danger"
                    onClick={() => void ws.clearCookies(domain).catch(toastError)}
                  >
                    Clear domain
                  </button>
                </div>
                <table className="w-full table-fixed text-left font-mono text-[11.5px]">
                  <tbody>
                    {list.map((c) => (
                      <tr key={`${c.path}|${c.name}`} className="group border-t border-line">
                        <td className="w-40 truncate px-3 py-1.5 text-info" title={c.name}>
                          {c.name}
                        </td>
                        <td className="select-text truncate px-2 py-1.5" title={c.value}>
                          {c.value}
                        </td>
                        <td className="w-24 truncate px-2 py-1.5 text-muted">{c.path}</td>
                        <td className="w-40 px-2 py-1.5 text-muted">{formatExpiry(c.expires)}</td>
                        <td className="w-28 px-2 py-1.5 text-[10.5px] text-muted">
                          {[c.secure && "Secure", c.httpOnly && "HttpOnly"].filter(Boolean).join(" · ")}
                        </td>
                        <td className="w-9 pr-1">
                          <IconButton className="h-6 w-6 opacity-0 group-hover:opacity-100" title="Delete" onClick={() => void ws.deleteCookie(c).catch(toastError)}>
                            <Trash2 size={12} />
                          </IconButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}

/* ---------- Import ---------- */

type Detected = { kind: "curl" | "collection" | "environment"; label: string } | { kind: "invalid"; label: string } | null;

function detect(text: string): Detected {
  const t = text.trim();
  if (!t) return null;
  if (/^curl\s/.test(t)) return { kind: "curl", label: "cURL command — opens in a new tab" };
  try {
    const json = JSON.parse(t);
    if (isPostmanCollection(json)) return { kind: "collection", label: `Postman collection “${json.info?.name ?? "Untitled"}”` };
    if (isPostmanEnvironment(json)) return { kind: "environment", label: `Postman environment “${json.name}”` };
    return { kind: "invalid", label: "JSON is not a Postman collection or environment" };
  } catch {
    return { kind: "invalid", label: "Unrecognized format" };
  }
}

function ImportModal({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const detected = detect(text);
  const ws = useWorkspace.getState();
  const newTab = useApp((s) => s.newTab);

  const runImport = async () => {
    const t = text.trim();
    if (detected?.kind === "curl") {
      newTab(parseCurl(t));
      toast("cURL imported into a new tab");
    } else if (detected?.kind === "collection") {
      await ws.importNodes([parsePostmanCollection(JSON.parse(t))]);
      toast("Collection imported");
    } else if (detected?.kind === "environment") {
      const env = parsePostmanEnvironment(JSON.parse(t));
      await ws.saveEnvironment({ id: "", sort: 0, ...env });
      toast(`Environment “${env.name}” imported`);
    } else {
      return;
    }
    onClose();
  };

  return (
    <Modal
      title="Import"
      onClose={onClose}
      width="max-w-3xl"
      footer={
        <>
          <span className={clsx("mr-auto text-[12px]", detected?.kind === "invalid" ? "text-danger" : "text-muted")}>
            {detected ? detected.label : "Supports cURL commands, Postman collections (v2.0 / v2.1) and Postman environments"}
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!detected || detected.kind === "invalid"} onClick={() => void runImport().catch(toastError)}>
            Import
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <textarea
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          placeholder={"Paste a cURL command or Postman JSON here…\n\ncurl https://api.example.com/users -H 'Accept: application/json'"}
          className="h-72 resize-none rounded-lg border border-line bg-elevated p-3 font-mono text-[12px] outline-none focus:border-accent"
        />
        <div className="flex items-center gap-3">
          <Button onClick={() => fileInput.current?.click()}>
            <FileUp size={13} /> Choose file…
          </Button>
          <span className="text-[11.5px] text-muted">.json for Postman exports, .txt / .sh for cURL</span>
          <input
            ref={fileInput}
            type="file"
            accept=".json,.txt,.sh,application/json,text/plain"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file) setText(await file.text());
              e.target.value = "";
            }}
          />
        </div>
      </div>
    </Modal>
  );
}

/* ---------- Save request ---------- */

function SaveRequestModal({ tabId, onClose }: { tabId: string; onClose: () => void }) {
  const tab = useApp((s) => s.tabs.find((t) => t.id === tabId));
  const saveAs = useApp((s) => s.saveAs);
  const nodes = useWorkspace((s) => s.nodes);
  const createNode = useWorkspace((s) => s.createNode);
  const defaultName = tab ? (tab.draft.name !== "Untitled request" ? tab.draft.name : tab.draft.url.replace(/^https?:\/\//, "").split("?")[0] || "New Request") : "";
  const [name, setName] = useState(defaultName);
  const [parentId, setParentId] = useState<string | null>(() => childrenOf(nodes, null)[0]?.id ?? null);

  const targets = useMemo(() => {
    const out: { node: TreeNode; depth: number }[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const n of childrenOf(nodes, parent)) {
        if (n.kind === "request") continue;
        out.push({ node: n, depth });
        walk(n.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [nodes]);

  if (!tab) return null;

  const submit = () => {
    if (!parentId || !name.trim()) return;
    void saveAs(tab.id, parentId, name.trim())
      .then(() => {
        toast("Request saved");
        onClose();
      })
      .catch(toastError);
  };

  return (
    <Modal
      title="Save request"
      onClose={onClose}
      width="max-w-lg"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!parentId || !name.trim()} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted">Request name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} className={inputClass} />
        </label>
        <div className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted">Save to</span>
          <div className="h-64 overflow-auto rounded-lg border border-line p-1">
            {targets.length === 0 ? (
              <EmptyState
                icon={<Box size={26} />}
                title="No collections yet"
                hint={
                  <button
                    type="button"
                    className="text-accent hover:underline"
                    onClick={() => void createNode(null, "collection", "My Collection", { variables: [], headers: [] }).then((n) => setParentId(n.id)).catch(toastError)}
                  >
                    Create “My Collection”
                  </button>
                }
              />
            ) : (
              targets.map(({ node, depth }) => (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => setParentId(node.id)}
                  onDoubleClick={submit}
                  style={{ paddingLeft: 8 + depth * 16 }}
                  className={clsx(
                    "flex w-full items-center gap-2 rounded-md py-1.5 pr-2 text-left text-[12.5px]",
                    parentId === node.id ? "bg-accent/15 text-fg ring-1 ring-accent/60" : "hover:bg-hover",
                  )}
                >
                  {node.kind === "collection" ? <Box size={13} className="text-accent" /> : <Folder size={13} className="text-muted" />}
                  {node.name}
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
