import json
import re
from typing import Any

from google.genai import types

from gemini import _call_with_fallback, generate_animation_script
from models import AnimationScript, AskRequest


def _extract_first_json(text: str) -> dict[str, Any]:
    match = re.search(r"\{[\s\S]*\}", text)
    if not match:
        raise ValueError("Model did not return JSON output")
    return json.loads(match.group(0))


def _lang_label(language: str) -> str:
    mapping = {
        "python": "Python",
        "c": "C",
        "cpp": "C++",
        "java": "Java",
        "javascript": "JavaScript",
    }
    return mapping.get(language, language)


def fix_code_with_gemini(language: str, code: str, error: str | None = None) -> dict[str, Any]:
    prompt = f"""
Fix syntax errors without changing program logic.
Language: {_lang_label(language)}

Current code:
```{language}
{code}
```

Compiler/editor error context:
{error or "(no explicit error provided)"}

Return strict JSON:
{{
  "corrected_code": "...",
  "explanation": "...",
  "line_reasoning": ["..."]
}}
"""

    res = _call_with_fallback(
        contents=[types.Part.from_text(text=prompt)],
        config=types.GenerateContentConfig(temperature=0.2),
    )
    data = _extract_first_json(res.text or "")
    return {
        "corrected_code": data.get("corrected_code", code),
        "explanation": data.get("explanation", "Applied syntax corrections."),
        "line_reasoning": data.get("line_reasoning", []),
    }


def optimize_code_with_gemini(language: str, code: str) -> dict[str, Any]:
    prompt = f"""
Improve efficiency and code readability.
Language: {_lang_label(language)}

Code:
```{language}
{code}
```

Return strict JSON:
{{
  "optimized_code": "...",
  "explanation": "...",
  "time_complexity": "...",
  "space_complexity": "..."
}}
"""

    res = _call_with_fallback(
        contents=[types.Part.from_text(text=prompt)],
        config=types.GenerateContentConfig(temperature=0.2),
    )
    data = _extract_first_json(res.text or "")
    return {
        "optimized_code": data.get("optimized_code", code),
        "explanation": data.get("explanation", "Optimized for readability and efficiency."),
        "time_complexity": data.get("time_complexity", "Unknown"),
        "space_complexity": data.get("space_complexity", "Unknown"),
    }


def visualize_code_with_gemini(language: str, code: str) -> tuple[AnimationScript, str]:
    prompt = (
        "Convert this algorithm into step-by-step animation instructions using the AnimaMentor DSL. "
        "Focus on data structure state transitions and key variable updates."
    )
    request = AskRequest(
        question=prompt,
        subject="Algo",
        code=f"Language: {_lang_label(language)}\n\n{code}",
        level="High School",
    )
    script = generate_animation_script(request)
    return script, "Generated visualization script from your code."


def debug_timeline_with_gemini(
    language: str,
    code: str,
    user_input: str | None,
    stderr: str | None,
    stdout: str | None,
) -> tuple[AnimationScript, str]:
    prompt = (
        "Simulate execution and explain each step with variable states. "
        "Highlight failure points or incorrect state transitions. "
        f"Observed stdout: {stdout or '(none)'}\n"
        f"Observed stderr: {stderr or '(none)'}\n"
        f"Program input: {user_input or '(none)'}"
    )
    request = AskRequest(
        question=prompt,
        subject="Algo",
        code=f"Language: {_lang_label(language)}\n\n{code}",
        level="High School",
    )
    script = generate_animation_script(request)
    return script, "Generated debug timeline with variable-state visualization."
