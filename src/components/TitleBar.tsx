import { getCurrentWindow } from "@tauri-apps/api/window";
import clsx from "clsx";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

function Light({ title, color, onClick, children }: { title: string; color: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={clsx(
        "flex h-3 w-3 items-center justify-center rounded-full bg-line text-transparent transition-colors",
        "group-data-[focused=true]:bg-muted/50 group-hover:text-black/70",
        color,
      )}
    >
      {children}
    </button>
  );
}

/** Replaces the native title bar (the window is created without decorations). */
export function TitleBar() {
  const appWindow = useMemo(getCurrentWindow, []);
  const [focused, setFocused] = useState(true);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const sync = () => void appWindow.isMaximized().then(setMaximized);
    sync();
    const listeners = [appWindow.onFocusChanged((e) => setFocused(e.payload)), appWindow.onResized(sync)];
    return () => listeners.forEach((l) => void l.then((stop) => stop()));
  }, [appWindow]);

  return (
    <div data-tauri-drag-region className="relative flex h-9 shrink-0 items-center border-b border-line bg-base px-3.5 select-none">
      <div className="group flex items-center gap-2" data-focused={focused}>
        <Light title="Close" color="group-hover:!bg-accent" onClick={() => void appWindow.close()}>
          <X size={8} strokeWidth={3} />
        </Light>
        <Light title="Minimize" color="group-hover:!bg-warning" onClick={() => void appWindow.minimize()}>
          <Minus size={8} strokeWidth={3} />
        </Light>
        <Light title={maximized ? "Restore" : "Maximize"} color="group-hover:!bg-success" onClick={() => void appWindow.toggleMaximize()}>
          {maximized ? <Minimize2 size={7} strokeWidth={3} /> : <Maximize2 size={7} strokeWidth={3} />}
        </Light>
      </div>
      <span
        data-tauri-drag-region
        className={clsx("pointer-events-none absolute inset-x-0 text-center text-[12px] font-medium", focused ? "text-muted" : "text-muted/50")}
      >
        Callman
      </span>
    </div>
  );
}
