import clsx from "clsx";
import { useLayoutEffect, useRef } from "react";
import { type Scope, tokenize } from "../lib/variables";

/**
 * Single-line input that highlights `{{variables}}`: known ones in blue, unknown ones in red.
 * A highlighted copy of the text sits behind a transparent input and follows its scroll position.
 */
export function VariableInput({
  value,
  onChange,
  onEnter,
  scope,
  placeholder,
  autoFocus,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  scope: Scope;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const sync = () => {
    if (overlayRef.current && inputRef.current) overlayRef.current.scrollLeft = inputRef.current.scrollLeft;
  };
  useLayoutEffect(sync, [value]);

  const text = "font-mono text-[13px] px-3";
  return (
    <div className={clsx("relative h-full min-w-0 flex-1", className)}>
      <div ref={overlayRef} aria-hidden className={clsx("pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre", text)}>
        <span>
          {tokenize(value, scope).map((seg, i) =>
            seg.variable ? (
              <span
                key={i}
                className={clsx("rounded-sm", seg.variable.resolved ? "bg-info/15 text-info" : "bg-danger/15 text-danger")}
              >
                {seg.text}
              </span>
            ) : (
              <span key={i}>{seg.text}</span>
            ),
          )}
        </span>
      </div>
      <input
        ref={inputRef}
        autoFocus={autoFocus}
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onScroll={sync}
        onSelect={sync}
        onKeyUp={sync}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) onEnter?.();
        }}
        className={clsx(
          "absolute inset-0 h-full w-full bg-transparent text-transparent caret-fg outline-none placeholder:text-muted/60 selection:bg-accent/30",
          text,
        )}
      />
    </div>
  );
}
