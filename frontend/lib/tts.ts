// ─── LaTeX → spoken English ───────────────────────────────────────────────────

function latexToSpeech(latex: string): string {
  return latex
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "$1 over $2")
    .replace(/\\sqrt\{([^{}]+)\}/g, "square root of $1")
    .replace(/\^\{([^{}]+)\}/g, " to the power of $1")
    .replace(/\^2/g, " squared")
    .replace(/\^3/g, " cubed")
    .replace(/\^([0-9])/g, " to the $1")
    .replace(/\\pi/g, "pi")
    .replace(/\\theta/g, "theta")
    .replace(/\\alpha/g, "alpha")
    .replace(/\\beta/g, "beta")
    .replace(/\\gamma/g, "gamma")
    .replace(/\\Delta/g, "delta")
    .replace(/\\int/g, "integral")
    .replace(/\\sum/g, "sum")
    .replace(/\\lim/g, "limit")
    .replace(/\\sin/g, "sine")
    .replace(/\\cos/g, "cosine")
    .replace(/\\tan/g, "tangent")
    .replace(/\\log/g, "log")
    .replace(/\\ln/g, "natural log")
    .replace(/\\times/g, "times")
    .replace(/\\cdot/g, "times")
    .replace(/\\div/g, "divided by")
    .replace(/\\pm/g, "plus or minus")
    .replace(/\\leq/g, "less than or equal to")
    .replace(/\\geq/g, "greater than or equal to")
    .replace(/\\neq/g, "not equal to")
    .replace(/\\infty/g, "infinity")
    .replace(/\\leftarrow/g, "from")
    .replace(/\\rightarrow/g, "to")
    .replace(/\\gets/g, "gets")
    .replace(/\\mapsto/g, "maps to")
    .replace(/\\to(?![a-zA-Z])/g, "to")
    .replace(/\\Leftarrow/g, "implied by")
    .replace(/\\Rightarrow/g, "implies")
    .replace(/\\Leftrightarrow/g, "if and only if")
    .replace(/\u2192/g, " to ")
    .replace(/\u2190/g, " from ")
    .replace(/\u21D2/g, " implies ")
    .replace(/\u21D0/g, " implied by ")
    .replace(/\u21D4/g, " if and only if ")
    .replace(/\\left|\\right/g, "")
    .replace(/[_{}\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripLatexForSpeech(text: string): string {
  return text
    .replace(/\$\$([\s\S]+?)\$\$/g,   (_, m) => latexToSpeech(m))
    .replace(/\$([^$\n]+?)\$/g,        (_, m) => latexToSpeech(m))
    .replace(/\\\[([\s\S]+?)\\\]/g,    (_, m) => latexToSpeech(m))
    .replace(/\\\((.+?)\\\)/g,         (_, m) => latexToSpeech(m))
    // Bare unicode arrows outside LaTeX delimiters (e.g. "A→B")
    .replace(/\u2192/g, " to ")
    .replace(/\u2190/g, " from ")
    .replace(/\u21D2/g, " implies ")
    .replace(/\u21D0/g, " implied by ")
    .replace(/\u21D4/g, " if and only if ");
}

// ─── Speech synthesis ─────────────────────────────────────────────────────────

/**
 * Speaks `text` (with LaTeX stripped).
 * Calls `onEnd` when the utterance finishes naturally.
 * Does NOT call `onEnd` if cancelled via stopSpeaking().
 */
let _speechRate = 1.0;
export function setSpeechRate(r: number): void { _speechRate = r; }

export function speak(text: string, onEnd?: () => void): void {
  if (typeof window === "undefined" || !window.speechSynthesis) {
    onEnd?.();
    return;
  }

  window.speechSynthesis.cancel();

  const clean = stripLatexForSpeech(text);
  const utt = new SpeechSynthesisUtterance(clean);
  utt.rate   = _speechRate;
  utt.pitch  = 1.05;
  utt.volume = 1;

  let ended = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    clearTimeout(fallbackTimer);
    onEnd?.();
  };

  utt.onend = finish;
  // Fallback: if onend never fires (common Web Speech API bug on Windows),
  // estimate duration and auto-advance. ~150ms per char at rate 1.
  const estimatedMs = Math.max(2000, (clean.length / _speechRate) * 150 + 500);
  const fallbackTimer = setTimeout(() => {
    console.warn("[tts] onend never fired — fallback advance after", estimatedMs, "ms");
    finish();
  }, estimatedMs);

  const trySpeak = () => {
    const voices = window.speechSynthesis.getVoices();
    const preferred =
      voices.find(
        (v) =>
          v.lang.startsWith("en") &&
          (v.name.includes("Samantha") ||
            v.name.includes("Karen") ||
            v.name.includes("Google UK English Female") ||
            v.name.includes("Google US English"))
      ) ||
      voices.find((v) => v.lang === "en-US") ||
      voices[0];

    if (preferred) utt.voice = preferred;
    window.speechSynthesis.speak(utt);
  };

  if (window.speechSynthesis.getVoices().length === 0) {
    window.speechSynthesis.onvoiceschanged = () => trySpeak();
    setTimeout(trySpeak, 300);
  } else {
    trySpeak();
  }
}

export function stopSpeaking(): void {
  if (typeof window === "undefined" || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
}

export function pauseSpeaking(): void {
  if (typeof window === "undefined" || !window.speechSynthesis) return;
  window.speechSynthesis.pause();
}

export function resumeSpeaking(): void {
  if (typeof window === "undefined" || !window.speechSynthesis) return;
  window.speechSynthesis.resume();
}

export function isSpeakingPaused(): boolean {
  if (typeof window === "undefined" || !window.speechSynthesis) return false;
  return window.speechSynthesis.paused;
}
