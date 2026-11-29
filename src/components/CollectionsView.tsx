import { ask } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import {
  Box,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { type DragEvent, useMemo, useState } from "react";
import { methodColor } from "../lib/format";
import { newDraft, newGroupData, normalizeDraft } from "../lib/request";
import { useRunner } from "../runner";
import { useApp, useActiveTab } from "../store";
import type { TreeNode } from "../types";
import { childrenOf, useWorkspace } from "../workspace";
import { type MenuEntry, menuHandler, openMenuBelow, toastError } from "./overlays";
import { EmptyState, IconButton } from "./ui";

type DropPosition = "before" | "after" | "inside";

function isAncestor(nodes: TreeNode[], ancestorId: string, nodeId: string | null): boolean {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (let id = nodeId; id; id = byId.get(id)?.parentId ?? null) {
    if (id === ancestorId) return true;
  }
  return false;
}

function matches(node: TreeNode, q: string) {
  if (node.name.toLowerCase().includes(q)) return true;
  if (node.kind !== "request") return false;
  const d = normalizeDraft(node.data);
  return `${d.method} ${d.url}`.toLowerCase().includes(q);
}

export function CollectionsView() {
  const nodes = useWorkspace((s) => s.nodes);
  const expanded = useWorkspace((s) => s.expanded);
  const ws = useWorkspace.getState();
  const openNode = useApp((s) => s.openNode);
  const openGroup = useApp((s) => s.openGroup);
  const activeTab = useActiveTab();
  const activeNodeId = activeTab.groupId ?? activeTab.nodeId;

  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; position: DropPosition } | null>(null);

  /** When filtering: ids of matching nodes plus their ancestors (all shown expanded). */
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const ids = new Set<string>();
    for (const n of nodes) {
      if (!matches(n, q)) continue;
      for (let cur: TreeNode | undefined = n; cur; cur = cur.parentId ? byId.get(cur.parentId) : undefined) ids.add(cur.id);
    }
    return ids;
  }, [nodes, query]);

  const run = (fn: () => Promise<unknown>) => () => void fn().catch(toastError);

  const createRequest = (parentId: string) =>
    run(async () => {
      const node = await ws.createNode(parentId, "request", "New Request", { ...newDraft(), name: "New Request" });
      openNode(node);
      setRenaming(node.id);
    });

  const createFolder = (parentId: string | null) =>
    run(async () => {
      const node = parentId
        ? await ws.createNode(parentId, "folder", "New Folder", newGroupData())
        : await ws.createNode(null, "collection", "New Collection", newGroupData());
      setRenaming(node.id);
    });

  const openRunner = (node: TreeNode) => {
    useRunner.getState().configure(node.id);
    useApp.getState().setView("runner");
  };

  const remove = (node: TreeNode) =>
    run(async () => {
      const what = node.kind === "request" ? "request" : `${node.kind} and everything inside it`;
      if (await ask(`Delete "${node.name}"? This removes the ${what}.`, { title: "Delete", kind: "warning", okLabel: "Delete" })) {
        await ws.deleteNode(node.id);
      }
    });

  const menuFor = (node: TreeNode): MenuEntry[] => {
    const common: MenuEntry[] = [
      { label: "Rename", icon: <Pencil size={13} />, onSelect: () => setRenaming(node.id) },
      { label: "Duplicate", icon: <Copy size={13} />, onSelect: run(() => ws.duplicateNode(node.id)) },
      "separator",
      { label: "Delete", icon: <Trash2 size={13} />, danger: true, onSelect: remove(node) },
    ];
    if (node.kind === "request") {
      return [{ label: "Open", icon: <ExternalLink size={13} />, onSelect: () => openNode(node) }, ...common];
    }
    return [
      { label: "Open", icon: <ExternalLink size={13} />, onSelect: () => openGroup(node) },
      { label: "Run", icon: <Play size={13} />, onSelect: () => openRunner(node) },
      "separator",
      { label: "New Request", icon: <FilePlus2 size={13} />, onSelect: createRequest(node.id) },
      { label: "New Folder", icon: <FolderPlus size={13} />, onSelect: createFolder(node.id) },
      "separator",
      { label: "Variables", icon: <SlidersHorizontal size={13} />, onSelect: () => openGroup(node, "variables") },
      ...common,
    ];
  };

  /** Returns the parent the dragged node would land under, or null when the drop is not allowed. */
  const dropParent = (node: TreeNode, position: DropPosition): { parentId: string | null } | null => {
    const dragged = nodes.find((n) => n.id === dragId);
    if (!dragged || dragged.id === node.id) return null;
    const parentId = position === "inside" ? node.id : node.parentId;
    if (dragged.kind === "collection" ? parentId !== null : parentId === null) return null;
    if (parentId && isAncestor(nodes, dragged.id, parentId)) return null;
    return { parentId };
  };

  const onDragOver = (e: DragEvent, node: TreeNode) => {
    if (!dragId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientY - rect.top) / rect.height;
    const edge: DropPosition = ratio < 0.5 ? "before" : "after";
    let position: DropPosition = edge;
    if (node.kind !== "request" && ((ratio >= 0.25 && ratio <= 0.75) || (edge === "after" && expanded.includes(node.id)))) {
      position = "inside";
    }
    if (!dropParent(node, position)) position = edge;
    if (!dropParent(node, position)) {
      setDrop(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDrop({ id: node.id, position });
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    if (!dragId || !drop) return;
    const target = nodes.find((n) => n.id === drop.id);
    if (!target) return;
    const parentId = drop.position === "inside" ? target.id : target.parentId;
    const siblings = childrenOf(nodes, parentId).filter((n) => n.id !== dragId);
    const index =
      drop.position === "inside" ? siblings.length : siblings.findIndex((n) => n.id === target.id) + (drop.position === "after" ? 1 : 0);
    void ws.moveNode(dragId, parentId, index).catch(toastError);
    setDragId(null);
    setDrop(null);
  };

  const renderNode = (node: TreeNode, depth: number) => {
    if (visible && !visible.has(node.id)) return null;
    const group = node.kind !== "request";
    const open = group && (visible ? true : expanded.includes(node.id));
    const draft = node.kind === "request" ? normalizeDraft(node.data) : null;
    const children = group ? childrenOf(nodes, node.id) : [];
    const isDrop = drop?.id === node.id;

    return (
      <div key={node.id}>
        <div
          draggable={renaming !== node.id}
          onDragStart={(e) => {
            e.dataTransfer.setData("text/plain", node.id);
            e.dataTransfer.effectAllowed = "move";
            setDragId(node.id);
          }}
          onDragEnd={() => {
            setDragId(null);
            setDrop(null);
          }}
          onDragOver={(e) => onDragOver(e, node)}
          onDragLeave={() => isDrop && setDrop(null)}
          onDrop={onDrop}
          onClick={() => {
            if (!group) return openNode(node);
            // A second click on the open page collapses or expands it.
            if (activeNodeId === node.id) ws.setExpanded(node.id, !open);
            else {
              openGroup(node);
              if (!open && !visible) ws.setExpanded(node.id, true);
            }
          }}
          onDoubleClick={() => setRenaming(node.id)}
          onContextMenu={menuHandler(() => menuFor(node))}
          style={{ paddingLeft: 6 + depth * 14 }}
          className={clsx(
            "group relative flex h-7 cursor-pointer items-center gap-1.5 rounded-md pr-1 transition-colors",
            activeNodeId === node.id ? "bg-elevated text-fg" : "hover:bg-hover",
            dragId === node.id && "opacity-40",
            isDrop && drop.position === "inside" && "bg-accent/15 ring-1 ring-accent",
          )}
        >
          {isDrop && drop.position !== "inside" && (
            <span
              className={clsx("pointer-events-none absolute right-1 h-0.5 rounded-full bg-accent", drop.position === "before" ? "-top-px" : "-bottom-px")}
              style={{ left: 6 + depth * 14 }}
            />
          )}
          {group ? (
            <button
              type="button"
              title={open ? "Collapse" : "Expand"}
              onClick={(e) => {
                e.stopPropagation();
                ws.setExpanded(node.id, !open);
              }}
              className="-m-1 shrink-0 rounded p-1 text-muted hover:bg-hover hover:text-fg"
            >
              <ChevronRight size={13} className={clsx("transition-transform", open && "rotate-90")} />
            </button>
          ) : (
            <span className="w-[13px] shrink-0" />
          )}
          {node.kind === "collection" ? (
            <Box size={14} className="shrink-0 text-accent" />
          ) : node.kind === "folder" ? (
            open ? <FolderOpen size={14} className="shrink-0 text-muted" /> : <Folder size={14} className="shrink-0 text-muted" />
          ) : (
            <span className={clsx("w-9 shrink-0 text-right font-mono text-[10px] font-bold", methodColor(draft!.method))}>
              {draft!.method.length > 5 ? draft!.method.slice(0, 3) : draft!.method}
            </span>
          )}
          {renaming === node.id ? (
            <RenameInput
              initial={node.name}
              onDone={(name) => {
                setRenaming(null);
                if (name && name !== node.name) void ws.renameNode(node.id, name).catch(toastError);
              }}
            />
          ) : (
            <span className={clsx("min-w-0 flex-1 truncate text-[12.5px]", node.kind === "collection" && "font-medium")}>{node.name}</span>
          )}
          {group && !open && children.length > 0 && (
            <span className="text-[10.5px] text-muted group-hover:hidden">{children.length}</span>
          )}
          {group && (
            <IconButton
              className="h-5 w-5 opacity-0 hover:text-success group-hover:opacity-100"
              title={`Run ${node.name}`}
              onClick={(e) => {
                e.stopPropagation();
                openRunner(node);
              }}
            >
              <Play size={12} />
            </IconButton>
          )}
          <IconButton
            className="h-5 w-5 opacity-0 group-hover:opacity-100"
            title="More actions"
            onClick={(e) => {
              e.stopPropagation();
              openMenuBelow(e.currentTarget, menuFor(node));
            }}
          >
            <MoreHorizontal size={14} />
          </IconButton>
        </div>
        {open && (
          <div>
            {children.map((c) => renderNode(c, depth + 1))}
            {children.length === 0 && !visible && (
              <div style={{ paddingLeft: 34 + depth * 14 }} className="py-1 text-[11.5px] text-muted">
                Empty ·{" "}
                <button type="button" className="text-accent hover:underline" onClick={createRequest(node.id)}>
                  add a request
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const roots = childrenOf(nodes, null);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">Collections</span>
        <div className="flex">
          <IconButton title="Import (cURL, Postman)" onClick={() => ws.openModal({ type: "import" })}>
            <Download size={14} />
          </IconButton>
          <IconButton title="New collection" onClick={createFolder(null)}>
            <Plus size={15} />
          </IconButton>
        </div>
      </div>
      <div className="px-3 pb-2">
        <div className="flex h-7 items-center gap-1.5 rounded-md border border-line bg-panel px-2 focus-within:border-accent">
          <Search size={13} className="text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter requests"
            className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-muted/60"
          />
        </div>
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto px-1.5 pb-4"
        onContextMenu={menuHandler(() => [
          { label: "New Collection", icon: <Plus size={13} />, onSelect: createFolder(null) },
          { label: "Import…", icon: <Download size={13} />, onSelect: () => ws.openModal({ type: "import" }) },
        ])}
      >
        {roots.length === 0 ? (
          <EmptyState
            icon={<Box size={30} />}
            title="No collections yet"
            hint={
              <span className="flex flex-col items-center gap-2">
                Group related requests into collections and folders.
                <span className="flex gap-2">
                  <button type="button" className="text-accent hover:underline" onClick={createFolder(null)}>
                    Create collection
                  </button>
                  ·
                  <button type="button" className="text-accent hover:underline" onClick={() => ws.openModal({ type: "import" })}>
                    Import
                  </button>
                </span>
              </span>
            }
          />
        ) : visible && visible.size === 0 ? (
          <EmptyState icon={<Search size={26} />} title="No matches" />
        ) : (
          roots.map((n) => renderNode(n, 0))
        )}
      </div>
    </div>
  );
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <input
      autoFocus
      value={value}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => onDone(value.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onDone(value.trim() || null);
        if (e.key === "Escape") onDone(null);
      }}
      className="h-5 min-w-0 flex-1 rounded border border-accent bg-panel px-1 text-[12.5px] outline-none"
    />
  );
}
