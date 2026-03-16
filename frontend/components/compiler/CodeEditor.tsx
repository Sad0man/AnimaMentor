"use client";

import dynamic from "next/dynamic";
import { useMemo, useRef } from "react";
import type * as Monaco from "monaco-editor";
import { CompilerLanguage } from "@/lib/api";

const MonacoEditor = dynamic(() => import("@monaco-editor/react"), { ssr: false });

export interface EditorIssue {
  message: string;
  line: number;
}

export type EditorTheme = "light" | "dark" | "night-owl";

interface Props {
  value: string;
  language: CompilerLanguage;
  onChange: (next: string) => void;
  onIssuesChange: (issues: EditorIssue[]) => void;
  theme: EditorTheme;
  onThemeChange: (theme: EditorTheme) => void;
}

function toMonacoLanguage(language: CompilerLanguage): string {
  if (language === "cpp") return "cpp";
  if (language === "javascript") return "javascript";
  return language;
}

function heuristicIssues(code: string, language: CompilerLanguage): EditorIssue[] {
  const issues: EditorIssue[] = [];
  const lines = code.split("\n");

  const stack: Array<{ ch: string; line: number }> = [];
  const openers = new Set(["(", "{", "["]);
  const closerMap: Record<string, string> = {
    ")": "(",
    "}": "{",
    "]": "[",
  };

  lines.forEach((line, idx) => {
    for (const ch of line) {
      if (openers.has(ch)) stack.push({ ch, line: idx + 1 });
      if (ch in closerMap) {
        const top = stack.at(-1);
        if (!top || top.ch !== closerMap[ch]) {
          issues.push({ line: idx + 1, message: `Unmatched '${ch}'` });
          break;
        }
        stack.pop();
      }
    }

    if (language === "python") {
      const trimmed = line.trim();
      const needsColon = /^(if|elif|else|for|while|def|class|try|except|with)\b/.test(trimmed);
      if (needsColon && trimmed.length > 0 && !trimmed.endsWith(":")) {
        issues.push({ line: idx + 1, message: "Possible missing ':'" });
      }
    }

    if (language !== "python") {
      const trimmed = line.trim();
      if (
        trimmed &&
        !trimmed.startsWith("//") &&
        !trimmed.startsWith("#") &&
        !trimmed.endsWith(";") &&
        !trimmed.endsWith("{") &&
        !trimmed.endsWith("}") &&
        !trimmed.includes("if (") &&
        !trimmed.includes("for (") &&
        !trimmed.includes("while (")
      ) {
        if (/(return|printf|cout|System\.out\.println|console\.log|int\s+\w+\s*=|String\s+\w+\s*=)/.test(trimmed)) {
          issues.push({ line: idx + 1, message: "Possible missing ';'" });
        }
      }
    }
  });

  stack.forEach((left) => issues.push({ line: left.line, message: `Unclosed '${left.ch}'` }));
  return issues.slice(0, 8);
}

function toMonacoTheme(theme: EditorTheme): string {
  if (theme === "dark") return "vs-dark";
  if (theme === "night-owl") return "animamentor-night-owl";
  return "vs";
}

function defineNightOwlTheme(monaco: typeof Monaco): void {
  monaco.editor.defineTheme("animamentor-night-owl", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "637777", fontStyle: "italic" },
      { token: "keyword", foreground: "C792EA" },
      { token: "number", foreground: "F78C6C" },
      { token: "string", foreground: "ECC48D" },
      { token: "type", foreground: "82AAFF" },
      { token: "function", foreground: "82AAFF" },
    ],
    colors: {
      "editor.background": "#011627",
      "editor.foreground": "#D6DEEB",
      "editorLineNumber.foreground": "#4B6479",
      "editorLineNumber.activeForeground": "#C5D8EE",
      "editorCursor.foreground": "#80A4C2",
      "editor.selectionBackground": "#1D3B53",
      "editor.inactiveSelectionBackground": "#1D3B5388",
      "editor.lineHighlightBackground": "#0B2942",
      "editorIndentGuide.background1": "#15324D",
      "editorIndentGuide.activeBackground1": "#2A4A66",
    },
  });
}

export function CodeEditor({ value, language, onChange, onIssuesChange, theme, onThemeChange }: Props) {
  const monacoRef = useRef<typeof Monaco | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);

  const lang = useMemo(() => toMonacoLanguage(language), [language]);
  const monacoTheme = useMemo(() => toMonacoTheme(theme), [theme]);

  return (
    <div className="card-warm overflow-hidden">
      <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: "2px solid var(--card-border)" }}>
        <p className="text-xs font-extrabold uppercase tracking-widest" style={{ color: "var(--text-muted)" }}>
          Code Editor
        </p>
        <div className="flex items-center gap-3">
          <label htmlFor="editor-theme" className="text-[11px] font-bold uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
            Theme
          </label>
          <select
            id="editor-theme"
            value={theme}
            onChange={(e) => onThemeChange(e.target.value as EditorTheme)}
            className="micro-focus rounded-lg border-2 px-2 py-1 text-xs font-bold"
            style={{ borderColor: "var(--card-border)", color: "var(--text)", backgroundColor: "var(--surface-elevated)" }}
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="night-owl">Night Owl</option>
          </select>
          <span className="text-[11px] font-bold" style={{ color: "var(--text-muted)" }}>
            Monaco Editor
          </span>
        </div>
      </div>

      <MonacoEditor
        height="430px"
        language={lang}
        value={value}
        theme={monacoTheme}
        beforeMount={(monaco) => {
          defineNightOwlTheme(monaco as typeof Monaco);
        }}
        options={{
          minimap: { enabled: false },
          fontSize: 14,
          fontFamily: "Consolas, Monaco, monospace",
          lineNumbers: "on",
          suggestOnTriggerCharacters: true,
          quickSuggestions: true,
          wordWrap: "on",
          automaticLayout: true,
          scrollBeyondLastLine: false,
        }}
        onMount={(editor, monaco) => {
          monacoRef.current = monaco;
          editorRef.current = editor;
          defineNightOwlTheme(monaco as typeof Monaco);
        }}
        onValidate={(markers) => {
          const diagnostics: EditorIssue[] = markers
            .filter((m) => m.severity === 8 || m.severity === 4)
            .map((m) => ({ line: m.startLineNumber, message: m.message }));
          onIssuesChange(diagnostics);
        }}
        onChange={(next) => {
          const code = next ?? "";
          onChange(code);

          const monaco = monacoRef.current;
          const editor = editorRef.current;
          if (!monaco || !editor) return;

          const model = editor.getModel();
          if (!model) return;

          const localIssues = heuristicIssues(code, language);
          monaco.editor.setModelMarkers(model, "animamentor-compiler", localIssues.map((it) => ({
            startLineNumber: it.line,
            endLineNumber: it.line,
            startColumn: 1,
            endColumn: 999,
            message: it.message,
            severity: monaco.MarkerSeverity.Error,
          })));

          onIssuesChange(localIssues);
        }}
      />
    </div>
  );
}
