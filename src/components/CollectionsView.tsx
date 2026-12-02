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
import { type PointerEvent as ReactPointerEvent, useMemo, useRef, useState } from "react";
import { methodColor } from "../lib/format";
import { newDraft, newGroupData, normalizeDraft } from "../lib/request";
import { useRunner } from "../runner";
import { useApp, useActiveTab } from "../store";
import type { TreeNode } from "../types";
import { childrenOf, useWorkspace } from "../workspace";
import { type MenuEntry, menuHandler, openMenuBelow, toastError } from "./overlays";
import { EmptyState, IconButton } from "./ui";

type DropPosition = "before" | "after" | "inside";
type Drop = { id: string; position: DropPosition };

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
  const [drop, setDrop] = useState<Drop | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);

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

  /** Whether `draggedId` may land under the parent implied by dropping at `position` of `node`. */
  const canDrop = (all: TreeNode[], draggedId: string, node: TreeNode, position: DropPosition) => {
    const dragged = all.find((n) => n.id === draggedId);
    if (!dragged || dragged.id === node.id) return false;
    const parentId = position === "inside" ? node.id : node.parentId;
    if (dragged.kind === "collection" ? parentId !== null : parentId === null) return false;
    return !(parentId && isAncestor(all, dragged.id, parentId));
  };

  const dropAt = (draggedId: string, x: number, y: number): Drop | null => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-node-id]");
    const { nodes: all, expanded: open } = useWorkspace.getState();
    const node = row && all.find((n) => n.id === row.dataset.nodeId);
    if (!row || !node) return null;
    const rect = row.getBoundingClientRect();
    const ratio = (y - rect.top) / rect.height;
    const edge: DropPosition = ratio < 0.5 ? "before" : "after";
    let position: DropPosition = edge;
    if (node.kind !== "request" && ((ratio >= 0.25 && ratio <= 0.75) || (edge === "after" && open.includes(node.id)))) {
      position = "inside";
    }
    if (!canDrop(all, draggedId, node, position)) position = edge;
    return canDrop(all, draggedId, node, position) ? { id: node.id, position } : null;
  };

  const commitDrop = (draggedId: string, target: Drop) => {
    const all = useWorkspace.getState().nodes;
    const node = all.find((n) => n.id === target.id);
    if (!node) return;
    const parentId = target.position === "inside" ? node.id : node.parentId;
    const siblings = childrenOf(all, parentId).filter((n) => n.id !== draggedId);
    const index =
      target.position === "inside" ? siblings.length : siblings.findIndex((n) => n.id === node.id) + (target.position === "after" ? 1 : 0);
    void ws.moveNode(draggedId, parentId, index).catch(toastError);
  };

  /** Pointer-driven drag: WKWebView's HTML5 drag and drop is unreliable inside Tauri. */
  const startDrag = (e: ReactPointerEvent, node: TreeNode) => {
    if (e.button !== 0 || renaming === node.id || (e.target as HTMLElement).closest("button,input")) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    let target: Drop | null = null;

    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        started = true;
        setDragId(node.id);
      }
      target = dropAt(node.id, ev.clientX, ev.clientY);
      setDrop(target);
      setGhost({ x: ev.clientX, y: ev.clientY });
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key);
      if (started) {
        suppressClick.current = true;
        setTimeout(() => (suppressClick.current = false));
        if (commit && target) commitDrop(node.id, target);
      }
      setDragId(null);
      setDrop(null);
      setGhost(null);
    };
    const up = () => finish(true);
    const key = (ev: KeyboardEvent) => ev.key === "Escape" && finish(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key);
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
          data-node-id={node.id}
          onPointerDown={(e) => startDrag(e, node)}
          onClick={() => {
            if (suppressClick.current) return;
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
            "group relative flex h-7 cursor-pointer select-none items-center gap-1.5 rounded-md pr-1 transition-colors",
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
  const dragged = dragId ? nodes.find((n) => n.id === dragId) : undefined;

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
      {ghost && dragged && (
        <div
          style={{ left: ghost.x + 12, top: ghost.y + 8 }}
          className={clsx(
            "pointer-events-none fixed z-[90] max-w-[220px] truncate rounded-md border bg-elevated px-2 py-1 text-[12px] shadow-xl",
            drop ? "border-accent text-fg" : "border-line text-muted",
          )}
        >
          {dragged.name}
        </div>
      )}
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
