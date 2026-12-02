import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api } from "./lib/api";
import { flushGroupEdits, type Tab } from "./store";
import type { LoadConfig, LoadSnapshot } from "./types";
import { useWorkspace } from "./workspace";

export const defaultLoadConfig: LoadConfig = { concurrency: 10, requests: 100, durationSecs: 0 };

interface LoadTestState {
  /** Settings per tab. */
  configs: Record<string, LoadConfig>;
  /** Latest snapshot per tab. */
  results: Record<string, LoadSnapshot>;
  /** Test id → tab id, for routing progress events. */
  owners: Record<string, string>;
  /** Snapshots that arrived before `start` learned their test id. */
  unclaimed: Record<string, LoadSnapshot>;

  setConfig: (tabId: string, patch: Partial<LoadConfig>) => void;
  start: (tab: Tab) => Promise<void>;
  stop: (tabId: string) => void;
  clear: (tabId: string) => void;
  handleSnapshot: (snapshot: LoadSnapshot) => void;
}

const emptySnapshot = (id: string, config: LoadConfig): LoadSnapshot => ({
  id,
  status: "running",
  startedAt: Date.now(),
  elapsedMs: 0,
  config,
  completed: 0,
  succeeded: 0,
  failed: 0,
  errors: 0,
  rps: 0,
  avgMs: 0,
  minMs: 0,
  maxMs: 0,
  p50Ms: 0,
  p90Ms: 0,
  p95Ms: 0,
  p99Ms: 0,
  bytes: 0,
  statusCodes: [],
  errorMessages: [],
  timeline: [],
});

export const useLoadTests = create<LoadTestState>()(
  persist(
    (set, get) => ({
      configs: {},
      results: {},
      owners: {},
      unclaimed: {},

      setConfig: (tabId, patch) =>
        set((s) => ({ configs: { ...s.configs, [tabId]: { ...(s.configs[tabId] ?? defaultLoadConfig), ...patch } } })),

      start: async (tab) => {
        await flushGroupEdits();
        const config = get().configs[tab.id] ?? defaultLoadConfig;
        const id = await api.startLoadTest({
          draft: tab.draft,
          nodeId: tab.nodeId,
          environmentId: useWorkspace.getState().activeEnvironmentId,
          config,
        });
        set((s) => {
          // A short test can finish before this call returns.
          const { [id]: early, ...unclaimed } = s.unclaimed;
          return {
            owners: { ...s.owners, [id]: tab.id },
            unclaimed,
            results: { ...s.results, [tab.id]: early ?? emptySnapshot(id, config) },
          };
        });
      },

      stop: (tabId) => {
        const id = get().results[tabId]?.id;
        if (id) void api.cancelRequest(id);
      },

      clear: (tabId) =>
        set((s) => {
          const { [tabId]: _removed, ...results } = s.results;
          return { results };
        }),

      handleSnapshot: (snapshot) =>
        set((s) => {
          const tabId = s.owners[snapshot.id];
          if (!tabId) return { unclaimed: { ...s.unclaimed, [snapshot.id]: snapshot } };
          const current = s.results[tabId];
          // Ignore late progress after the final snapshot.
          if (current?.id === snapshot.id && current.status !== "running") return s;
          return { results: { ...s.results, [tabId]: snapshot } };
        }),
    }),
    {
      name: "callman-load-tests",
      partialize: (s) => ({ configs: s.configs }),
    },
  ),
);
