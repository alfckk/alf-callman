import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api } from "./lib/api";
import { flushGroupEdits } from "./store";
import type { Run, RunConfig, RunEvent, RunResult } from "./types";
import { useWorkspace } from "./workspace";

export interface RunnerForm {
  targetId: string | null;
  /** Requests unchecked in the request list. */
  excluded: string[];
  iterations: number;
  delayMs: number;
  parallel: boolean;
  concurrency: number;
  stopOnFailure: boolean;
  data: Record<string, string>[];
  dataName: string | null;
}

interface RunnerState {
  form: RunnerForm;
  runs: Run[];
  /** Run shown in the report; null shows the configuration form. */
  selectedRunId: string | null;
  results: Record<string, RunResult[]>;

  setForm: (patch: Partial<RunnerForm>) => void;
  /** Prepares a new run of `targetId` and shows the configuration form. */
  configure: (targetId: string) => void;
  loadRuns: () => Promise<void>;
  selectRun: (id: string | null) => Promise<void>;
  start: (config: RunConfig) => Promise<void>;
  cancel: (id: string) => Promise<void>;
  deleteRun: (id: string) => Promise<void>;
  handleEvent: (event: RunEvent) => void;
}

const defaultForm: RunnerForm = {
  targetId: null,
  excluded: [],
  iterations: 1,
  delayMs: 0,
  parallel: false,
  concurrency: 4,
  stopOnFailure: false,
  data: [],
  dataName: null,
};

const upsert = (runs: Run[], run: Run) =>
  runs.some((r) => r.id === run.id) ? runs.map((r) => (r.id === run.id ? run : r)) : [run, ...runs];

export const useRunner = create<RunnerState>()(
  persist(
    (set, get) => ({
      form: defaultForm,
      runs: [],
      selectedRunId: null,
      results: {},

      setForm: (patch) => set((s) => ({ form: { ...s.form, ...patch } })),

      configure: (targetId) =>
        set((s) => ({ form: { ...s.form, targetId, excluded: s.form.targetId === targetId ? s.form.excluded : [] }, selectedRunId: null })),

      loadRuns: async () => {
        set({ runs: await api.listRuns() });
      },

      selectRun: async (id) => {
        set({ selectedRunId: id });
        if (id && !get().results[id]) {
          const results = await api.getRunResults(id);
          set((s) => ({ results: { ...s.results, [id]: results } }));
        }
      },

      start: async (config) => {
        await flushGroupEdits();
        const run = await api.startRun(config);
        // Progress events can arrive before this call returns; keep what they delivered.
        set((s) => ({
          runs: upsert(s.runs, s.runs.find((r) => r.id === run.id) ?? run),
          results: { ...s.results, [run.id]: s.results[run.id] ?? [] },
          selectedRunId: run.id,
        }));
      },

      cancel: (id) => api.cancelRun(id),

      deleteRun: async (id) => {
        await api.deleteRun(id);
        set((s) => {
          const { [id]: _removed, ...results } = s.results;
          return { runs: s.runs.filter((r) => r.id !== id), results, selectedRunId: s.selectedRunId === id ? null : s.selectedRunId };
        });
      },

      handleEvent: (event) => {
        if (event.type === "result") {
          set((s) => {
            const existing = s.results[event.runId] ?? [];
            if (existing.some((r) => r.id === event.result.id)) return s;
            return {
              results: { ...s.results, [event.runId]: [...existing, event.result] },
              runs: s.runs.map((r) => (r.id === event.runId ? { ...r, summary: event.summary } : r)),
            };
          });
        } else {
          set((s) => ({ runs: upsert(s.runs, event.run) }));
          if (event.type === "finished") void useWorkspace.getState().reloadCookies().catch(() => {});
        }
      },
    }),
    {
      name: "callman-runner",
      partialize: (s) => ({ form: { ...s.form, data: [], dataName: null } }),
    },
  ),
);

/** Results in display order: by iteration, then request position. */
export const sortResults = (results: RunResult[]) =>
  [...results].sort((a, b) => a.iteration - b.iteration || a.index - b.index || a.startedAt - b.startedAt);
