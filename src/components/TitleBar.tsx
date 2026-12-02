import { getCurrentWindow } from "@tauri-apps/api/window";
import clsx from "clsx";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

const WINDOWS = /Windows/i.test(navigator.userAgent);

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

function WinIcon({ children }: { children: ReactNode }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className="stroke-current">
      {children}
    </svg>
  );
}

/** Replaces the native title-bar buttons. macOS keeps them on the left; Windows puts caption buttons on the right. */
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

  const zoom = () => void appWindow.toggleMaximize();

  return (
    <div className="flex h-9 shrink-0 items-stretch border-b border-line bg-base select-none">
      {!WINDOWS && (
        <div className="group flex items-center gap-2 pl-3.5" data-focused={focused}>
          <Light title="Close" color="group-hover:!bg-accent" onClick={() => void appWindow.close()}>
            <X size={8} strokeWidth={3} />
          </Light>
          <Light title="Minimize" color="group-hover:!bg-warning" onClick={() => void appWindow.minimize()}>
            <Minus size={8} strokeWidth={3} />
          </Light>
          <Light title={maximized ? "Restore" : "Maximize"} color="group-hover:!bg-success" onClick={zoom}>
            {maximized ? <Minimize2 size={7} strokeWidth={3} /> : <Maximize2 size={7} strokeWidth={3} />}
          </Light>
        </div>
      )}
      <div data-tauri-drag-region className="relative min-w-0 flex-1">
        <span
          data-tauri-drag-region
          className={clsx(
            "pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] font-medium",
            focused ? "text-muted" : "text-muted/50",
          )}
        >
          Callman
        </span>
      </div>
      {WINDOWS && (
        <div className={clsx("flex", !focused && "opacity-50")}>
          <button type="button" title="Minimize" aria-label="Minimize" onClick={() => void appWindow.minimize()} className="flex w-[46px] items-center justify-center text-fg hover:bg-hover">
            <WinIcon>
              <path d="M1 5.5h8" fill="none" strokeWidth="1" />
            </WinIcon>
          </button>
          <button
            type="button"
            title={maximized ? "Restore" : "Maximize"}
            aria-label={maximized ? "Restore" : "Maximize"}
            onClick={zoom}
            className="flex w-[46px] items-center justify-center text-fg hover:bg-hover"
          >
            {maximized ? (
              <WinIcon>
                <path d="M3 1.5h5.5V7" fill="none" strokeWidth="1" />
                <rect x="1" y="3" width="6" height="6" fill="none" strokeWidth="1" />
              </WinIcon>
            ) : (
              <WinIcon>
                <rect x="1" y="1" width="8" height="8" fill="none" strokeWidth="1" />
              </WinIcon>
            )}
          </button>
          <button type="button" title="Close" aria-label="Close" onClick={() => void appWindow.close()} className="flex w-[46px] items-center justify-center text-fg hover:bg-[#c42b1c] hover:text-white">
            <WinIcon>
              <path d="M2 2l6 6M8 2L2 8" fill="none" strokeWidth="1" />
            </WinIcon>
          </button>
        </div>
      )}
    </div>
  );
}
