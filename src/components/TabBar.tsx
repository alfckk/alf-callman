import { ask } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import { Box, Cookie, Copy, Folder, Layers, Loader2, Moon, Plus, Save, Sun, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { methodColor } from "../lib/format";
import { isDirty, type Tab, useApp } from "../store";
import { GLOBALS_ID } from "../types";
import { useWorkspace } from "../workspace";
import { type MenuEntry, menuHandler } from "./overlays";
import { saveTab } from "./RequestPanel";
import { IconButton } from "./ui";

export const tabTitle = (tab: Tab) =>
  tab.nodeId || tab.groupId ? tab.draft.name : tab.draft.url.replace(/^https?:\/\//, "").split("?")[0] || tab.draft.name;

export async function closeTabSafely(tab: Tab) {
  await closeTabs([tab]);
}

/** Closes tabs, asking once if any of them has unsaved changes. */
async function closeTabs(tabs: Tab[]) {
  const dirty = tabs.filter(isDirty);
  if (dirty.length > 0) {
    const message =
      dirty.length === 1 ? `"${dirty[0].draft.name}" has unsaved changes. Close anyway?` : `${dirty.length} tabs have unsaved changes. Close anyway?`;
    if (!(await ask(message, { title: "Unsaved changes", kind: "warning", okLabel: "Discard" }))) return;
  }
  tabs.forEach((t) => useApp.getState().closeTab(t.id));
}

function tabMenu(tab: Tab): MenuEntry[] {
  const { tabs, duplicateTab } = useApp.getState();
  const index = tabs.findIndex((t) => t.id === tab.id);
  const others = tabs.filter((t) => t.id !== tab.id);
  const right = tabs.slice(index + 1);
  return [
    { label: "Close", icon: <X size={13} />, onSelect: () => void closeTabs([tab]) },
    { label: "Close Others", disabled: others.length === 0, onSelect: () => void closeTabs(others) },
    { label: "Close Tabs to the Right", disabled: right.length === 0, onSelect: () => void closeTabs(right) },
    "separator",
    ...(tab.groupId
      ? []
      : [
          { label: "Duplicate", icon: <Copy size={13} />, onSelect: () => duplicateTab(tab.id) },
          { label: tab.nodeId ? "Save" : "Save to Collection…", icon: <Save size={13} />, shortcut: "⌘S", onSelect: () => void saveTab(tab.id) },
        ]),
    ...(tab.groupId && isDirty(tab) ? [{ label: "Save", icon: <Save size={13} />, shortcut: "⌘S", onSelect: () => void saveTab(tab.id) }] : []),
  ];
}

export function TabBar() {
  const tabs = useApp((s) => s.tabs);
  const activeId = useApp((s) => s.activeId);
  const theme = useApp((s) => s.theme);
  const { setActive, newTab, toggleTheme } = useApp.getState();
  const nodes = useWorkspace((s) => s.nodes);
  const groupKinds = new Map(nodes.map((n) => [n.id, n.kind]));
  const strip = useRef<HTMLDivElement>(null);

  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  return (
    <div className="flex h-10 shrink-0 items-stretch border-b border-line bg-base">
      <div ref={strip} className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          const dirty = isDirty(tab);
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={active}
              title={tab.draft.url}
              onClick={() => setActive(tab.id)}
              onAuxClick={(e) => e.button === 1 && void closeTabSafely(tab)}
              onContextMenu={menuHandler(() => tabMenu(tab))}
              className={clsx(
                "group relative flex w-48 shrink-0 cursor-pointer items-center gap-2 border-r border-line pl-3 pr-1.5 transition-colors",
                active ? "bg-panel" : "hover:bg-panel/60",
              )}
            >
              {active && <span className="absolute inset-x-0 top-0 h-0.5 bg-accent" />}
              {tab.groupId ? (
                groupKinds.get(tab.groupId) === "folder" ? (
                  <Folder size={13} className="shrink-0 text-muted" />
                ) : (
                  <Box size={13} className="shrink-0 text-accent" />
                )
              ) : (
                <span className={clsx("font-mono text-[10.5px] font-bold", methodColor(tab.draft.method))}>{tab.draft.method}</span>
              )}
              <span
                className={clsx("min-w-0 flex-1 truncate text-[12.5px]", active ? "text-fg" : "text-muted", !tab.nodeId && !tab.groupId && "italic")}
              >
                {tabTitle(tab)}
              </span>
              {tab.inFlightId ? (
                <Loader2 size={13} className="mr-1.5 animate-spin text-accent" />
              ) : (
                <div className="relative flex h-5 w-5 items-center justify-center">
                  {dirty && <span className="absolute h-2 w-2 rounded-full bg-accent group-hover:hidden" title="Unsaved changes" />}
                  <IconButton
                    className={clsx("h-5 w-5", dirty ? "hidden group-hover:flex" : "opacity-0 group-hover:opacity-100")}
                    title="Close tab"
                    onClick={(e) => {
                      e.stopPropagation();
                      void closeTabSafely(tab);
                    }}
                  >
                    <X size={13} />
                  </IconButton>
                </div>
              )}
            </div>
          );
        })}
        <IconButton className="m-1.5 self-center" title="New tab (⌘T)" onClick={() => newTab()}>
          <Plus size={16} />
        </IconButton>
      </div>
      <div className="flex items-center gap-1 border-l border-line px-2">
        <EnvironmentPicker />
        <IconButton title="Cookie jar" onClick={() => useWorkspace.getState().openModal({ type: "cookies" })}>
          <Cookie size={15} />
        </IconButton>
        <IconButton title="Toggle theme" onClick={toggleTheme}>
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </IconButton>
      </div>
    </div>
  );
}

function EnvironmentPicker() {
  const environments = useWorkspace((s) => s.environments);
  const activeId = useWorkspace((s) => s.activeEnvironmentId);
  const { setActiveEnvironment, openModal } = useWorkspace.getState();
  return (
    <div className="flex h-7 items-center rounded-md border border-line bg-panel">
      <select
        value={activeId ?? ""}
        onChange={(e) => setActiveEnvironment(e.target.value || null)}
        title="Active environment"
        className={clsx("h-full max-w-40 cursor-pointer appearance-none bg-transparent pl-2.5 pr-2 text-[12px] outline-none", !activeId && "text-muted")}
      >
        <option value="">No environment</option>
        {environments
          .filter((e) => e.id !== GLOBALS_ID)
          .map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
      </select>
      <IconButton
        className="h-full w-7 rounded-l-none border-l border-line"
        title="Manage environments"
        onClick={() => openModal({ type: "environments", environmentId: activeId ?? undefined })}
      >
        <Layers size={13} />
      </IconButton>
    </div>
  );
}
