"use client";

interface Props {
  color: "red" | "yellow";
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

const COLOR_STYLES = {
  red: {
    bg: "#FEE2E2",
    text: "#991B1B",
    icon: "#DC2626",
    border: "#FCA5A5",
  },
  yellow: {
    bg: "#FEF9C3",
    text: "#854D0E",
    icon: "#CA8A04",
    border: "#FDE047",
  },
};

export function SuggestionBulb({ color, label, onClick, disabled = false }: Props) {
  const style = COLOR_STYLES[color];

  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className="btn-press flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold border"
      style={{
        backgroundColor: style.bg,
        color: style.text,
        borderColor: style.border,
        opacity: disabled ? 0.6 : 1,
        cursor: disabled ? "not-allowed" : "pointer",
      }}
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={style.icon} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 18h6" />
        <path d="M10 22h4" />
        <path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2V18h6v-1.3c0-.8.3-1.5 1-2A7 7 0 0 0 12 2z" />
      </svg>
      {label}
    </button>
  );
}
