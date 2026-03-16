"use client";

import katex from "katex";

type Segment =
  | { type: "text";    content: string }
  | { type: "inline";  content: string }
  | { type: "display"; content: string };

/**
 * Parses a string containing any of these LaTeX delimiters:
 *   $$...$$       display
 *   $...$         inline
 *   \[...\]       display
 *   \(...\)       inline
 */
function parseSegments(text: string): Segment[] {
  const segments: Segment[] = [];

  // Order matters: $$ before $, \[...\] before \(...\)
  const regex =
    /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)/g;

  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) {
      segments.push({ type: "text", content: text.slice(last, m.index) });
    }

    if      (m[1] !== undefined) segments.push({ type: "display", content: m[1].trim() });
    else if (m[2] !== undefined) segments.push({ type: "inline",  content: m[2].trim() });
    else if (m[3] !== undefined) segments.push({ type: "display", content: m[3].trim() });
    else if (m[4] !== undefined) segments.push({ type: "inline",  content: m[4].trim() });

    last = m.index + m[0].length;
  }

  if (last < text.length) {
    segments.push({ type: "text", content: text.slice(last) });
  }

  return segments;
}

function renderKatex(latex: string, display: boolean): string {
  try {
    return katex.renderToString(latex, { throwOnError: false, displayMode: display });
  } catch {
    return latex;
  }
}

interface Props {
  text: string;
  className?: string;
}

/**
 * If text contains LaTeX commands (backslash sequences) but no math
 * delimiters ($, \(, \[), wrap the whole thing in $...$ so KaTeX
 * renders the entire expression correctly.
 *
 * Handles cases like:
 *   "(h - 1) \times m \le d"  → "$( h - 1) \times m \le d$"
 *   "We know that \frac{a}{b} = c" → "We know that $\frac{a}{b} = c$"
 *   "\sqrt{2} is irrational"  → "$\sqrt{2}$ is irrational"
 */
function autoWrapLatex(text: string): string {
  const hasDelimiters = /\$|\\\(|\\\[/.test(text);
  if (hasDelimiters) return text;
  const hasCommands = /\\[a-zA-Z]{2,}/.test(text);
  if (!hasCommands) return text;

  // If the string looks like a pure math expression (no long English words
  // outside of LaTeX commands), wrap the entire thing as inline math.
  // Strip LaTeX commands+args, then check what remains.
  const withoutLatex = text
    .replace(/\\[a-zA-Z]+(\{[^}]*\})*/g, "")  // remove \cmd{...}
    .replace(/[0-9^_{}()\[\]+\-*/=<>.,;:|!≤≥±·\s]/g, ""); // remove math symbols & whitespace

  // If what remains is short (just variable names like "x", "m", "d", "h"),
  // the whole string is math — wrap it entirely.
  const remainingWords = withoutLatex.split(/\s+/).filter(w => w.length > 3);
  if (remainingWords.length === 0) {
    return `$${text}$`;
  }

  // Mixed prose + math: find each contiguous math region containing \commands
  // and wrap it with $...$. A region is: optional math tokens, then a \command,
  // then optional math tokens — repeating.
  const result = text.replace(
    /(?:[\w^_{}()\[\]+\-*/=<>≤≥±·.,:\s]*\\[a-zA-Z]+(?:\{[^}]*\})*[\w^_{}()\[\]+\-*/=<>≤≥±·.,:\s]*)+/g,
    (match) => {
      const trimmed = match.trim();
      if (!trimmed) return match;
      // Preserve leading/trailing whitespace
      const leading = match.match(/^\s*/)?.[0] ?? "";
      const trailing = match.match(/\s*$/)?.[0] ?? "";
      return `${leading}$${trimmed}$${trailing}`;
    }
  );

  // Safety net: if regex didn't wrap anything (no $ added), wrap the whole thing
  if (!result.includes("$") && hasCommands) {
    return `$${text}$`;
  }

  return result;
}

/**
 * Convert common plaintext math notation to proper display:
 * - ^2, ^3 etc. → superscripts (Unicode or wrapped in $...$)
 * - _0, _1 etc. → subscripts
 * - * → · (multiplication dot)
 * - Patterns like "v^2" → "$v^2$"
 */
function convertPlainMath(text: string): string {
  let s = text;
  
  // Convert remaining ^n patterns to Unicode superscripts for simple cases
  const superscripts: Record<string, string> = {
    '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
    '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
    '+': '⁺', '-': '⁻', 'n': 'ⁿ'
  };
  const subscripts: Record<string, string> = {
    '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄',
    '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
    'i': 'ᵢ', 'f': 'f', // subscript f doesn't exist in Unicode, keep as-is
  };
  
  // Apply ^n, _n, and * replacements ONLY outside $...$ and $$...$$ delimiters
  const mathPattern = /(\$\$[\s\S]*?\$\$|\$[^$]*?\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\))/g;
  s = s.replace(mathPattern, (m) => `\0MATH${m}\0`);
  s = s.replace(/\^(\d)/g, (_, d) => superscripts[d] ?? `^${d}`);
  s = s.replace(/_(\d)/g, (_, d) => subscripts[d] ?? `_${d}`);
  s = s.replace(/\*/g, '·');
  s = s.replace(/\0MATH([\s\S]*?)\0/g, (_, m) => m);
  
  return s;
}

export function MathText({ text, className }: Props) {
  const processed = convertPlainMath(autoWrapLatex(text));
  const segments = parseSegments(processed);

  return (
    <span className={className}>
      {segments.map((seg, i) => {
        if (seg.type === "text") {
          return <span key={i}>{seg.content}</span>;
        }
        if (seg.type === "inline") {
          return (
            <span
              key={i}
              dangerouslySetInnerHTML={{ __html: renderKatex(seg.content, false) }}
            />
          );
        }
        return (
          <span
            key={i}
            className="block my-2 text-center"
            dangerouslySetInnerHTML={{ __html: renderKatex(seg.content, true) }}
          />
        );
      })}
    </span>
  );
}
