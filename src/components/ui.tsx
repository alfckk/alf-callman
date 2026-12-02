import clsx from "clsx";
import { type ButtonHTMLAttributes, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

let measureCanvas: CanvasRenderingContext2D | null | undefined;

function textOverflows(root: HTMLElement): boolean {
  const field = root.querySelector("input,textarea");
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    if (!field.value) return false;
    if (field.scrollWidth > field.clientWidth + 1 || field.scrollHeight > field.clientHeight + 1) return true;
    measureCanvas ??= document.createElement("canvas").getContext("2d");
    if (!measureCanvas) return false;
    const style = getComputedStyle(field);
    measureCanvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return measureCanvas.measureText(field.value).width > field.clientWidth - 16;
  }
  const clipped = root.querySelector(".truncate");
  const target = clipped instanceof HTMLElement ? clipped : root;
  return target.scrollWidth > target.clientWidth + 1;
}

/** Shows the full text, wrapped, while the truncated content is hovered (fields expand themselves while edited). */
export function OverflowText({ text, children, className }: { text: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [box, setBox] = useState<{ left: number; top: number; width: number; above: boolean } | null>(null);
  const open = hover && !focus;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el || !text || !textOverflows(el)) {
      setBox(null);
      return;
    }
    const target = el.querySelector("input,textarea") ?? el;
    const rect = target.getBoundingClientRect();
    const width = Math.min(420, Math.max(rect.width, 220));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const above = rect.bottom + 96 > window.innerHeight && rect.top > 96;
    setBox({ left, top: above ? rect.top - 6 : rect.bottom + 6, width, above });
  }, [open, text]);

  return (
    <div
      ref={ref}
      className={className}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
    >
      {children}
      {box &&
        createPortal(
          <div
            role="tooltip"
            style={{ left: box.left, top: box.top, width: box.width, transform: box.above ? "translateY(-100%)" : undefined }}
            className="pointer-events-none fixed z-[80] whitespace-pre-wrap break-all rounded-md border border-line bg-elevated px-2.5 py-1.5 font-mono text-[12px] leading-relaxed text-fg shadow-2xl"
          >
            {text}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** Single-line field that wraps and grows to show the whole value while it is being edited. */
export function WrapInput({
  value,
  onChange,
  className,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [editing, setEditing] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "";
    if (editing) el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    else el.scrollLeft = 0;
  }, [value, editing]);

  return (
    <textarea
      ref={ref}
      rows={1}
      wrap={editing ? "soft" : "off"}
      spellCheck={false}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\r?\n/g, ""))}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) e.preventDefault();
      }}
      onFocus={() => setEditing(true)}
      onBlur={() => setEditing(false)}
      className={clsx(
        "block resize-none py-[7px] leading-[18px]",
        editing ? "overflow-y-auto whitespace-pre-wrap break-all" : "overflow-hidden whitespace-nowrap",
        className,
      )}
    />
  );
}

export function IconButton({ className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={clsx(
        "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export interface TabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
  dot?: boolean;
}

export function TabStrip<T extends string>({
  items,
  active,
  onChange,
  right,
}: {
  items: TabItem<T>[];
  active: T;
  onChange: (id: T) => void;
  right?: ReactNode;
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-3">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onChange(item.id)}
          className={clsx(
            "relative flex h-full items-center gap-1.5 px-2 text-[12.5px] transition-colors",
            active === item.id ? "text-fg" : "text-muted hover:text-fg",
          )}
        >
          {item.label}
          {!!item.count && <span className="rounded bg-elevated px-1 text-[10.5px] text-muted">{item.count}</span>}
          {item.dot && <span className="h-1.5 w-1.5 rounded-full bg-accent" />}
          {active === item.id && <span className="absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-accent" />}
        </button>
      ))}
      <div className="ml-auto flex items-center gap-1">{right}</div>
    </div>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="inline-flex rounded-md bg-elevated p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => onChange(o.id)}
          className={clsx(
            "rounded px-2 py-0.5 text-[11.5px] transition-colors",
            value === o.id ? "bg-panel text-fg shadow-sm" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Checkbox({ checked, onChange, title }: { checked: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      title={title}
      onClick={() => onChange(!checked)}
      className={clsx(
        "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
        checked ? "border-accent bg-accent" : "border-muted/60 hover:border-fg",
      )}
    >
      {checked && (
        <svg viewBox="0 0 12 12" className="h-2.5 w-2.5 text-accent-fg">
          <path d="M2.5 6.5l2.2 2.2L9.5 3.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      )}
    </button>
  );
}

export function Switch({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={clsx("relative h-[18px] w-8 shrink-0 rounded-full transition-colors", checked ? "bg-accent" : "bg-line")}
    >
      <span
        className={clsx(
          "absolute left-0 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-transform",
          checked ? "translate-x-[16px]" : "translate-x-0.5",
        )}
      />
    </button>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-line bg-elevated px-1.5 py-px font-mono text-[10.5px] text-muted">{children}</kbd>
  );
}

export function EmptyState({ icon, title, hint }: { icon: ReactNode; title: string; hint?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
      <div className="opacity-50">{icon}</div>
      <div className="text-[13px] text-fg/80">{title}</div>
      {hint && <div className="text-[12px]">{hint}</div>}
    </div>
  );
}
