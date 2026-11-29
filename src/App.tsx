import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { GroupPage } from "./components/GroupPage";
import { installGlobalMenu } from "./components/globalMenu";
import { ModalHost } from "./components/Modals";
import { ContextMenuHost, Toaster, toastError } from "./components/overlays";
import { RequestPanel, saveTab } from "./components/RequestPanel";
import { ResponsePanel } from "./components/ResponsePanel";
import { RunnerView } from "./components/RunnerView";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { TitleBar } from "./components/TitleBar";
import { useLoadTests } from "./loadtest";
import { useRunner } from "./runner";
import { useActiveTab, useApp } from "./store";
import type { LoadSnapshot, RunEvent } from "./types";
import { useWorkspace } from "./workspace";

const handle = "bg-line transition-colors hover:bg-accent data-[separator=active]:bg-accent";

export default function App() {
  const tab = useActiveTab();
  const theme = useApp((s) => s.theme);
  const view = useApp((s) => s.view);

  useEffect(() => {
    document.documentElement.classList.toggle("light", theme === "light");
  }, [theme]);

  useEffect(() => installGlobalMenu(), []);

  useEffect(() => {
    if (!isTauri()) return;
    const listeners = [
      listen<RunEvent>("run-event", (e) => useRunner.getState().handleEvent(e.payload)),
      listen<LoadSnapshot>("load-test", (e) => useLoadTests.getState().handleSnapshot(e.payload)),
    ];
    void useRunner.getState().loadRuns().catch(toastError);
    return () => listeners.forEach((l) => void l.then((stop) => stop()));
  }, []);

  useEffect(() => {
    void useWorkspace
      .getState()
      .load()
      .then(() => useApp.getState().syncWithNodes(useWorkspace.getState().nodes))
      .catch(toastError);
    return useWorkspace.subscribe((state, prev) => {
      if (state.nodes !== prev.nodes) useApp.getState().syncWithNodes(state.nodes);
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || useWorkspace.getState().modal || useApp.getState().view === "runner") return;
      const { activeId, send, newTab } = useApp.getState();
      const key = e.key.toLowerCase();
      if (key === "enter") {
        e.preventDefault();
        if (!useApp.getState().tabs.find((t) => t.id === activeId)?.groupId) void send(activeId);
      } else if (key === "t") {
        e.preventDefault();
        newTab();
      } else if (key === "s") {
        e.preventDefault();
        void saveTab(activeId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex h-full flex-col">
      {isTauri() && <TitleBar />}
      <Group orientation="horizontal" className="min-h-0 flex-1">
        <Panel id="sidebar" defaultSize={300} minSize={220} maxSize={520} groupResizeBehavior="preserve-pixel-size">
          <Sidebar />
        </Panel>
        <Separator className={`w-px ${handle}`} />
        <Panel id="main" minSize={480}>
          {view === "runner" ? (
            <RunnerView />
          ) : (
            <div className="flex h-full flex-col">
              <TabBar />
              {tab.groupId ? (
                <GroupPage key={tab.id} tab={tab} />
              ) : (
                <Group orientation="vertical" className="min-h-0 flex-1">
                  <Panel id="request" defaultSize="45" minSize={160}>
                    <RequestPanel key={tab.id} tab={tab} />
                  </Panel>
                  <Separator className={`h-px ${handle}`} />
                  <Panel id="response" minSize={160}>
                    <ResponsePanel key={tab.id} tab={tab} />
                  </Panel>
                </Group>
              )}
            </div>
          )}
        </Panel>
      </Group>
      <ModalHost />
      <ContextMenuHost />
      <Toaster />
    </div>
  );
}
