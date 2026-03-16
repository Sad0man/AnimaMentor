export type WriteExpr      = { type: "write_expr";      expr: string };
export type Highlight      = { type: "highlight";       target: string; color?: string };
export type TransformExpr  = { type: "transform_expr";  from: string;   to: string };
export type DrawNumberline = { type: "draw_numberline"; range: [number, number]; mark?: number[] };
export type DrawGraph      = { type: "draw_graph";      fn: string;     domain: [number, number] };
export type DrawGrid       = { type: "draw_grid";       rows: number;   cols: number };
export type FillRegion     = { type: "fill_region";     region: string; color: string };
export type AddTerms       = { type: "add_terms";       add: string;    subtract?: string };
export type DrawArrow      = { type: "draw_arrow";      from: string;   to: string; label?: string };
export type ShowText       = { type: "show_text";       text: string;   position: "top" | "bottom" };
export type Pause          = { type: "pause";           duration: number };
export type Clear          = { type: "clear" };

// Physics step types
export type DrawFBD = {
  type: "draw_fbd";
  body: string;
  forces: { label: string; direction: string; magnitude?: string; color?: string }[];
};
export type DrawCircuit = {
  type: "draw_circuit";
  components: { kind: string; label?: string; value?: string }[];
  layout: "series" | "parallel" | "mixed";
  annotations?: string[];
};
export type DrawDiagram = {
  type: "draw_diagram";
  elements: {
    kind: "line" | "arrow" | "arc" | "circle" | "rect" | "label";
    coordinates?: number[];
    color?: string;
    label?: string;
    // Tolerate alternate label schema sometimes produced by the model
    text?: string;
    x?: number;
    y?: number;
    r?: number;
  }[];
  width?: number;
  height?: number;
};
export type DrawWave = {
  type: "draw_wave";
  waveType: "transverse" | "longitudinal";
  amplitude: number;
  wavelength: number;
  labels?: string[];
};

// Algo step types
export type ShowArray = {
  type: "show_array";
  values: (string | number)[];
  highlights?: { index: number; color?: string }[];
  caption?: string;
};
export type ShowTree = {
  type: "show_tree";
  nodes: { id: string; label: string; children?: string[] }[];
  highlights?: string[];
};
export type ShowGraphDS = {
  type: "show_graph_ds";
  nodes: { id: string; label: string; x: number; y: number }[];
  edges: { from: string; to: string; label?: string; directed?: boolean }[];
  highlights?: string[];
};
export type ShowStackQueue = {
  type: "show_stack_queue";
  kind: "stack" | "queue";
  values: (string | number)[];
  operation?: string;
};
export type ShowTable = {
  type: "show_table";
  rows: (string | number)[][];
  highlights?: { row: number; col: number; color?: string }[];
  rowLabels?: string[];
  colLabels?: string[];
};
export type ShowPointer = {
  type: "show_pointer";
  label: string;
  index: number;
  color?: string;
};

// Coding step types
export type ShowCode = {
  type: "show_code";
  code: string;
  language?: string;
  highlightLines?: number[];
};
export type ShowApproach = {
  type: "show_approach";
  title: string;
  bullets: string[];
  style?: "observation" | "approach" | "insight" | "warning";
};
export type ShowComplexity = {
  type: "show_complexity";
  time: string;
  space: string;
  note?: string;
};

export type AnimationStep =
  | WriteExpr | Highlight | TransformExpr | DrawNumberline | DrawGraph
  | DrawGrid  | FillRegion | AddTerms | DrawArrow | ShowText | Pause | Clear
  | DrawFBD | DrawCircuit | DrawDiagram | DrawWave
  | ShowArray | ShowTree | ShowGraphDS | ShowStackQueue | ShowTable | ShowPointer
  | ShowCode | ShowApproach | ShowComplexity;

export type Step = {
  narration: string;
  animation: AnimationStep;
};

export type AnimationScript = {
  explanation: string;
  steps: Step[];
};

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type ChatbotMessage = {
  role: "user" | "assistant";
  content: string;
  imageDataUrl?: string;
  attachmentName?: string;
  attachmentMime?: string;
  attachmentDataUrl?: string;
  attachments?: ChatbotAttachment[];
};

export type ChatbotAttachment = {
  name: string;
  mime: string;
  dataUrl?: string;
};


// ─── Quiz types ─────────────────────────────────────────────────────────────

export type QuizOption = {
  id: string;          // "A" | "B" | "C" | "D"
  text?: string | null;
  visual?: AnimationScript | null;
};

export type QuizQuestion = {
  id: string; // "q1"...
  prompt: string;
  visual: AnimationScript;
  options: QuizOption[];
  correct_option_id: string;
  difficulty: "easy" | "medium" | "hard" | string;
  time_limit_sec: number;
  solution?: AnimationScript | null;
};

export type Quiz = {
  quiz_id: string;
  title: string;
  questions: QuizQuestion[];
};
