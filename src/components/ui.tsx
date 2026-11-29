import clsx from "clsx";
import type { ButtonHTMLAttributes, ReactNode } from "react";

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
