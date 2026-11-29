import clsx from "clsx";
import { Box, ChevronRight, Copy, ExternalLink, FilePlus2, Folder, FolderPlus, ListChecks, Play, RotateCcw, Save } from "lucide-react";
import { useMemo, useState } from "react";
import { formatMs, formatRelativeTime, methodColor } from "../lib/format";
import { newDraft, newGroupData, normalizeDraft, normalizeGroup } from "../lib/request";
import { useRunner } from "../runner";
import { type GroupSection, type Tab, useApp } from "../store";
import type { TreeNode } from "../types";
import { ancestorsOf, requestsUnder, useWorkspace } from "../workspace";
import { copyText } from "./globalMenu";
import { KeyValueEditor } from "./KeyValueEditor";
import { saveTab } from "./RequestPanel";
import { runTone } from "./RunnerView";
import { Button, menuHandler, toastError } from "./overlays";
import { EmptyState, TabStrip } from "./ui";

const enabledCount = (rows: { key: string; enabled: boolean }[]) => rows.filter((r) => r.enabled && r.key).length;

export function GroupPage({ tab }: { tab: Tab }) {
  const nodes = useWorkspace((s) => s.nodes);
  const node = nodes.find((n) => n.id === tab.groupId);
  const saved = useMemo(() => normalizeGroup(node?.data), [node?.data]);

  if (!node) return <EmptyState icon={<Folder size={32} />} title="This collection no longer exists" />;

  const section = tab.groupSection ?? "overview";
  const edit = tab.groupEdit ?? saved;
  const { patchTab, editGroup } = useApp.getState();

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-panel">
      <Header node={node} nodes={nodes} />
      <TabStrip<GroupSection>
        items={[
          { id: "overview", label: "Overview" },
          { id: "variables", label: "Variables", count: enabledCount(edit.variables) },
          { id: "headers", label: "Headers", count: enabledCount(edit.headers) },
        ]}
        active={section}
        onChange={(groupSection) => patchTab(tab.id, { groupSection })}
        right={
          tab.groupEdit && (
            <>
              <span className="mr-1 text-[11.5px] text-muted">Unsaved changes</span>
              <Button className="h-6 px-2 text-[11.5px]" onClick={() => patchTab(tab.id, { groupEdit: undefined })}>
                <RotateCcw size={11} /> Revert
              </Button>
              <Button variant="primary" className="h-6 px-2 text-[11.5px]" title="Save (⌘S)" onClick={() => void saveTab(tab.id)}>
                <Save size={11} /> Save
              </Button>
            </>
          )
        }
      />
      <div className="min-h-0 flex-1">
        {section === "overview" && <Overview node={node} nodes={nodes} variables={enabledCount(saved.variables)} headers={enabledCount(saved.headers)} />}
        {section !== "overview" && (
          <div className="flex h-full flex-col">
            <p className="px-4 pt-3 text-[11.5px] text-muted">
              {section === "variables"
                ? `Available to every request in this ${node.kind} as {{name}}. Inner folders override outer ones; the active environment overrides both.`
                : `Sent with every request in this ${node.kind}. A request's own header with the same name takes precedence.`}
            </p>
            <div className="min-h-0 flex-1 pt-1">
              {section === "variables" ? (
                <KeyValueEditor rows={edit.variables} keyPlaceholder="Variable" onChange={(variables) => editGroup(tab.id, { ...edit, variables })} />
              ) : (
                <KeyValueEditor rows={edit.headers} keyPlaceholder="Header" onChange={(headers) => editGroup(tab.id, { ...edit, headers })} />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Header({ node, nodes }: { node: TreeNode; nodes: TreeNode[] }) {
  const ws = useWorkspace.getState();
  const { openNode, openGroup } = useApp.getState();
  const path = ancestorsOf(nodes, node.id);

  const createRequest = () =>
    void ws
      .createNode(node.id, "request", "New Request", { ...newDraft(), name: "New Request" })
      .then(openNode)
      .catch(toastError);
  const createFolder = () => void ws.createNode(node.id, "folder", "New Folder", newGroupData()).then((f) => openGroup(f)).catch(toastError);
  const run = () => {
    useRunner.getState().configure(node.id);
    useApp.getState().setView("runner");
  };

  return (
    <div className="shrink-0 border-b border-line px-5 pb-3 pt-4">
      {path.length > 0 && (
        <div className="mb-1 flex items-center gap-1 text-[11.5px] text-muted">
          {path.map((p) => (
            <span key={p.id} className="flex items-center gap-1">
              <button type="button" className="hover:text-fg hover:underline" onClick={() => openGroup(p)}>
                {p.name}
              </button>
              <ChevronRight size={11} />
            </span>
          ))}
        </div>
      )}
      <div className="flex items-center gap-3">
        {node.kind === "collection" ? <Box size={20} className="shrink-0 text-accent" /> : <Folder size={20} className="shrink-0 text-muted" />}
        <NameInput key={node.name} node={node} />
        <div className="ml-auto flex shrink-0 gap-2">
          <Button onClick={createRequest}>
            <FilePlus2 size={13} /> New request
          </Button>
          <Button onClick={createFolder}>
            <FolderPlus size={13} /> New folder
          </Button>
          <Button variant="primary" onClick={run}>
            <Play size={13} /> Run
          </Button>
        </div>
      </div>
    </div>
  );
}

function NameInput({ node }: { node: TreeNode }) {
  const [name, setName] = useState(node.name);
  const commit = () => {
    const next = name.trim();
    if (next && next !== node.name) void useWorkspace.getState().renameNode(node.id, next).catch(toastError);
    else setName(node.name);
  };
  return (
    <input
      value={name}
      onChange={(e) => setName(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setName(node.name);
          e.currentTarget.blur();
        }
      }}
      title="Rename"
      className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-[17px] font-semibold outline-none hover:border-line focus:border-accent"
    />
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-line bg-elevated/40 px-3 py-2">
      <div className="text-[10.5px] uppercase tracking-wide text-muted">{label}</div>
      <div className="font-mono text-[16px]">{value}</div>
    </div>
  );
}

function Overview({ node, nodes, variables, headers }: { node: TreeNode; nodes: TreeNode[]; variables: number; headers: number }) {
  const requests = useMemo(() => requestsUnder(nodes, node.id), [nodes, node.id]);
  const folders = useMemo(() => {
    let count = 0;
    const walk = (id: string) =>
      nodes.filter((n) => n.parentId === id && n.kind === "folder").forEach((f) => {
        count++;
        walk(f.id);
      });
    walk(node.id);
    return count;
  }, [nodes, node.id]);
  const runs = useRunner((s) => s.runs);
  const recentRuns = runs.filter((r) => r.targetId === node.id).slice(0, 5);
  const { openNode, patchTab } = useApp.getState();
  const tabId = useApp((s) => s.activeId);

  const openRun = (id: string) => {
    useApp.getState().setView("runner");
    void useRunner.getState().selectRun(id).catch(toastError);
  };

  return (
    <div className="h-full overflow-auto px-5 py-4">
      <div className="grid max-w-3xl grid-cols-4 gap-2">
        <Stat label="Requests" value={requests.length} />
        <Stat label="Folders" value={folders} />
        <button type="button" className="text-left" onClick={() => patchTab(tabId, { groupSection: "variables" })}>
          <Stat label="Variables" value={variables} />
        </button>
        <button type="button" className="text-left" onClick={() => patchTab(tabId, { groupSection: "headers" })}>
          <Stat label="Headers" value={headers} />
        </button>
      </div>

      <h3 className="mb-2 mt-6 text-[12px] font-semibold uppercase tracking-wider text-muted">Requests</h3>
      {requests.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-[12.5px] text-muted">
          No requests in this {node.kind} yet.
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line">
          {requests.map(({ node: r, path }, i) => {
            const draft = normalizeDraft(r.data);
            const asserts = draft.assertions.filter((a) => a.enabled).length;
            return (
              <div
                key={r.id}
                role="button"
                tabIndex={0}
                onClick={() => openNode(r)}
                onKeyDown={(e) => e.key === "Enter" && openNode(r)}
                onContextMenu={menuHandler(() => [
                  { label: "Open", icon: <ExternalLink size={13} />, onSelect: () => openNode(r) },
                  { label: "Copy URL", icon: <Copy size={13} />, onSelect: () => void copyText(draft.url).catch(toastError) },
                ])}
                className={clsx("group flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-hover", i > 0 && "border-t border-line")}
              >
                <span className={clsx("w-14 shrink-0 font-mono text-[11px] font-bold", methodColor(draft.method))}>{draft.method}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px]">
                    {path.length > 0 && <span className="text-muted">{path.join(" / ")} / </span>}
                    {r.name}
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted">{draft.url || "No URL"}</div>
                </div>
                {asserts > 0 && <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10.5px] text-muted">{asserts} assert</span>}
                <ExternalLink size={13} className="shrink-0 text-muted opacity-0 group-hover:opacity-100" />
              </div>
            );
          })}
        </div>
      )}

      <h3 className="mb-2 mt-6 text-[12px] font-semibold uppercase tracking-wider text-muted">Recent runs</h3>
      {recentRuns.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-[12.5px] text-muted">
          <ListChecks size={18} className="mx-auto mb-1 opacity-60" />
          Not run yet. Use Run to execute every request in order with assertions.
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line">
          {recentRuns.map((run, i) => {
            const tone = runTone(run);
            return (
              <button
                key={run.id}
                type="button"
                onClick={() => openRun(run.id)}
                className={clsx("flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover", i > 0 && "border-t border-line")}
              >
                <span className={tone.className}>{tone.icon}</span>
                <span className={clsx("w-32 text-[12.5px]", tone.className)}>{tone.label}</span>
                <span className="font-mono text-[12px] text-muted">
                  {run.summary.passed}/{run.summary.planned} passed
                </span>
                {run.summary.durationMs > 0 && <span className="font-mono text-[12px] text-muted">{formatMs(run.summary.durationMs)}</span>}
                <span className="ml-auto text-[11.5px] text-muted">{formatRelativeTime(run.startedAt)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
