import clsx from "clsx";
import { CheckCircle2, X, XCircle } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";
import { IconButton } from "./ui";

/* ---------- Toasts ---------- */

interface Toast {
  id: number;
  message: string;
  tone: "success" | "error";
}

const useToasts = create<{ toasts: Toast[] }>(() => ({ toasts: [] }));
let toastSeq = 0;

export function toast(message: string, tone: Toast["tone"] = "success") {
  const id = ++toastSeq;
  useToasts.setState((s) => ({ toasts: [...s.toasts, { id, message, tone }] }));
  setTimeout(() => useToasts.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), tone === "error" ? 5000 : 2500);
}

export const toastError = (err: unknown) => toast(err instanceof Error ? err.message : String(err), "error");

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex flex-col items-end gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto flex max-w-sm items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2 text-[12.5px] shadow-xl"
        >
          {t.tone === "success" ? (
            <CheckCircle2 size={15} className="shrink-0 text-success" />
          ) : (
            <XCircle size={15} className="shrink-0 text-danger" />
          )}
          <span className="select-text">{t.message}</span>
        </div>
      ))}
    </div>
  );
}

/* ---------- Modal ---------- */

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = "max-w-2xl",
  height,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
  height?: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div
        className={clsx("flex max-h-full w-full flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl", width, height)}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
          <div className="text-[14px] font-semibold">{title}</div>
          <IconButton onClick={onClose} title="Close">
            <X size={16} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
        {footer && <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Button({
  variant = "secondary",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" }) {
  return (
    <button
      type="button"
      className={clsx(
        "inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium transition-all active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50",
        variant === "primary" && "bg-accent text-accent-fg hover:brightness-110",
        variant === "secondary" && "border border-line bg-elevated text-fg hover:bg-hover",
        variant === "danger" && "border border-danger/40 text-danger hover:bg-danger/10",
        className,
      )}
      {...props}
    />
  );
}

export const inputClass =
  "h-8 w-full rounded-md border border-line bg-elevated px-2.5 text-[12.5px] outline-none placeholder:text-muted/60 focus:border-accent";

/* ---------- Context menu ---------- */

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
}

export type MenuEntry = MenuItem | "separator";

interface OpenMenu {
  x: number;
  y: number;
  items: MenuEntry[];
}

const useMenu = create<{ menu: OpenMenu | null }>(() => ({ menu: null }));

/** Shows a context menu at the event position (or below the element for clicks on buttons). */
export function openMenu(at: { clientX: number; clientY: number } | { x: number; y: number }, items: MenuEntry[]) {
  // Native MouseEvents also have `x`/`y`, so test for `clientX` to tell events from points.
  const pos = "clientX" in at ? { x: at.clientX, y: at.clientY } : { x: at.x, y: at.y };
  if (items.length) useMenu.setState({ menu: { ...pos, items } });
}

/** Opens a menu below `el`, for "more actions" buttons. */
export function openMenuBelow(el: Element, items: MenuEntry[]) {
  const r = el.getBoundingClientRect();
  openMenu({ x: r.left, y: r.bottom + 4 }, items);
}

/** Right-click handler for an element with its own menu. */
export const menuHandler = (items: () => MenuEntry[]) => (e: React.MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  openMenu(e, items());
};

export function ContextMenuHost() {
  const menu = useMenu((s) => s.menu);
  if (!menu) return null;
  return <ContextMenu {...menu} onClose={() => useMenu.setState({ menu: null })} />;
}

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({ x: Math.min(x, window.innerWidth - width - 8), y: Math.min(y, window.innerHeight - height - 8) });
  }, [x, y]);

  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      style={{ left: pos.x, top: pos.y }}
      role="menu"
      className="fixed z-[60] min-w-[180px] rounded-lg border border-line bg-panel p-1 shadow-2xl"
      onContextMenu={(e) => e.preventDefault()}
      // Keep focus (and the text selection) in the field the menu acts on.
      onMouseDown={(e) => e.preventDefault()}
    >
      {items.map((item, i) =>
        item === "separator" ? (
          <div key={i} className="my-1 h-px bg-line" />
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
            className={clsx(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] hover:bg-hover disabled:pointer-events-none disabled:opacity-40",
              item.danger ? "text-danger" : "text-fg",
            )}
          >
            <span className="flex w-4 justify-center text-muted">{item.icon}</span>
            <span className="flex-1">{item.label}</span>
            {item.shortcut && <span className="text-[11px] text-muted">{item.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}
