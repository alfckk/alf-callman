import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api } from "./lib/api";
import { fromWireRequest, newDraft, normalizeDraft, normalizeGroup, sameGroup, uid } from "./lib/request";
import type { GroupData, HistoryEntry, HttpResponse, RequestDraft, TestReport, TreeNode } from "./types";
import { useWorkspace } from "./workspace";

export type GroupSection = "overview" | "variables" | "headers";

export interface Tab {
  id: string;
  /** For group tabs only `name` is meaningful. */
  draft: RequestDraft;
  /** Saved request this tab edits, if any. */
  nodeId?: string;
  /** Collection or folder this tab shows; such tabs have no request. */
  groupId?: string;
  groupSection?: GroupSection;
  /** Unsaved variables/headers of a group tab. */
  groupEdit?: GroupData;
  /** Serialized draft as last saved, used to detect unsaved changes. */
  savedSnapshot?: string;
  response?: HttpResponse;
  tests?: TestReport;
  /** Environment that extracted variables were saved to on the last send. */
  savedTo?: string | null;
  error?: string;
  /** Id of the in-flight execution, set while a request is running. */
  inFlightId?: string;
}

const serialize = (draft: RequestDraft) => JSON.stringify(draft);

export const isDirty = (tab: Tab) => (tab.groupId ? !!tab.groupEdit : !!tab.nodeId && serialize(tab.draft) !== tab.savedSnapshot);

type Theme = "dark" | "light";

/** Sidebar section; also decides what the main area shows. */
export type View = "collections" | "history" | "runner" | "schedules" | "performance";

interface AppState {
  tabs: Tab[];
  activeId: string;
  theme: Theme;
  view: View;
  setView: (view: View) => void;
  history: HistoryEntry[];
  newTab: (draft?: RequestDraft, link?: { nodeId: string }) => void;
  /** Opens (or focuses) the page of a collection or folder. */
  openGroup: (node: TreeNode, section?: GroupSection) => void;
  /** Stores unsaved group settings; clears them when they match what is saved. */
  editGroup: (tabId: string, edit: GroupData) => void;
  patchTab: (id: string, patch: Partial<Tab>) => void;
  duplicateTab: (id: string) => void;
  closeTab: (id: string) => void;
  setActive: (id: string) => void;
  updateDraft: (id: string, update: (draft: RequestDraft) => RequestDraft) => void;
  openNode: (node: TreeNode) => void;
  /** Saves a linked tab in place. Returns false when the tab has no saved request yet. */
  save: (id: string) => Promise<boolean>;
  saveAs: (id: string, parentId: string, name: string) => Promise<void>;
  /** Unlinks tabs whose saved request no longer exists and refreshes clean tabs. */
  syncWithNodes: (nodes: TreeNode[]) => void;
  send: (id: string) => Promise<void>;
  cancel: (id: string) => void;
  openHistory: (entry: HistoryEntry) => void;
  refreshHistory: () => Promise<void>;
  clearHistory: () => Promise<void>;
  toggleTheme: () => void;
}

const firstTab: Tab = { id: uid(), draft: newDraft() };

const saveTails = new Map<string, Promise<unknown>>();
function enqueueSave(id: string, job: () => Promise<boolean>): Promise<boolean> {
  const prev = saveTails.get(id) ?? Promise.resolve();
  const run = prev.then(job, job);
  saveTails.set(id, run.then(() => undefined, () => undefined));
  return run;
}

export const useApp = create<AppState>()(
  persist(
    (set, get) => {
      const patchTab = (id: string, patch: Partial<Tab>) =>
        set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));

      const addTab = (tab: Tab) =>
        set((s) => {
          // Replace a pristine, unsaved tab instead of piling up empty ones.
          const active = s.tabs.find((t) => t.id === s.activeId);
          const replaceable =
            active && !active.nodeId && !active.groupId && !active.response && serialize(active.draft) === serialize({ ...newDraft(), name: active.draft.name });
          const tabs = replaceable ? s.tabs.map((t) => (t.id === active.id ? tab : t)) : [...s.tabs, tab];
          return { tabs, activeId: tab.id };
        });

      return {
        tabs: [firstTab],
        activeId: firstTab.id,
        theme: "dark",
        view: "collections",
        setView: (view) => set({ view }),
        history: [],

        newTab: (draft, link) => {
          const d = draft ?? newDraft();
          addTab({ id: uid(), draft: d, nodeId: link?.nodeId, savedSnapshot: link ? serialize(d) : undefined });
        },

        openGroup: (node, section) => {
          const existing = get().tabs.find((t) => t.groupId === node.id);
          if (existing) {
            set((s) => ({
              activeId: existing.id,
              tabs: section ? s.tabs.map((t) => (t.id === existing.id ? { ...t, groupSection: section } : t)) : s.tabs,
            }));
            return;
          }
          addTab({ id: uid(), draft: { ...newDraft(), name: node.name }, groupId: node.id, groupSection: section ?? "overview" });
        },

        editGroup: (tabId, edit) => {
          const tab = get().tabs.find((t) => t.id === tabId);
          const node = useWorkspace.getState().nodes.find((n) => n.id === tab?.groupId);
          if (!node) return;
          patchTab(tabId, { groupEdit: sameGroup(edit, normalizeGroup(node.data)) ? undefined : edit });
        },

        patchTab,

        duplicateTab: (id) => {
          const tab = get().tabs.find((t) => t.id === id);
          if (!tab || tab.groupId) return;
          const copy: Tab = { id: uid(), draft: { ...structuredClone(tab.draft), name: `${tab.draft.name} copy` } };
          set((s) => {
            const tabs = [...s.tabs];
            tabs.splice(tabs.findIndex((t) => t.id === id) + 1, 0, copy);
            return { tabs, activeId: copy.id };
          });
        },

        closeTab: (id) =>
          set((s) => {
            const index = s.tabs.findIndex((t) => t.id === id);
            const tabs = s.tabs.filter((t) => t.id !== id);
            if (tabs.length === 0) {
              const tab: Tab = { id: uid(), draft: newDraft() };
              return { tabs: [tab], activeId: tab.id };
            }
            const activeId = s.activeId === id ? tabs[Math.min(index, tabs.length - 1)].id : s.activeId;
            return { tabs, activeId };
          }),

        setActive: (id) => set({ activeId: id }),

        updateDraft: (id, update) =>
          set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, draft: update(t.draft) } : t)) })),

        openNode: (node) => {
          const existing = get().tabs.find((t) => t.nodeId === node.id);
          if (existing) {
            set({ activeId: existing.id });
            return;
          }
          get().newTab({ ...normalizeDraft(node.data), name: node.name }, { nodeId: node.id });
        },

        save: (id) =>
          enqueueSave(id, async () => {
            const tab = get().tabs.find((t) => t.id === id);
            if (!tab) return true;
            if (tab.groupId) {
              const edit = tab.groupEdit;
              const node = useWorkspace.getState().nodes.find((n) => n.id === tab.groupId);
              if (node && edit) {
                const data = { ...(node.data as object), ...normalizeGroup(edit) };
                await useWorkspace.getState().updateNodeData(node.id, data);
              }
              // A newer edit typed while this save was in flight must stay dirty.
              const latest = get().tabs.find((t) => t.id === id)?.groupEdit;
              if (!latest || (edit && sameGroup(latest, edit))) patchTab(id, { groupEdit: undefined });
              return true;
            }
            if (!tab.nodeId) return false;
            await useWorkspace.getState().updateNodeData(tab.nodeId, tab.draft);
            patchTab(id, { savedSnapshot: serialize(tab.draft) });
            return true;
          }),

        saveAs: async (id, parentId, name) => {
          const tab = get().tabs.find((t) => t.id === id);
          if (!tab) return;
          const draft = { ...tab.draft, name };
          const node = await useWorkspace.getState().createNode(parentId, "request", name, draft);
          patchTab(id, { draft, nodeId: node.id, savedSnapshot: serialize(draft) });
        },

        syncWithNodes: (nodes) => {
          const byId = new Map(nodes.map((n) => [n.id, n]));
          const sync = (t: Tab): Tab => {
            if (t.groupId) {
              const name = byId.get(t.groupId)!.name;
              return name === t.draft.name ? t : { ...t, draft: { ...t.draft, name } };
            }
            if (!t.nodeId) return t;
            const node = byId.get(t.nodeId);
            if (!node) return { ...t, nodeId: undefined, savedSnapshot: undefined };
            if (node.name === t.draft.name) return t;
            const draft = { ...t.draft, name: node.name };
            return { ...t, draft, savedSnapshot: isDirty(t) ? t.savedSnapshot : serialize(draft) };
          };
          set((s) => {
            // Pages of deleted groups close; tabs of deleted requests become unsaved drafts.
            const tabs = s.tabs.filter((t) => !t.groupId || byId.has(t.groupId)).map(sync);
            if (tabs.length === 0) tabs.push({ id: uid(), draft: newDraft() });
            const activeId = tabs.some((t) => t.id === s.activeId) ? s.activeId : tabs[tabs.length - 1].id;
            return { tabs, activeId };
          });
        },

        send: async (id) => {
          await flushGroupEdits();
          const tab = get().tabs.find((t) => t.id === id);
          if (!tab || tab.inFlightId || !tab.draft.url.trim()) return;
          const executionId = uid();
          patchTab(id, { inFlightId: executionId, error: undefined });
          const workspace = useWorkspace.getState();
          try {
            const { response, tests, savedTo } = await api.sendRequest({
              draft: tab.draft,
              nodeId: tab.nodeId,
              environmentId: workspace.activeEnvironmentId,
              executionId,
            });
            patchTab(id, { response, tests, savedTo, error: undefined, inFlightId: undefined });
            if (savedTo) void workspace.reloadEnvironments().catch(() => {});
          } catch (err) {
            patchTab(id, { response: undefined, tests: undefined, savedTo: undefined, error: String(err), inFlightId: undefined });
          }
          void get().refreshHistory();
          void workspace.reloadCookies().catch(() => {});
        },

        cancel: (id) => {
          const executionId = get().tabs.find((t) => t.id === id)?.inFlightId;
          if (executionId) void api.cancelRequest(executionId);
        },

        openHistory: (entry) => get().newTab(fromWireRequest(entry.request)),

        refreshHistory: async () => {
          try {
            set({ history: await api.listHistory() });
          } catch (err) {
            console.error("Failed to load history", err);
          }
        },

        clearHistory: async () => {
          await api.clearHistory();
          set({ history: [] });
        },

        toggleTheme: () => set((s) => ({ theme: s.theme === "dark" ? "light" : "dark" })),
      };
    },
    {
      name: "callman-workspace",
      version: 5,
      migrate: (persisted) => {
        const state = persisted as Pick<AppState, "tabs" | "activeId" | "theme" | "view">;
        // New draft fields must land in the saved snapshot too, or every saved tab looks modified.
        state.tabs = (state.tabs ?? []).map((t) => ({
          ...t,
          draft: normalizeDraft(t.draft),
          savedSnapshot: t.savedSnapshot && serialize(normalizeDraft(JSON.parse(t.savedSnapshot))),
          groupEdit: t.groupEdit ? normalizeGroup(t.groupEdit) : undefined,
        }));
        return state as never;
      },
      partialize: (s) => ({
        tabs: s.tabs.map(({ id, draft, nodeId, savedSnapshot, groupId, groupSection, groupEdit }) => ({
          id,
          draft,
          nodeId,
          savedSnapshot,
          groupId,
          groupSection,
          groupEdit,
        })),
        activeId: s.activeId,
        theme: s.theme,
        view: s.view,
      }),
    },
  ),
);

export const useActiveTab = () => useApp((s) => s.tabs.find((t) => t.id === s.activeId) ?? s.tabs[0]);

/** Writes unsaved collection and folder edits so the next request sees them. */
export async function flushGroupEdits() {
  const dirty = useApp.getState().tabs.filter((t) => t.groupId && t.groupEdit);
  for (const tab of dirty) await useApp.getState().save(tab.id);
}
