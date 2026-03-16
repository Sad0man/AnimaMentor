"use client";

import { useEffect, useMemo, useState } from "react";
import {
  CompilerLanguage,
  fixCompilerCode,
  optimizeCompilerCode,
  runCompilerCode,
  askQuestionStream,
  visualizeCompilerCode,
} from "@/lib/api";
import { AnimationScript, Step } from "@/lib/types";
import { LanguageSelector } from "@/components/compiler/LanguageSelector";
import { CodeEditor, EditorIssue, EditorTheme } from "@/components/compiler/CodeEditor";
import { InputTerminal } from "@/components/compiler/InputTerminal";
import { OutputConsole } from "@/components/compiler/OutputConsole";
import { AIMentorPanel } from "@/components/compiler/AIMentorPanel";
import { SuggestionBulb } from "@/components/compiler/SuggestionBulb";
import { ExecutionVisualizer } from "@/components/compiler/ExecutionVisualizer";

const STARTER_CODE: Record<CompilerLanguage, string> = {
  python: "def solve():\n    a = int(input())\n    b = int(input())\n    print(a + b)\n\nsolve()\n",
  c: "#include <stdio.h>\n\nint main() {\n    int a, b;\n    scanf(\"%d %d\", &a, &b);\n    printf(\"%d\\n\", a + b);\n    return 0;\n}\n",
  cpp: "#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    int a, b;\n    cin >> a >> b;\n    cout << a + b << \"\\n\";\n    return 0;\n}\n",
  java: "import java.util.*;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        int a = sc.nextInt();\n        int b = sc.nextInt();\n        System.out.println(a + b);\n    }\n}\n",
  javascript: "const fs = require('fs');\nconst input = fs.readFileSync(0, 'utf8').trim().split(/\\s+/).map(Number);\nconst a = input[0] ?? 0;\nconst b = input[1] ?? 0;\nconsole.log(a + b);\n",
};

const COMPILER_STORAGE_KEY = "animamentor.compiler.session";

type StoredCompilerSession = {
  language: CompilerLanguage;
  code: string;
  input: string;
  editorTheme: EditorTheme;
};

function loadStoredCompilerSession(): StoredCompilerSession | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(COMPILER_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<StoredCompilerSession>;
    const language = parsed.language && parsed.language in STARTER_CODE ? parsed.language : "python";
    return {
      language,
      code: typeof parsed.code === "string" ? parsed.code : STARTER_CODE[language],
      input: typeof parsed.input === "string" ? parsed.input : "",
      editorTheme:
        parsed.editorTheme === "dark" || parsed.editorTheme === "night-owl" ? parsed.editorTheme : "light",
    };
  } catch {
    return null;
  }
}

function storeCompilerSession(session: StoredCompilerSession): void {
  if (typeof window === "undefined") return;

  window.localStorage.setItem(COMPILER_STORAGE_KEY, JSON.stringify(session));
}

function clearStoredCompilerSession(): void {
  if (typeof window === "undefined") return;

  window.localStorage.removeItem(COMPILER_STORAGE_KEY);
}

export default function CompilerView() {
  const [language, setLanguage] = useState<CompilerLanguage>("python");
  const [editorTheme, setEditorTheme] = useState<EditorTheme>("light");
  const [code, setCode] = useState(STARTER_CODE.python);
  const [input, setInput] = useState("5\n10");
  const [stdout, setStdout] = useState("");
  const [stderr, setStderr] = useState("");
  const [compileOutput, setCompileOutput] = useState("");
  const [runtime, setRuntime] = useState("-");
  const [memory, setMemory] = useState("-");
  const [busy, setBusy] = useState(false);

  const [issues, setIssues] = useState<EditorIssue[]>([]);
  const [script, setScript] = useState<AnimationScript | null>(null);
  const [scriptKey, setScriptKey] = useState(0);

  const [mentorSummary, setMentorSummary] = useState(
    "Write code, run it, and let AnimaMentor help with debugging and optimization."
  );
  const [mentorBullets, setMentorBullets] = useState<string[]>([]);
  const [mentorCodePreview, setMentorCodePreview] = useState<string>("");

  const hasErrors = useMemo(() => issues.length > 0 || Boolean(stderr), [issues.length, stderr]);
  const canOptimize = useMemo(() => !stderr && !!stdout, [stderr, stdout]);

  useEffect(() => {
    const saved = loadStoredCompilerSession();
    if (!saved) return;

    setLanguage(saved.language);
    setCode(saved.code || STARTER_CODE[saved.language]);
    setInput(saved.input || "");
    setEditorTheme(saved.editorTheme ?? "light");
  }, []);

  const streamAlgoScript = async (question: string) => {
    await new Promise<void>((resolve, reject) => {
      let liveExplanation = "";
      const liveSteps: Step[] = [];

      setScript({ explanation: "", steps: [] });
      setScriptKey((k) => k + 1);

      askQuestionStream(
        {
          frameB64: null,
          photoB64: null,
          history: [],
          question,
          subject: "Algo",
          code: `Language: ${language}\n\n${code}`,
        },
        {
          onExplanation: (text) => {
            liveExplanation = text;
            setScript({ explanation: text, steps: liveSteps });
          },
          onStep: (step) => {
            liveSteps.push(step);
            setScript({ explanation: liveExplanation, steps: [...liveSteps] });
          },
          onDone: () => resolve(),
          onError: (msg) => reject(new Error(msg)),
        }
      );
    });
  };

  const hasRenderableVisualStep = (nextScript: AnimationScript | null): boolean => {
    if (!nextScript || !Array.isArray(nextScript.steps)) return false;
    return nextScript.steps.some((s) => s?.animation?.type && s.animation.type !== "show_text");
  };

  const switchLanguage = (next: CompilerLanguage) => {
    setLanguage(next);
    setCode(STARTER_CODE[next]);
    setStdout("");
    setStderr("");
    setCompileOutput("");
    setIssues([]);
    setScript(null);
    setScriptKey((k) => k + 1);
  };

  const handleRun = async () => {
    setBusy(true);
    setMentorCodePreview("");
    try {
      storeCompilerSession({ language, code, input, editorTheme });

      const res = await runCompilerCode({ language, code, input });
      setStdout(res.stdout || "");
      setStderr(res.stderr || "");
      setCompileOutput(res.compile_output || "");
      setRuntime(res.runtime);
      setMemory(res.memory);
      if (res.compile_output || res.stderr) {
        setMentorSummary("Execution failed. Use debug tools to inspect failure timeline or auto-fix syntax issues.");
        setMentorBullets(["Use Correct with AnimaMentor to auto-fix", "Use Show Debug Trace to generate DSL timeline"]);
      } else {
        setMentorSummary("Execution completed. You can now optimize your code or visualize algorithm steps.");
        setMentorBullets(["Use Make Efficient with AnimaMentor", "Use Visualize to animate the execution"]);
      }
    } catch (e) {
      const err = String(e);
      setStderr(err);
      setCompileOutput("");
      setMentorSummary("Compiler service failed to execute this request.");
      if (/rate-limited|busy|Judge0/i.test(err)) {
        setMentorBullets([
          "Judge0 public API is currently rate-limited or busy",
          "Wait a few seconds and retry",
        ]);
      } else if (/Could not reach Judge0|internet/i.test(err)) {
        setMentorBullets([
          "Judge0 API is unreachable from backend",
          "Check network/proxy settings and retry",
        ]);
      } else if (/No C compiler found|No C\+\+ compiler found|JDK \(javac\/java\) is not installed/i.test(err)) {
        setMentorBullets([
          "Install required local toolchain (GCC/Clang for C/C++, JDK for Java)",
          "Or install Docker Desktop to run in isolated containers",
        ]);
      } else if (/Docker executable not found|docker daemon/i.test(err)) {
        setMentorBullets([
          "Install/start Docker Desktop for secure sandbox execution",
          "Or use Python/JavaScript with local fallback execution",
        ]);
      } else {
        setMentorBullets(["Check backend API logs", "Retry after restarting backend service"]);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleClear = () => {
    setCode(STARTER_CODE[language]);
    setInput("");
    setStdout("");
    setStderr("");
    setCompileOutput("");
    setRuntime("-");
    setMemory("-");
    setMentorSummary("Editor and console cleared.");
    setMentorBullets([]);
    setMentorCodePreview("");
    setScript(null);
    setScriptKey((k) => k + 1);
    clearStoredCompilerSession();
  };

  const handleVisualize = async () => {
    setBusy(true);
    try {
      const res = await visualizeCompilerCode({ language, code });
      const nextScript = res?.script ?? null;

      if (!hasRenderableVisualStep(nextScript)) {
        throw new Error("The AI response did not include visual steps. Please try again.");
      }

      setScript(nextScript);
      setScriptKey((k) => k + 1);
      setMentorSummary(res.explanation || "Generated algorithm visualization for the canvas.");
      setMentorBullets([
        "Playback is shown in Execution Visualizer",
        "Use Run first if you want visuals tied to your latest output",
      ]);
    } catch (e) {
      setMentorSummary("Failed to generate visualization.");
      setMentorBullets([String(e)]);
    } finally {
      setBusy(false);
    }
  };

  const handleFix = async () => {
    setBusy(true);
    try {
      const res = await fixCompilerCode({ language, code, error: issues[0]?.message || stderr || undefined });
      setCode(res.corrected_code);
      setMentorSummary(res.explanation || "Applied syntax and structural fixes.");
      setMentorBullets(res.line_reasoning || []);
      setMentorCodePreview(res.corrected_code);
      setStderr("");
    } catch (e) {
      setMentorSummary("Auto-fix failed.");
      setMentorBullets([String(e)]);
    } finally {
      setBusy(false);
    }
  };

  const handleExplainError = () => {
    if (issues.length === 0) return;
    const first = issues[0];
    setMentorSummary(`Likely syntax issue around line ${first.line}: ${first.message}`);
    setMentorBullets([
      "Review the highlighted line in Monaco",
      "Use Correct with AnimaMentor for an automatic patch",
    ]);
  };

  const handleDebugTrace = async () => {
    setBusy(true);
    try {
      const debugPrompt =
        "Simulate execution and explain each step with variable states. " +
        `Program input: ${input || "(none)"}. ` +
        `Observed stdout: ${stdout || "(none)"}. ` +
        `Observed stderr: ${stderr || "(none)"}.`;
      await streamAlgoScript(debugPrompt);
      setMentorSummary("Generated AI debug timeline with variable state transitions.");
      setMentorBullets(["Inspect highlighted lines and state transitions", "Replay the timeline in the visualizer"]);
    } catch (e) {
      setMentorSummary("Failed to build debug timeline.");
      setMentorBullets([String(e)]);
    } finally {
      setBusy(false);
    }
  };

  const handleOptimize = async () => {
    setBusy(true);
    try {
      const res = await optimizeCompilerCode({ language, code });
      setMentorSummary(res.explanation || "Generated an efficiency-focused version.");
      setMentorBullets([
        `Time complexity: ${res.time_complexity}`,
        `Space complexity: ${res.space_complexity}`,
      ]);
      setMentorCodePreview(res.optimized_code);
      setCode(res.optimized_code);
    } catch (e) {
      setMentorSummary("Optimization failed.");
      setMentorBullets([String(e)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="card-warm p-4">
        <div className="flex flex-wrap items-center gap-3">
          <LanguageSelector value={language} onChange={switchLanguage} />
          <button onClick={handleRun} disabled={busy} className="btn-press text-xs font-bold px-4 py-2 rounded-xl" style={{ backgroundColor: "var(--accent)", color: "#fff", opacity: busy ? 0.7 : 1 }}>
            Run
          </button>
          <button onClick={handleClear} disabled={busy} className="btn-press text-xs font-bold px-4 py-2 rounded-xl" style={{ backgroundColor: "var(--brown-light)", color: "var(--brown)", opacity: busy ? 0.7 : 1 }}>
            Clear
          </button>
          <button onClick={handleVisualize} disabled={busy} className="btn-press text-xs font-bold px-4 py-2 rounded-xl" style={{ backgroundColor: "var(--gold)", color: "var(--gold-dark)", opacity: busy ? 0.7 : 1 }}>
            Visualize
          </button>
        </div>
      </div>

      <CodeEditor
        value={code}
        language={language}
        onChange={setCode}
        onIssuesChange={setIssues}
        theme={editorTheme}
        onThemeChange={setEditorTheme}
      />

      <div className="flex flex-wrap items-center gap-2">
        {hasErrors && (
          <>
            <SuggestionBulb color="red" label="Correct with AnimaMentor" onClick={handleFix} disabled={busy} />
            <SuggestionBulb color="red" label="Explain Error" onClick={handleExplainError} disabled={busy || issues.length === 0} />
            <SuggestionBulb color="red" label="Show Debug Trace" onClick={handleDebugTrace} disabled={busy} />
          </>
        )}
        {canOptimize && (
          <SuggestionBulb color="yellow" label="Make Efficient with AnimaMentor" onClick={handleOptimize} disabled={busy} />
        )}
      </div>

      <InputTerminal value={input} onChange={setInput} />
      <OutputConsole stdout={stdout} stderr={stderr} compileOutput={compileOutput} runtime={runtime} memory={memory} />
      <AIMentorPanel summary={mentorSummary} bullets={mentorBullets} codePreview={mentorCodePreview} />
      <ExecutionVisualizer script={script} scriptKey={scriptKey} />
    </div>
  );
}
