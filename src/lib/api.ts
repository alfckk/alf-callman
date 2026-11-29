import { invoke, isTauri } from "@tauri-apps/api/core";
import type {
  Environment,
  HistoryEntry,
  ImportNode,
  LoadConfig,
  NodeKind,
  RequestDraft,
  Run,
  RunConfig,
  RunResult,
  SendResult,
  StoredCookie,
  TreeNode,
} from "../types";

function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    return Promise.reject(new Error("Callman must run inside the desktop app (npm run tauri dev)"));
  }
  return invoke<T>(command, args);
}

export const api = {
  sendRequest: (args: { draft: RequestDraft; nodeId?: string; environmentId?: string | null; executionId: string }) =>
    call<SendResult>("send_request", {
      draft: args.draft,
      nodeId: args.nodeId ?? null,
      environmentId: args.environmentId ?? null,
      executionId: args.executionId,
    }),
  cancelRequest: (id: string) => call<void>("cancel_request", { id }),
  listHistory: (limit = 200) => call<HistoryEntry[]>("list_history", { limit }),
  clearHistory: () => call<void>("clear_history"),
  requestHistory: (requestId: string, limit = 100) => call<HistoryEntry[]>("request_history", { requestId, limit }),
  startLoadTest: (args: { draft: RequestDraft; nodeId?: string; environmentId?: string | null; config: LoadConfig }) =>
    call<string>("start_load_test", {
      draft: args.draft,
      nodeId: args.nodeId ?? null,
      environmentId: args.environmentId ?? null,
      config: args.config,
    }),

  listNodes: () => call<TreeNode[]>("list_nodes"),
  createNode: (parentId: string | null, kind: NodeKind, name: string, data?: unknown) =>
    call<TreeNode>("create_node", { parentId, kind, name, data: data ?? null }),
  updateNode: (id: string, patch: { name?: string; data?: unknown }) =>
    call<void>("update_node", { id, name: patch.name ?? null, data: patch.data ?? null }),
  moveNode: (id: string, parentId: string | null, index: number) => call<void>("move_node", { id, parentId, index }),
  deleteNode: (id: string) => call<void>("delete_node", { id }),
  duplicateNode: (id: string) => call<string>("duplicate_node", { id }),
  importNodes: (parentId: string | null, nodes: ImportNode[]) => call<string[]>("import_nodes", { parentId, nodes }),

  listEnvironments: () => call<Environment[]>("list_environments"),
  saveEnvironment: (environment: Environment) => call<Environment>("save_environment", { environment }),
  deleteEnvironment: (id: string) => call<void>("delete_environment", { id }),

  listCookies: () => call<StoredCookie[]>("list_cookies"),
  deleteCookie: (c: Pick<StoredCookie, "domain" | "path" | "name">) =>
    call<void>("delete_cookie", { domain: c.domain, path: c.path, name: c.name }),
  clearCookies: (domain?: string) => call<void>("clear_cookies", { domain: domain ?? null }),

  startRun: (config: RunConfig) => call<Run>("start_run", { config }),
  cancelRun: (id: string) => call<void>("cancel_request", { id }),
  listRuns: (limit = 100) => call<Run[]>("list_runs", { limit }),
  getRunResults: (id: string) => call<RunResult[]>("get_run_results", { id }),
  deleteRun: (id: string) => call<void>("delete_run", { id }),
};
