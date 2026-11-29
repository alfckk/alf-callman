import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api } from "./lib/api";
import type { Environment, ImportNode, NodeKind, StoredCookie, TreeNode } from "./types";

export type Modal =
  | { type: "environments"; environmentId?: string }
  | { type: "cookies" }
  | { type: "import" }
  | { type: "save"; tabId: string };

interface WorkspaceState {
  nodes: TreeNode[];
  environments: Environment[];
  cookies: StoredCookie[];
  activeEnvironmentId: string | null;
  expanded: string[];
  modal: Modal | null;

  load: () => Promise<void>;
  reloadNodes: () => Promise<void>;
  reloadEnvironments: () => Promise<void>;
  reloadCookies: () => Promise<void>;

  createNode: (parentId: string | null, kind: NodeKind, name: string, data?: unknown) => Promise<TreeNode>;
  renameNode: (id: string, name: string) => Promise<void>;
  updateNodeData: (id: string, data: unknown) => Promise<void>;
  moveNode: (id: string, parentId: string | null, index: number) => Promise<void>;
  deleteNode: (id: string) => Promise<void>;
  duplicateNode: (id: string) => Promise<void>;
  importNodes: (nodes: ImportNode[]) => Promise<void>;

  saveEnvironment: (env: Environment) => Promise<Environment>;
  deleteEnvironment: (id: string) => Promise<void>;
  setActiveEnvironment: (id: string | null) => void;

  deleteCookie: (c: StoredCookie) => Promise<void>;
  clearCookies: (domain?: string) => Promise<void>;

  setExpanded: (id: string, open: boolean) => void;
  openModal: (modal: Modal) => void;
  closeModal: () => void;
}

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      nodes: [],
      environments: [],
      cookies: [],
      activeEnvironmentId: null,
      expanded: [],
      modal: null,

      load: async () => {
        await Promise.all([get().reloadNodes(), get().reloadEnvironments(), get().reloadCookies()]);
      },
      reloadNodes: async () => {
        set({ nodes: await api.listNodes() });
      },
      reloadEnvironments: async () => {
        const environments = await api.listEnvironments();
        const active = get().activeEnvironmentId;
        set({ environments, activeEnvironmentId: environments.some((e) => e.id === active) ? active : null });
      },
      reloadCookies: async () => {
        set({ cookies: await api.listCookies() });
      },

      createNode: async (parentId, kind, name, data) => {
        const node = await api.createNode(parentId, kind, name, data);
        if (parentId) get().setExpanded(parentId, true);
        await get().reloadNodes();
        return node;
      },
      renameNode: async (id, name) => {
        await api.updateNode(id, { name });
        await get().reloadNodes();
      },
      updateNodeData: async (id, data) => {
        await api.updateNode(id, { data });
        await get().reloadNodes();
      },
      moveNode: async (id, parentId, index) => {
        await api.moveNode(id, parentId, index);
        if (parentId) get().setExpanded(parentId, true);
        await get().reloadNodes();
      },
      deleteNode: async (id) => {
        await api.deleteNode(id);
        await get().reloadNodes();
      },
      duplicateNode: async (id) => {
        await api.duplicateNode(id);
        await get().reloadNodes();
      },
      importNodes: async (nodes) => {
        const ids = await api.importNodes(null, nodes);
        ids.forEach((id) => get().setExpanded(id, true));
        await get().reloadNodes();
      },

      saveEnvironment: async (env) => {
        const saved = await api.saveEnvironment(env);
        await get().reloadEnvironments();
        return saved;
      },
      deleteEnvironment: async (id) => {
        await api.deleteEnvironment(id);
        await get().reloadEnvironments();
      },
      setActiveEnvironment: (id) => set({ activeEnvironmentId: id }),

      deleteCookie: async (c) => {
        await api.deleteCookie(c);
        await get().reloadCookies();
      },
      clearCookies: async (domain) => {
        await api.clearCookies(domain);
        await get().reloadCookies();
      },

      setExpanded: (id, open) =>
        set((s) => ({
          expanded: open ? [...new Set([...s.expanded, id])] : s.expanded.filter((e) => e !== id),
        })),
      openModal: (modal) => set({ modal }),
      closeModal: () => set({ modal: null }),
    }),
    {
      name: "callman-workspace-ui",
      partialize: (s) => ({ activeEnvironmentId: s.activeEnvironmentId, expanded: s.expanded }),
    },
  ),
);

/** Children of `parentId`, ordered by their sort index. */
export function childrenOf(nodes: TreeNode[], parentId: string | null): TreeNode[] {
  return nodes.filter((n) => n.parentId === parentId).sort((a, b) => a.sort - b.sort);
}

export interface NestedRequest {
  node: TreeNode;
  /** Folder names between the group and the request. */
  path: string[];
}

/** Requests anywhere under `groupId`, in tree order. */
export function requestsUnder(nodes: TreeNode[], groupId: string | null): NestedRequest[] {
  const group = nodes.find((n) => n.id === groupId);
  if (!group) return [];
  const out: NestedRequest[] = [];
  const walk = (node: TreeNode, path: string[]) => {
    if (node.kind === "request") {
      out.push({ node, path });
      return;
    }
    const childPath = node.id === group.id ? path : [...path, node.name];
    for (const child of childrenOf(nodes, node.id)) walk(child, childPath);
  };
  walk(group, []);
  return out;
}

/** Names of the ancestors of `id`, outermost first. */
export function ancestorsOf(nodes: TreeNode[], id: string): TreeNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: TreeNode[] = [];
  for (let cur = byId.get(id)?.parentId ?? null; cur; cur = byId.get(cur)?.parentId ?? null) {
    const node = byId.get(cur);
    if (node) out.unshift(node);
  }
  return out;
}
