"use client";

import { CompilerLanguage } from "@/lib/api";

interface Props {
  value: CompilerLanguage;
  onChange: (next: CompilerLanguage) => void;
}

const OPTIONS: Array<{ value: CompilerLanguage; label: string }> = [
  { value: "python", label: "Python" },
  { value: "c", label: "C" },
  { value: "cpp", label: "C++" },
  { value: "java", label: "Java" },
  { value: "javascript", label: "JavaScript" },
];

export function LanguageSelector({ value, onChange }: Props) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as CompilerLanguage)}
      className="micro-focus rounded-xl px-3 py-2 text-sm font-bold border-2"
      style={{
        borderColor: "var(--card-border)",
        backgroundColor: "var(--surface-elevated)",
        color: "var(--text)",
      }}
    >
      {OPTIONS.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}
