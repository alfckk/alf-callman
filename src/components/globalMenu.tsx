import { EditorView } from "@codemirror/view";
import { isTauri } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { ClipboardPaste, Copy, Scissors, TextSelect } from "lucide-react";
import { type MenuEntry, openMenu, toastError } from "./overlays";

const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "email", "password", "tel", "number", ""]);

export const copyText = (text: string) => (isTauri() ? writeText(text) : navigator.clipboard.writeText(text));
const pasteText = () => (isTauri() ? readText() : navigator.clipboard.readText());

type Editable = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

function editableAt(target: EventTarget | null): Editable | null {
  if (!(target instanceof Element)) return null;
  if (target instanceof HTMLTextAreaElement) return target;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type) ? target : null;
  const editable = target.closest<HTMLElement>("[contenteditable=true], .cm-content");
  return editable;
}

const isField = (el: Editable): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

function selectedText(el: Editable | null): string {
  if (el && isField(el)) {
    // Number inputs do not expose a selection range.
    try {
      const { selectionStart: start, selectionEnd: end } = el;
      if (start != null && end != null) return el.value.slice(start, end);
    } catch {
      /* fall through */
    }
    return "";
  }
  return window.getSelection()?.toString() ?? "";
}

function readOnly(el: Editable): boolean {
  if (isField(el)) return el.readOnly || el.disabled;
  return el.getAttribute("contenteditable") === "false" || el.getAttribute("aria-readonly") === "true";
}

/** Inserts text as if typed, so React and CodeMirror see a normal input event. */
function insert(el: Editable, text: string) {
  el.focus();
  document.execCommand("insertText", false, text);
}

const run = (fn: () => Promise<unknown> | void) => () => void Promise.resolve(fn()).catch(toastError);

/** CodeMirror renders only the visible lines, so it is driven through its own API. */
function codeMirrorMenu(view: EditorView): MenuEntry[] {
  const { state } = view;
  const range = state.selection.main;
  const selection = state.sliceDoc(range.from, range.to);
  const writable = !state.readOnly && view.contentDOM.getAttribute("contenteditable") !== "false";
  return [
    {
      label: "Cut",
      icon: <Scissors size={13} />,
      shortcut: "⌘X",
      disabled: !selection || !writable,
      onSelect: run(async () => {
        await copyText(selection);
        view.dispatch(view.state.replaceSelection(""));
        view.focus();
      }),
    },
    { label: "Copy", icon: <Copy size={13} />, shortcut: "⌘C", disabled: !selection, onSelect: run(() => copyText(selection)) },
    {
      label: "Paste",
      icon: <ClipboardPaste size={13} />,
      shortcut: "⌘V",
      disabled: !writable,
      onSelect: run(async () => {
        const text = await pasteText();
        if (text) view.dispatch(view.state.replaceSelection(text));
        view.focus();
      }),
    },
    "separator",
    {
      label: "Select All",
      icon: <TextSelect size={13} />,
      shortcut: "⌘A",
      onSelect: () => {
        view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
        view.focus();
      },
    },
  ];
}

function editMenu(el: Editable): MenuEntry[] {
  const view = el.classList.contains("cm-content") ? EditorView.findFromDOM(el) : null;
  if (view) return codeMirrorMenu(view);
  const selection = selectedText(el);
  const writable = !readOnly(el);
  return [
    {
      label: "Cut",
      icon: <Scissors size={13} />,
      shortcut: "⌘X",
      disabled: !selection || !writable,
      onSelect: run(async () => {
        await copyText(selection);
        el.focus();
        document.execCommand("delete");
      }),
    },
    { label: "Copy", icon: <Copy size={13} />, shortcut: "⌘C", disabled: !selection, onSelect: run(() => copyText(selection)) },
    {
      label: "Paste",
      icon: <ClipboardPaste size={13} />,
      shortcut: "⌘V",
      disabled: !writable,
      onSelect: run(async () => {
        const text = await pasteText();
        if (text) insert(el, text);
      }),
    },
    "separator",
    {
      label: "Select All",
      icon: <TextSelect size={13} />,
      shortcut: "⌘A",
      onSelect: () => {
        el.focus();
        if (isField(el)) el.select();
        else document.execCommand("selectAll");
      },
    },
  ];
}

/**
 * Replaces the webview's native context menu everywhere. Elements with their own menu call
 * `preventDefault` first and are left alone; text fields get edit actions, selected text gets Copy.
 */
export function installGlobalMenu(): () => void {
  const onContextMenu = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    const el = editableAt(e.target);
    if (el) {
      openMenu(e, editMenu(el));
      return;
    }
    const selection = selectedText(null);
    if (selection) {
      openMenu(e, [{ label: "Copy", icon: <Copy size={13} />, shortcut: "⌘C", onSelect: () => void copyText(selection).catch(toastError) }]);
    }
  };
  window.addEventListener("contextmenu", onContextMenu);
  return () => window.removeEventListener("contextmenu", onContextMenu);
}
