import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { xml } from "@codemirror/lang-xml";
import { EditorView } from "@codemirror/view";
import { vscodeDark, vscodeLight } from "@uiw/codemirror-theme-vscode";
import CodeMirror from "@uiw/react-codemirror";
import { useMemo } from "react";
import { useApp } from "../store";

export type EditorLanguage = "json" | "xml" | "html" | "javascript" | "text";

const transparentBackground = EditorView.theme({
  "&": { backgroundColor: "transparent !important" },
  ".cm-gutters": { backgroundColor: "transparent !important", border: "none" },
});

export function CodeEditor({
  value,
  onChange,
  language = "text",
  readOnly = false,
  placeholder,
}: {
  value: string;
  onChange?: (value: string) => void;
  language?: EditorLanguage;
  readOnly?: boolean;
  placeholder?: string;
}) {
  const theme = useApp((s) => s.theme);
  const extensions = useMemo(() => {
    const lang = language === "json" ? [json()] : language === "xml" ? [xml()] : language === "html" ? [html()] : [];
    return [...lang, transparentBackground, EditorView.lineWrapping];
  }, [language]);

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      readOnly={readOnly}
      editable={!readOnly}
      placeholder={placeholder}
      theme={theme === "dark" ? vscodeDark : vscodeLight}
      extensions={extensions}
      height="100%"
      className="h-full"
      basicSetup={{ foldGutter: true, highlightActiveLine: !readOnly, autocompletion: false }}
    />
  );
}
