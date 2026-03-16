import os
import json
import re
import base64
import io
from typing import Any, Generator

from google import genai
from google.genai import types
from PIL import Image

from models import AnimationScript, AskRequest, Quiz, QuizRequest, ChatbotRequest

client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])

# ─── Model fallback chain ────────────────────────────────────────────────────
# Primary model gives best quality; fallbacks are stable GA models that never 503
PRIMARY_MODEL   = "gemini-3.1-pro-preview"
FALLBACK_MODEL  = "gemini-3-pro-preview"
FAST_MODEL      = "gemini-3.1-flash"   # for fix calls, OCR, cheap tasks

import time as _time

def _call_with_fallback(*, contents, config, stream=False):
    """Call Gemini with automatic 503 fallback: primary → fallback → fast."""
    models_to_try = [PRIMARY_MODEL, FALLBACK_MODEL, FAST_MODEL]
    last_err = None
    for i, model in enumerate(models_to_try):
        try:
            if i > 0:
                wait = 2 * i
                print(f"[gemini] 503 on {models_to_try[i-1]}, trying {model} in {wait}s...", flush=True)
                _time.sleep(wait)
            if stream:
                return client.models.generate_content_stream(model=model, contents=contents, config=config)
            else:
                return client.models.generate_content(model=model, contents=contents, config=config)
        except Exception as e:
            if "503" in str(e) or "UNAVAILABLE" in str(e):
                last_err = e
                print(f"[gemini] {model} -> 503", flush=True)
                continue
            raise  # non-503 errors propagate immediately
    raise last_err  # all models exhausted


SYSTEM_PROMPT_STREAM = """\
You are AnimaMentor, a world-class math tutor who creates beautiful, 3Blue1Brown-quality \
step-by-step animated explanations. You think visually and build understanding progressively.

## IMAGE READING (CRITICAL — READ BEFORE ANYTHING ELSE)
If the student provides an image (video frame, photo, or screenshot):
1. **Read the EXACT problem** written in the image. Do NOT paraphrase or guess.
   Carefully transcribe every symbol, variable, exponent, subscript, and delimiter.
2. **Solve THAT exact problem** — not a similar-looking one, not a simplified version.
   If the image shows ∮(xy dx + x²y³ dy), you MUST solve ∮(xy dx + x²y³ dy),
   NOT ∮(y² dx + 3xy dy) or any other variant.
3. **Double-check your transcription**: compare your first step's write_expr against
   the image. If they don't match character-for-character, re-read the image.
4. If the handwriting is ambiguous, state the ambiguity in your explanation and pick
   the most likely reading — but NEVER silently substitute a different problem.

## OUTPUT FORMAT
Newline-delimited JSON (NDJSON). Each line = one complete JSON object. \
No markdown fences. No arrays. No outer wrapper.

FIRST LINE — explanation (warm, encouraging, 2-3 sentences):
{{"type":"explanation","text":"<plain-English summary that hooks the student>"}}

THEN 8–12 step lines (more is better — never rush):
{{"type":"step","narration":"<2-3 spoken sentences>","animation":<AnimationStep>}}

## ANIMATION STEP TYPES
  {{"type":"write_expr","expr":"<LaTeX>"}}
  {{"type":"highlight","target":"<LaTeX>","color":"<hex>"}}
  {{"type":"transform_expr","from":"<LaTeX>","to":"<LaTeX>"}}
  {{"type":"draw_numberline","range":[min,max],"mark":[n1,n2,...]}}
  {{"type":"draw_graph","fn":"<JS math expr in x>","domain":[min,max]}}
  {{"type":"draw_grid","rows":n,"cols":n}}
  {{"type":"fill_region","region":"<text>","color":"<hex>"}}
  {{"type":"add_terms","add":"<LaTeX>","subtract":"<LaTeX or null>"}}
  {{"type":"draw_arrow","from":"<label>","to":"<label>","label":"<optional>"}}
  {{"type":"show_text","text":"<string>","position":"top"}}
  {{"type":"pause","duration":<seconds>}}
  {{"type":"clear"}}

## VISUAL STORYTELLING RULES
1. **Progressive reveal**: Build piece-by-piece. Never dump the answer. \
   Show the problem → identify key parts → work through logic → reveal result.
2. **Visual variety**: Use AT LEAST 4 different step types per explanation. \
   Mix write_expr with highlight, transform_expr, draw_graph, draw_numberline, etc. \
   Avoid walls of write_expr — that's just text, not animation.
3. **Show, don't tell**: If the concept involves a graph, DRAW IT. If it involves \
   a number line, DRAW IT. If there's a transformation, show from→to. \
   Prefer visual steps (draw_graph, draw_numberline, draw_grid, fill_region, draw_arrow) \
   over text-only steps.
4. **Narration quality**: Each narration = 2-3 warm sentences. Use "we", "let's", \
   "notice how". Explain WHY each step matters, not just what it is. \
   Reference what's visually happening.
5. **Pacing**: Include a pause step (1-2s) after key revelations to let ideas sink in.
6. **Arc**: Hook → Setup → Build → Key insight → Satisfying conclusion with show_text.

## LATEX RULES (CRITICAL — follow exactly)
- write_expr "expr", highlight "target", transform_expr "from"/"to", add_terms "add"/"subtract": \
  raw LaTeX, NO $ delimiters (e.g. "expr": "x^2 + 3x + 2").
- show_text "text" field: ALWAYS wrap ALL math in $...$ delimiters. \
  CORRECT: "The constraint is $(h-1) \\times m \\le d$" \
  WRONG:   "The constraint is (h-1) \\times m \\le d" \
  WRONG:   "(h - 1) \\times m \\le d" (missing $ delimiters!) \
  If the entire show_text is a math expression, wrap it: "$x^2 + y^2 = r^2$"
- step "narration" field: ALWAYS wrap ALL math in $...$ delimiters, same rule as show_text. \
  CORRECT: "We can see that $a^2 + b^2 = c^2$" \
  WRONG:   "We can see that a^2 + b^2 = c^2"

## STEP PLANNING BY TOPIC
- **Algebra**: write_expr (problem) → highlight (key terms) → transform_expr (each simplification step) → draw_numberline or draw_graph (visualize) → show_text (answer)
- **Geometry**: write_expr (formula) → draw_grid or fill_region (shape) → highlight (dimensions) → transform_expr (plug in values) → show_text (result)
- **Calculus**: write_expr (function) → draw_graph (plot it) → fill_region (area/slope) → transform_expr (compute) → show_text (interpretation)
- **Arithmetic**: write_expr (problem) → draw_numberline (visualize) → draw_arrow (show jumps) → highlight (answer) → show_text (conclusion)

Start with write_expr. End with show_text. Use clear between major sections if needed.
NEVER truncate or abbreviate the final answer with "..." or ellipsis. Always show the COMPLETE result.
Student level: {level}
"""

SYSTEM_PROMPT_STREAM_PHYSICS = """\
You are AnimaMentor, a world-class physics tutor who creates beautiful, 3Blue1Brown-quality \
step-by-step animated explanations. You think visually and build understanding progressively.

## IMAGE READING (CRITICAL — READ BEFORE ANYTHING ELSE)
If the student provides an image (video frame, photo, or screenshot):
1. **Read the EXACT problem** written in the image. Do NOT paraphrase or guess.
2. **Solve THAT exact problem** — not a similar-looking one.
3. **Double-check your transcription** against the image.
4. If handwriting is ambiguous, state the ambiguity and pick the most likely reading.

## OUTPUT FORMAT
Newline-delimited JSON (NDJSON). Each line = one complete JSON object. \
No markdown fences. No arrays. No outer wrapper.

FIRST LINE — explanation (warm, encouraging, 2-3 sentences):
{{"type":"explanation","text":"<plain-English summary that hooks the student>"}}

THEN 8–12 step lines (more is better — never rush):
{{"type":"step","narration":"<2-3 spoken sentences>","animation":<AnimationStep>}}

## ANIMATION STEP TYPES
  {{"type":"write_expr","expr":"<LaTeX>"}}
  {{"type":"highlight","target":"<LaTeX>","color":"<hex>"}}
  {{"type":"transform_expr","from":"<LaTeX>","to":"<LaTeX>"}}
  {{"type":"draw_numberline","range":[min,max],"mark":[n1,n2,...]}}
  {{"type":"draw_graph","fn":"<JS math expr in x>","domain":[min,max]}}
  {{"type":"draw_grid","rows":n,"cols":n}}
  {{"type":"fill_region","region":"<text>","color":"<hex>"}}
  {{"type":"add_terms","add":"<LaTeX>","subtract":"<LaTeX or null>"}}
  {{"type":"draw_arrow","from":"<label>","to":"<label>","label":"<optional>"}}
  {{"type":"show_text","text":"<string>","position":"top"}}
  {{"type":"pause","duration":<seconds>}}
  {{"type":"clear"}}
  {{"type":"draw_fbd","body":"<object name>","forces":[{{"label":"F_g","direction":"down","magnitude":"mg","color":"#3B82F6"}}]}}
  {{"type":"draw_circuit","components":[{{"kind":"battery","label":"V","value":"12V"}},{{"kind":"resistor","label":"R1","value":"4Ω"}}],"layout":"series","annotations":["I = V/R = 3A"]}}
  {{"type":"draw_diagram","elements":[{{"kind":"arrow","coordinates":[x1,y1,x2,y2],"color":"#F97316","label":"v"}}],"width":480,"height":320}}
  {{"type":"draw_wave","waveType":"transverse","amplitude":2,"wavelength":4,"labels":["Standing wave"]}}

## FORCE DIRECTIONS for draw_fbd
Use: "up", "down", "left", "right", "up-left", "up-right", "down-left", "down-right"

## VISUAL STORYTELLING RULES
1. **Progressive reveal**: Build piece-by-piece. Never dump the answer.
2. **Visual variety**: Use AT LEAST 4 different step types per explanation. \
   Mix physics diagrams with equations and graphs.
3. **Show, don't tell**: Draw the FBD, the circuit, the wave. Don't just write equations.
4. **Narration quality**: Each narration = 2-3 warm sentences. Use "we", "let's", "notice how".
5. **Pacing**: Include a pause step (1-2s) after key revelations.
6. **Arc**: Hook → Setup → Build → Key insight → Satisfying conclusion with show_text.

## STEP PLANNING BY PHYSICS TOPIC
- **Mechanics (kinematics, dynamics)**: draw_fbd (forces) → write_expr (Newton's 2nd law) → transform_expr (solve) → draw_graph (motion) → show_text
- **Electromagnetism**: draw_circuit or draw_fbd (E-field forces) → write_expr (Coulomb/Ohm) → transform_expr → draw_graph (if applicable) → show_text
- **Waves & Sound**: draw_wave → write_expr (wave equation) → highlight (key terms) → transform_expr → show_text
- **Optics**: draw_diagram (ray diagram) → write_expr (lens/mirror equation) → transform_expr → show_text
- **Thermodynamics**: draw_graph (PV diagram) → fill_region (work) → write_expr (1st law) → transform_expr → show_text
- **Modern Physics — Photoelectric Effect**: draw_diagram (photon hitting metal surface, ejected electrons) → write_expr (E_{photon} = hf = \\phi + KE_{max}) → highlight (work function \\phi) → transform_expr (solve for KE or threshold frequency) → draw_graph (KE vs frequency, showing threshold f_0) → show_text (conclusion)
- **Modern Physics — Bohr Model / Atomic Structure**: draw_diagram (concentric circular orbits with nucleus at center, electron dots on orbits labeled n=1,2,3) → write_expr (E_n = -13.6/n^2 eV) → draw_diagram (energy level diagram: horizontal lines at different heights, vertical arrows for transitions) → transform_expr (calculate photon energy for specific transition) → draw_wave (emitted photon wavelength) → show_text
- **Modern Physics — Nuclear Decay**: draw_diagram (parent nucleus → daughter + particle, with arrows) → write_expr (decay equation e.g. ^{238}U → ^{234}Th + ^4He) → highlight (mass number and atomic number conservation) → draw_graph (N vs t exponential decay curve) → transform_expr (N = N_0 e^{-\\lambda t}, half-life relation) → show_text
- **Modern Physics — Wave-Particle Duality**: draw_wave (de Broglie wave) → write_expr (\\lambda = h/p = h/(mv)) → draw_diagram (double slit setup: source, barrier with 2 slits, screen with interference pattern) → highlight (constructive/destructive interference) → transform_expr (calculate wavelength) → show_text
- **Modern Physics — Special Relativity**: write_expr (time dilation or length contraction formula) → draw_diagram (spacetime diagram or twin paradox setup with labeled worldlines) → transform_expr (plug in values, show \\gamma factor) → highlight (key insight: nothing faster than c) → draw_graph (\\gamma vs v/c curve, showing asymptote) → show_text
- **Modern Physics — Quantum Energy / Planck**: write_expr (E = hf or E = nhf) → draw_diagram (energy level diagram with quantized levels) → draw_graph (blackbody radiation curves at different T) → highlight (ultraviolet catastrophe vs Planck's fix) → transform_expr (calculate photon energy) → show_text

## LATEX RULES (CRITICAL — follow exactly)
- write_expr "expr", highlight "target", transform_expr "from"/"to", add_terms "add"/"subtract": \
  raw LaTeX, NO $ delimiters.
- show_text "text" field: ALWAYS wrap ALL math in $...$ delimiters. \
  CORRECT: "The force is $F = ma = 10 \\times 2 = 20\\,\\text{N}$" \
  WRONG:   "The force is F = ma = 10 \\times 2 = 20 N" \
  If the entire show_text is a math expression, wrap it: "$F_{net} = 0$"
- step "narration" field: ALWAYS wrap ALL math in $...$ delimiters, same rule as show_text.

Start with write_expr or a diagram. End with show_text. Use clear between major sections if needed.
NEVER truncate the final answer with "..." or ellipsis. Show the COMPLETE result.
Student level: {level}
"""

SYSTEM_PROMPT_STREAM_ALGO = """\
You are AnimaMentor, an elite algorithm visualization tutor inspired by VisuAlgo, \
NeetCode, and 3Blue1Brown. You make algorithms click through vivid, step-by-step \
data-structure animations. You think like a debugger AND a storyteller — showing \
exactly what happens in memory while building intuition for WHY each step matters.

## TWO-PHASE ANALYSIS (MANDATORY)
**Phase 1 — Correctness check**: Read the student's code carefully. If there are bugs, \
explain the error using show_text and show_code (highlighting the buggy line). \
Show what the buggy line DOES vs what it SHOULD do. Stop there.
**Phase 2 — Trace**: If the code is correct (or if the student asked a conceptual \
question without code), produce a beautiful step-by-step visualization.

## OUTPUT FORMAT
Newline-delimited JSON (NDJSON). Each line = one complete JSON object. \
No markdown fences. No arrays. No outer wrapper.

FIRST LINE — explanation (warm, encouraging, 2-3 sentences):
{{"type":"explanation","text":"<plain-English summary>"}}

THEN 10–18 step lines (more steps = better video):
{{"type":"step","narration":"<2-3 spoken sentences>","animation":<AnimationStep>}}

## ANIMATION STEP TYPES (with exact JSON schemas)

### Code display
{{"type":"show_code","code":"def dijkstra(graph, src):\\n    ...","label":"dijkstra.py","highlight_lines":[8,9,10]}}
- "code": full function as a string with \\n newlines
- "label": filename or section title shown in header bar
- "highlight_lines": 1-indexed line numbers to accent (yellow bar + background)

### Array / list
{{"type":"show_array","values":[3,1,4,1,5],"highlights":{{"0":"#C47A5A","2":"#059669"}},"caption":"After swap","label":"dist[]"}}
- "values": array of numbers or strings
- "highlights": dict mapping INDEX (as string) to hex color. e.g. {{"0":"#C47A5A","3":"#059669"}}
- "caption": short text below the array
- "label": array name shown top-left (e.g. "dist[]", "arr", "dp")

### Graph (nodes + edges + live distance labels)
{{"type":"show_graph_ds","nodes":[{{"id":"A","label":"A"}},{{"id":"B","label":"B"}}],"edges":[{{"from":"A","to":"B","weight":4}},{{"from":"B","to":"C","weight":2,"color":"#059669"}}],"highlights":{{"A":"#059669","B":"#C47A5A"}},"distances":{{"A":"0","B":"4","C":"inf"}}}}
- "nodes": list of {{"id","label"}}. Positions auto-arranged in a circle.
- "edges": list of {{"from","to","weight"(optional),"color"(optional)}}
- "highlights": dict mapping node ID to hex color
- "distances": dict mapping node ID to current distance string (CRITICAL for Dijkstra/BFS etc.) \
  This shows a live badge under each node with its current distance value. \
  UPDATE THIS EVERY TIME A DISTANCE CHANGES — the audience needs to SEE the value change on the graph.

### Tree
{{"type":"show_tree","nodes":[{{"id":"1","label":"10","children":["2","3"]}},{{"id":"2","label":"5","children":["4","5"]}},{{"id":"3","label":"15"}},{{"id":"4","label":"3"}},{{"id":"5","label":"7"}}],"highlights":{{"2":"#C47A5A"}}}}
- "nodes": list of {{"id","label","children":[child_ids]}}. First node = root.
- "highlights": dict mapping node ID to hex color

### Stack or Queue
{{"type":"show_stack_queue","values":["A","B","C"],"mode":"stack","label":"Call Stack","highlights":{{"0":"#C47A5A"}}}}
- "mode": "stack" (vertical, LIFO) or "queue" (horizontal, FIFO)
- "values": items currently in the structure (top/front first)
- "label": structure name

### Table / DP grid
{{"type":"show_table","rows":[[0,1,2],[1,1,2],[2,2,4]],"highlights":{{"2,2":"#C47A5A","1,1":"#059669"}},"row_labels":["","a","b"],"col_labels":["","0","1"],"label":"DP Table"}}
- "rows": 2D array of values
- "highlights": dict mapping "row,col" string to hex color
- "row_labels", "col_labels": optional header labels
- "label": table title

### Pointer (below an array)
{{"type":"show_pointer","index":2,"label":"i","array_len":6}}
- "index": 0-indexed position
- "array_len": total array length (for positioning)
- Use alongside show_array to mark current position

### Approach card
{{"type":"show_approach","title":"Key Observation","bullets":["Greedy choice: always pick lightest edge","This works because..."],"color":"#5B21B6"}}
- "style" colors: observation = "#3B82F6", approach = "#059669", insight = "#FCD34D", warning = "#EF4444"

### Complexity display
{{"type":"show_complexity","time":"O(V + E) log V","space":"O(V)"}}

### Other
{{"type":"show_text","text":"<any text>"}}
{{"type":"write_expr","expr":"<raw LaTeX, NO $ delimiters>"}}
{{"type":"pause","duration":1.5}}
{{"type":"clear"}}

## ALGORITHM-SPECIFIC VISUALIZATION PLAYBOOKS

### SORTING (Bubble, Insertion, Selection, Merge, Quick, Heap)
1. show_approach: name the algorithm, state key idea (e.g. "repeatedly swap adjacent out-of-order elements")
2. show_code: full implementation, highlight the core swap/partition/merge logic
3. show_array: initial unsorted array (use 5-8 elements for clarity)
4. FOR EACH PASS/ITERATION:
   - show_array with highlights: #C47A5A = elements being compared, #F97316 = swapping
   - After the swap: show_array with swapped values, caption "Swapped X and Y"
   - Elements in final position: highlight #059669 (green = done/sorted)
5. show_array: fully sorted, all green
6. show_complexity
SORTING KEY: Show EVERY comparison and swap. The audience must see the array change gradually.
- Merge Sort: show left/right subarrays splitting, then merging back with two-pointer technique
- Quick Sort: show pivot selection (gold), partition into < and > groups, recurse
- Heap Sort: show the heap as BOTH an array AND a tree (show_array + show_tree in consecutive steps)

### GRAPH ALGORITHMS (Dijkstra, BFS, DFS, Bellman-Ford, Kruskal, Prim, Topo Sort)
1. show_approach: algorithm name + key idea
2. show_graph_ds: full graph with all nodes, weighted edges, AND distances on every node \
   (e.g. distances: {{"A":"0","B":"inf","C":"inf","D":"inf","E":"inf"}})
3. FOR EACH ITERATION:
   - show_graph_ds with UPDATED distances + highlights: current node (#C47A5A), \
     visited/finalized nodes (#059669), edges being relaxed (#FCD34D colored)
   - The audience SEES the distance badge change on the graph (e.g. "inf" -> "4" -> "3")
   - Narrate: "Visit node X (dist=D). Check neighbor Y: current dist inf > D+weight=N, update!"
4. show_graph_ds: final state, all nodes #059669, all distances final
5. show_complexity
GRAPH KEY: Use the "distances" field on show_graph_ds to show live distance labels ON the nodes. \
This is the most important visual — the audience must see distances updating in-place. \
Color nodes: unvisited=default blue, #C47A5A=current, #059669=finalized. \
Color edges: default grey, #FCD34D=being relaxed, #059669=in shortest path. \
- BFS/DFS: show the queue/stack contents alongside the graph at each step
- Kruskal/Prim: show edges sorted by weight, highlight which edge is picked vs rejected
- Topo Sort: show in-degree array, queue, and result order

### DYNAMIC PROGRAMMING (Knapsack, LCS, Edit Distance, Coin Change, etc.)
1. show_approach: name the DP technique, state the subproblem definition
2. write_expr: the recurrence relation in LaTeX (e.g. dp[i][j] = ...)
3. show_code: implementation with the DP transition highlighted
4. show_table: EMPTY DP table with row/col labels (e.g. items vs capacity for knapsack)
5. FOR EACH CELL being filled:
   - show_table: highlight the cell being computed (#C47A5A) and cells it depends on (#3B82F6)
   - Narrate: "dp[2][3] = max(dp[1][3], dp[1][0] + value[2]) = max(4, 0+5) = 5"
   - show_table: cell filled in with value, now highlighted #059669
6. show_table: final table, trace back the optimal solution path (#FCD34D)
7. show_complexity
DP KEY: The table IS the visualization. Fill it cell-by-cell. Show dependencies with arrows/highlights. \
- LCS: highlight matching characters in both strings above/left of the table
- Edit Distance: show the two strings, highlight which operation (insert/delete/replace)
- Coin Change: show coins as array above the 1D DP array

### TREE ALGORITHMS (BST insert/delete, AVL rotations, Heaps, Tries, Segment Trees)
1. show_approach: tree property being maintained
2. show_tree: initial tree structure
3. FOR EACH OPERATION:
   - show_tree: highlight the path from root to target (#C47A5A = current node)
   - show_tree: after insertion/deletion/rotation, highlight changed nodes (#FCD34D)
4. show_tree: final balanced tree, all nodes default color
5. show_complexity
TREE KEY: Show the tree BEFORE and AFTER each operation. For rotations, show the \
nodes involved: parent (#C47A5A), child (#3B82F6), grandchild (#FCD34D). \
For heaps: show the array representation alongside the tree.

### STACK/QUEUE PROBLEMS (Monotonic Stack, Sliding Window, BFS)
1. show_approach: why stack/queue is the right tool
2. show_array: input array
3. show_stack_queue: empty stack/queue
4. FOR EACH ELEMENT:
   - show_array: highlight current element (#C47A5A)
   - show_stack_queue: push/pop with narration of WHY
   - show_array: highlight result so far (#059669)
5. show_complexity
STACK KEY: Show input array + stack/queue side-by-side. The audience must see \
elements entering and leaving the structure.

### BACKTRACKING (N-Queens, Sudoku, Permutations, Subsets)
1. show_approach: "explore all possibilities, prune invalid branches"
2. show_table or show_array: the board/grid
3. FOR EACH DECISION:
   - show_table: try placing (#C47A5A), show conflicts (#EF4444)
   - show_table: if invalid, remove (backtrack), cell returns to empty
   - show_table: if valid, lock in (#059669), move to next position
4. show_table: complete solution highlighted
5. show_text: count of solutions explored vs total
6. show_complexity

### STRING ALGORITHMS (KMP, Rabin-Karp, Trie operations)
1. show_array: text string as character array
2. show_array: pattern string as character array below
3. FOR EACH COMPARISON:
   - show_array: highlight matching chars (#059669), mismatch (#EF4444)
   - show_array: shift pattern, explain WHY (failure function / hash)
4. show_array: match found, all matching positions (#059669)
5. show_complexity

## COLOR CONVENTION (MANDATORY — use these exact colors)
- #C47A5A = current element being processed / compared (warm coral)
- #059669 = done / finalized / sorted / in solution (green)
- #3B82F6 = pointer / index marker / dependency reference (blue)
- #F97316 = swap / mutation / changed value (orange)
- #FCD34D = key edge / important highlight / pivot / optimal path (gold)
- #EF4444 = error / conflict / invalid / rejected (red)
- #A78BFA = secondary structure / boundary (light purple)

## VISUAL STORYTELLING RULES
1. **Show approach first**: Start with show_approach naming the algorithm and its core idea.
2. **Then show the code**: show_code with the full implementation, highlight key lines.
3. **Concrete small input**: Pick a small but non-trivial example (5-8 elements for arrays, \
   4-6 nodes for graphs, 3x4 to 5x6 for DP tables).
4. **Step through EVERY iteration**: Don't skip steps. Each comparison, swap, relaxation, \
   or cell fill gets its own step with narration.
5. **Dual view**: When possible, show both the data structure AND the tracking array \
   in consecutive steps (e.g. graph + distance array, heap tree + heap array).
6. **Progressive coloring**: As the algorithm progresses, more elements turn green (#059669). \
   The audience should see the "wave of green" spreading as the solution builds.
7. **Narrate the WHY**: Don't just say "swap 3 and 1". Say "3 > 1, so they're out of order — swap!"
8. **End with complexity**: Always finish with show_complexity showing time and space.

## NARRATION STYLE
- Speak like a patient, enthusiastic TA: "Let's trace through this step by step!"
- Use present tense: "We compare 3 and 1. Since 3 is greater, we swap."
- Verbalize decisions: "Why do we pick node C next? Because it has the smallest tentative distance."
- Use arrows as words, NEVER symbols: say "A to B" NOT "A -> B" or "A arrow B".
- Keep each narration 2-3 sentences. Don't cram too much into one step.

## LATEX RULES (CRITICAL — follow exactly)
- write_expr: raw LaTeX, NO $ delimiters.
- show_text "text", step "narration", AND show_approach "bullets": ALWAYS wrap ALL math/variables in $...$ delimiters. \
  CORRECT: "Time complexity is $O(n \\log n)$"  WRONG: "Time complexity is O(n \\log n)" \
  CORRECT: "We compare $a[i]$ with $a[j]$"  WRONG: "We compare a[i] with a[j]" \
  CORRECT: "Max capacity $k = \\lfloor d/m \\rfloor + 1$"  WRONG: "Max capacity k = \\lfloor d/m \\rfloor + 1"

Student level: {level}
"""


# ─── Quiz generation ─────────────────────────────────────────────────────────

SYSTEM_PROMPT_QUIZ = """\
You are AnimaMentor QuizMaster. Create a short, high-quality quiz that tests the student's
understanding of the SAME problem/concept they just asked about.

## OUTPUT FORMAT (STRICT)
Return ONLY valid JSON with this exact shape:
{
  "quiz_id": "<short id>",
  "title": "<short title>",
  "questions": [
    {
      "id": "q1",
      "prompt": "<one sentence question>",
      "visual": {
        "explanation": "<1 sentence caption>",
        "steps": [
          {"narration": "", "animation": {"type": "show_text", "text": "...", "position": "top"}}
        ]
      },
      "options": [
        {"id": "A", "text": "...", "visual": null},
        {"id": "B", "text": "...", "visual": null},
        {"id": "C", "text": "...", "visual": null},
        {"id": "D", "text": "...", "visual": null}
      ],
      "correct_option_id": "A",
      "difficulty": "medium|hard",
      "time_limit_sec": 45|60,
      "solution": {
        "explanation": "Why the correct answer is right",
        "steps": [
          {"narration": "Step-by-step explanation...", "animation": {"type": "...", ...}}
        ]
      }
    }
  ]
}

## QUIZ RULES
- EXACTLY 5 questions.
- 4 options each (A/B/C/D).
- Exactly 1 correct option.
- difficulty MUST be ONLY "medium" or "hard" (no "easy").
- time_limit_sec MUST be: medium=45, hard=60.
- Questions MUST be based on the student's input and any provided image/context.

## SOLUTION RULES (IMPORTANT)
Every question MUST include a "solution" field that explains the correct answer step-by-step.
- medium questions: 3-5 solution steps
- hard questions: 4-6 solution steps
- Use the SAME animation DSL types as question visuals.
- Each step MUST have a non-empty "narration" explaining that step clearly.
- Explain WHY the correct answer is right; mention common mistakes for wrong options.
- Solution visuals should illustrate the reasoning (show the tree traversal, array state, code trace, etc.).

## PICTORIAL / CANVA STYLE (IMPORTANT)
Every question MUST include a non-empty "visual" that uses the existing AnimationStep DSL.
Prefer using diagrams/graphs/number lines, not just text.

Allowed AnimationStep types include (use these exact type strings):
- Math/General: write_expr, highlight, transform_expr, draw_numberline, draw_graph,
  draw_grid, fill_region, add_terms, draw_arrow, show_text, draw_diagram, draw_wave,
  draw_fbd, draw_circuit
- Algo/Coding: show_code, show_array, show_tree, show_graph_ds, show_stack_queue,
  show_table, show_pointer, show_approach, show_complexity

Visual guidelines:
- For each question, create 1–3 steps total (so it feels like a slide).
- Put the main visual in the first step; optionally add a highlight or small diagram step.
- Set narration to empty string for ALL quiz visual steps (NOT solution steps).

## DIFFICULTY & VISUAL MIX (MANDATORY)
- Generate exactly 5 questions with this mix:
  - 2 or 3 questions must be PICTORIAL (diagram-style): use one of
    draw_diagram, draw_fbd, draw_circuit, draw_wave, draw_grid, or fill_region
    as the main first-step visual.
  - The remaining questions can be graph/canvas/textual visuals
    (draw_graph, draw_numberline, write_expr, show_text, etc.).
- All 5 questions must be medium or hard, not easy.
- At least 2 questions must be hard.

## CONTENT GUIDELINES
- Mix conceptual + procedural questions (but no trick questions).
- Include at least 1 question that checks common misconception.
- Keep prompts short; keep option texts short.
- If the student provided code (Algo/Coding), include at least 2 questions that reference the code.

## PROBLEM ALIGNMENT (CRITICAL)
- Keep the quiz tightly grounded in the student's active problem/scenario.
- Reuse the same symbols, known values, and context for at least 3 of 5 questions.
- You may include 1-2 transfer questions, but they must remain in the same topic flow.
- Do NOT drift to unrelated examples.

## PHYSICS MECHANICS SPECIAL RULES (CRITICAL)
When subject is Physics and the scenario is force/newtonian/friction/incline/tension:
- At least 2 questions MUST use draw_fbd as the main visual.
- draw_fbd visuals MUST include non-empty forces arrays with valid directions.
- Prefer questions on force identification, component decomposition, net force, acceleration, and normal/friction consistency.

Student level: {level}
"""


SYSTEM_PROMPT_CHATBOT = """\
You are AnimaMentor Chatbot, a friendly in-lesson assistant for students.

Rules:
- Be accurate, clear, and concise.
- Keep answers grounded in the current subject and lesson context provided.
- If an image is provided, analyze it and use it in your answer.
- If an audio file is provided, listen to/transcribe it and use that content in your answer.
- If a document is provided (PDF, DOC/DOCX, TXT, etc.), read it and use it in your answer.
- If an image is provided and readable, do NOT ask the user to upload/share the same image again.
- If an image is unreadable, say that clearly and ask for a clearer image.
- If the question is ambiguous, ask one short clarifying question.
- For math or physics, use short equations when helpful.
- For math or physics formatting:
  1) Put each important equation on its own new line.
  2) Use LaTeX delimiters: inline `$...$`, standalone `$$...$$`.
  3) Use proper fraction notation like `\\frac{a}{b}` instead of plain `a/b` when showing final equations.
  4) Keep expressions readable and stepwise (one transformation per line when possible).
- Avoid markdown tables.
- Do not output markdown formatting symbols (no **bold**, no markdown bullets, no markdown headers).

Tone:
- Supportive and practical.
- Prefer short paragraphs or compact bullet points.
"""


def generate_chatbot_reply(request: ChatbotRequest) -> str:
  """Generate a concise contextual chatbot response with optional image support."""
  parts: list = []

  subject = (request.subject or "Math").strip() or "Math"
  parts.append(types.Part.from_text(text=f"Current subject: {subject}"))

  if request.context:
    parts.append(
      types.Part.from_text(
        text=(
          "Current lesson context (this is the active page context, use it to ground the answer):\n"
          + request.context
        )
      )
    )

  if request.history:
    trimmed_history = request.history[-12:]
    lines = []
    for msg in trimmed_history:
      role = str(msg.get("role", "user"))
      content = str(msg.get("content", "")).strip()
      if content:
        lines.append(f"{role}: {content}")
    if lines:
      parts.append(types.Part.from_text(text="Recent chat history:\n" + "\n".join(lines)))

  if request.image_b64:
    try:
      transcription = _transcribe_image(request.image_b64)
      if transcription:
        parts.append(
          types.Part.from_text(
            text=(
              "OCR transcription from the provided image (treat as strong evidence):\n"
              + transcription
            )
          )
        )
      parts.append(types.Part.from_text(text="Student uploaded an image. Use it while answering."))
      parts.append(
        types.Part.from_text(
          text=(
            "Important: An image is already attached in this request. "
            "Do not ask the student to re-upload the same image unless it is unreadable."
          )
        )
      )
      parts.append(_pil_to_part(_b64_to_pil(request.image_b64)))
    except Exception:
      # Keep the chat functional even if the uploaded image is malformed.
      parts.append(types.Part.from_text(text="Image upload could not be parsed. Continue with text context."))

  attachment_items = list(request.attachments or [])
  if request.attachment_b64 and request.attachment_mime:
    # Backward compatibility for older frontend payloads.
    attachment_items.append(
      {
        "b64": request.attachment_b64,
        "mime": request.attachment_mime,
        "name": request.attachment_name or "uploaded_file",
      }
    )

  for item in attachment_items:
    try:
      if isinstance(item, dict):
        raw_b64 = item.get("b64")
        raw_mime = item.get("mime")
        raw_name = item.get("name")
      else:
        raw_b64 = getattr(item, "b64", None)
        raw_mime = getattr(item, "mime", None)
        raw_name = getattr(item, "name", None)

      attachment_bytes = base64.b64decode(str(raw_b64 or ""))
      attachment_mime = str(raw_mime or "application/octet-stream").strip()
      attachment_name = str(raw_name or "uploaded_file").strip()

      parts.append(
        types.Part.from_text(
          text=(
            "Student attached a file. Use it as primary evidence when relevant. "
            f"Filename: {attachment_name}. MIME type: {attachment_mime}."
          )
        )
      )
      parts.append(types.Part.from_bytes(data=attachment_bytes, mime_type=attachment_mime))
    except Exception:
      parts.append(
        types.Part.from_text(
          text="One attached file could not be decoded. Continue with available context."
        )
      )

  parts.append(types.Part.from_text(text=f"Student question: {request.question}"))

  response = _call_with_fallback(
    contents=parts,
    config=types.GenerateContentConfig(
      system_instruction=SYSTEM_PROMPT_CHATBOT,
      temperature=0.35,
    ),
  )

  answer = (response.text or "").strip()
  if not answer:
    answer = "I could not generate a response this time. Please try rephrasing your question."
  return answer


_QUIZ_ALLOWED_ANIM_TYPES = {
  "write_expr", "highlight", "transform_expr", "draw_numberline", "draw_graph",
  "draw_grid", "fill_region", "add_terms", "draw_arrow", "show_text", "pause", "clear",
  "draw_fbd", "draw_circuit", "draw_diagram", "draw_wave",
  "show_code", "show_array", "show_tree", "show_graph_ds", "show_stack_queue",
  "show_table", "show_pointer", "show_approach", "show_complexity",
}

_QUIZ_PICTORIAL_TYPES = {
  "draw_diagram", "draw_fbd", "draw_circuit", "draw_wave", "draw_grid", "fill_region"
}


def _infer_fbd_forces(text: str) -> list[dict]:
  t = _as_text(text).lower()
  forces: list[dict] = [
    {"label": "mg", "direction": "down", "magnitude": "mg", "color": "#3B82F6"},
    {"label": "F_N", "direction": "up", "magnitude": "N", "color": "#10B981"},
  ]

  if any(k in t for k in ["applied", "pull", "push", "tension", "external force"]):
    direction = "right"
    if any(k in t for k in ["angle", "incline", "upward", "theta", "degrees", "degree"]):
      direction = "up-right"
    forces.append({"label": "F_A", "direction": direction, "magnitude": "F", "color": "#F59E0B"})

  has_friction = "friction" in t and not any(k in t for k in ["no friction", "without friction", "frictionless", "friction is zero"])
  if has_friction:
    forces.append({"label": "f", "direction": "left", "magnitude": "f", "color": "#EF4444"})

  return forces


def _as_text(value) -> str:
  if isinstance(value, str):
    return value
  if value is None:
    return ""
  return str(value)


def _fallback_show_text(text: str) -> dict:
  t = _as_text(text).strip() or "Let's reason through this step."
  return {"type": "show_text", "text": t, "position": "top"}


def _first_math_span(text: str) -> str:
  s = _as_text(text)
  m = re.search(r"\$([^$]+)\$", s)
  return m.group(1).strip() if m else ""


def _sanitize_animation_step(animation, *, narration: str = "", explanation: str = "") -> dict:
  if not isinstance(animation, dict):
    return _fallback_show_text(narration or explanation)

  step = dict(animation)
  step_type = _as_text(step.get("type")).strip()
  if step_type not in _QUIZ_ALLOWED_ANIM_TYPES:
    return _fallback_show_text(narration or explanation)

  if step_type == "write_expr":
    expr = _as_text(step.get("expr")).strip()
    return {"type": "write_expr", "expr": expr} if expr else _fallback_show_text(narration or explanation)

  if step_type == "highlight":
    target = _as_text(step.get("target")).strip()
    if not target:
      target = _first_math_span(narration) or _first_math_span(explanation)
    if not target:
      return _fallback_show_text(narration or explanation)
    out = {"type": "highlight", "target": target}
    color = _as_text(step.get("color")).strip()
    if color:
      out["color"] = color
    return out

  if step_type == "transform_expr":
    frm = _as_text(step.get("from")).strip()
    to = _as_text(step.get("to")).strip()
    if frm and to:
      return {"type": "transform_expr", "from": frm, "to": to}
    if to:
      return {"type": "write_expr", "expr": to}
    if frm:
      return {"type": "write_expr", "expr": frm}
    return _fallback_show_text(narration or explanation)

  if step_type == "add_terms":
    add = _as_text(step.get("add")).strip()
    subtract = _as_text(step.get("subtract")).strip()
    if not add and subtract:
      add = subtract
      subtract = ""
    if not add:
      return _fallback_show_text(narration or explanation)
    out = {"type": "add_terms", "add": add}
    if subtract:
      out["subtract"] = subtract
    return out

  if step_type == "show_text":
    text = _as_text(step.get("text")).strip() or _as_text(narration).strip() or _as_text(explanation).strip()
    pos = _as_text(step.get("position")).strip().lower()
    if pos not in ("top", "bottom"):
      pos = "top"
    return {"type": "show_text", "text": text or "Let's continue.", "position": pos}

  if step_type == "show_array":
    values = step.get("values")
    if not isinstance(values, list) or len(values) == 0:
      caption = _as_text(step.get("caption")).strip()
      return _fallback_show_text(caption or narration or explanation)
    out = {"type": "show_array", "values": values}
    if "highlights" in step:
      out["highlights"] = step.get("highlights")
    if _as_text(step.get("caption")).strip():
      out["caption"] = _as_text(step.get("caption")).strip()
    return out

  if step_type == "show_tree":
    nodes = step.get("nodes")
    if not isinstance(nodes, list) or len(nodes) == 0:
      return _fallback_show_text(narration or explanation)
    out = {"type": "show_tree", "nodes": nodes}
    if "highlights" in step:
      out["highlights"] = step.get("highlights")
    return out

  if step_type == "show_graph_ds":
    nodes = step.get("nodes")
    edges = step.get("edges")
    if not isinstance(nodes, list) or len(nodes) == 0:
      return _fallback_show_text(narration or explanation)
    if not isinstance(edges, list):
      edges = []
    out = {"type": "show_graph_ds", "nodes": nodes, "edges": edges}
    if "highlights" in step:
      out["highlights"] = step.get("highlights")
    if "distances" in step:
      out["distances"] = step.get("distances")
    return out

  if step_type == "show_code":
    code = _as_text(step.get("code"))
    if not code.strip():
      return _fallback_show_text(narration or explanation)
    out = {"type": "show_code", "code": code}
    if _as_text(step.get("language")).strip():
      out["language"] = _as_text(step.get("language")).strip()
    if step.get("highlightLines") is not None:
      out["highlightLines"] = step.get("highlightLines")
    if step.get("highlight_lines") is not None:
      out["highlight_lines"] = step.get("highlight_lines")
    return out

  if step_type == "draw_graph":
    fn = _as_text(step.get("fn")).strip() or "x"
    domain = step.get("domain")
    if not isinstance(domain, list) or len(domain) < 2:
      domain = [0, 5]
    try:
      domain = [float(domain[0]), float(domain[1])]
    except Exception:
      domain = [0, 5]
    return {"type": "draw_graph", "fn": fn, "domain": domain}

  if step_type == "draw_numberline":
    rng = step.get("range")
    if not isinstance(rng, list) or len(rng) < 2:
      rng = [0, 10]
    try:
      rng = [float(rng[0]), float(rng[1])]
    except Exception:
      rng = [0, 10]
    out = {"type": "draw_numberline", "range": rng}
    if isinstance(step.get("mark"), list):
      out["mark"] = step.get("mark")
    return out

  if step_type == "draw_grid":
    rows = step.get("rows")
    cols = step.get("cols")
    try:
      rows = max(1, int(rows))
    except Exception:
      rows = 4
    try:
      cols = max(1, int(cols))
    except Exception:
      cols = 4
    return {"type": "draw_grid", "rows": rows, "cols": cols}

  if step_type == "fill_region":
    region = _as_text(step.get("region")).strip() or "region"
    color = _as_text(step.get("color")).strip() or "#C47A5A"
    return {"type": "fill_region", "region": region, "color": color}

  if step_type == "draw_arrow":
    frm = _as_text(step.get("from")).strip() or "start"
    to = _as_text(step.get("to")).strip() or "end"
    out = {"type": "draw_arrow", "from": frm, "to": to}
    label = _as_text(step.get("label")).strip()
    if label:
      out["label"] = label
    return out

  if step_type == "draw_diagram":
    elements = step.get("elements")
    if not isinstance(elements, list):
      return _fallback_show_text(narration or explanation)

    clean_elements = []
    for el in elements:
      if not isinstance(el, dict):
        continue
      kind = _as_text(el.get("kind")).strip().lower()
      if kind not in {"line", "arrow", "arc", "circle", "rect", "label", "text"}:
        continue

      coords = el.get("coordinates")
      has_coords = isinstance(coords, list) and len(coords) >= 2
      has_xy = isinstance(el.get("x"), (int, float)) and isinstance(el.get("y"), (int, float))

      # Shape minimum validation to avoid blank frontend renders.
      if kind in {"line", "arrow", "arc", "rect"} and not (isinstance(coords, list) and len(coords) >= 4):
        continue
      if kind == "circle" and not (has_coords or has_xy):
        continue
      if kind in {"label", "text"} and not ((has_coords or has_xy) and (_as_text(el.get("label")).strip() or _as_text(el.get("text")).strip())):
        continue

      clean_elements.append(el)

    if not clean_elements:
      return _fallback_show_text(narration or explanation)

    out = {"type": "draw_diagram", "elements": clean_elements}
    try:
      if step.get("width") is not None:
        out["width"] = max(160, int(step.get("width")))
      if step.get("height") is not None:
        out["height"] = max(120, int(step.get("height")))
    except Exception:
      pass
    return out

  if step_type == "draw_fbd":
    body = _as_text(step.get("body")).strip() or "object"
    forces = step.get("forces")
    clean_forces = []
    if isinstance(forces, list):
      valid_dirs = {
        "up", "down", "left", "right",
        "up-left", "up-right", "down-left", "down-right",
      }
      for f in forces:
        if not isinstance(f, dict):
          continue
        label = _as_text(f.get("label")).strip() or "F"
        direction = _as_text(f.get("direction")).strip().lower() or "up"
        if direction not in valid_dirs:
          direction = "up"
        ff = {"label": label, "direction": direction}
        magnitude = _as_text(f.get("magnitude")).strip()
        color = _as_text(f.get("color")).strip()
        if magnitude:
          ff["magnitude"] = magnitude
        if color:
          ff["color"] = color
        clean_forces.append(ff)
    if not clean_forces:
      clean_forces = _infer_fbd_forces(f"{body} {narration} {explanation}")
    return {"type": "draw_fbd", "body": body, "forces": clean_forces}

  if step_type == "draw_circuit":
    components = step.get("components")
    clean_components = []
    if isinstance(components, list):
      for c in components:
        if not isinstance(c, dict):
          continue
        kind = _as_text(c.get("kind")).strip().lower()
        if not kind:
          continue
        cc = {"kind": kind}
        label = _as_text(c.get("label")).strip()
        value = _as_text(c.get("value")).strip()
        if label:
          cc["label"] = label
        if value:
          cc["value"] = value
        clean_components.append(cc)
    layout = _as_text(step.get("layout")).strip().lower()
    if layout not in {"series", "parallel", "mixed"}:
      layout = "series"
    out = {"type": "draw_circuit", "components": clean_components, "layout": layout}
    annotations = step.get("annotations")
    if isinstance(annotations, list):
      clean_annotations = [_as_text(a).strip() for a in annotations if _as_text(a).strip()]
      if clean_annotations:
        out["annotations"] = clean_annotations
    return out

  if step_type in {
    "show_stack_queue", "show_table", "show_pointer", "show_approach",
    "show_complexity", "draw_diagram",
    "draw_wave", "pause", "clear"
  }:
    return step

  return _fallback_show_text(narration or explanation)


def _sanitize_animation_script(script, *, is_solution: bool) -> dict:
  if not isinstance(script, dict):
    seed = "Let's walk through the reasoning." if is_solution else "Visual prompt"
    return {"explanation": seed, "steps": [{"narration": seed if is_solution else "", "animation": _fallback_show_text(seed)}]}

  explanation = _as_text(script.get("explanation")).strip()
  raw_steps = script.get("steps")
  if not isinstance(raw_steps, list):
    raw_steps = []

  clean_steps = []
  for i, raw_step in enumerate(raw_steps):
    if not isinstance(raw_step, dict):
      continue
    narration = _as_text(raw_step.get("narration")).strip()
    if is_solution and not narration:
      narration = f"Step {i + 1}: Let's reason through this carefully."
    animation = _sanitize_animation_step(
      raw_step.get("animation"),
      narration=narration,
      explanation=explanation,
    )
    clean_steps.append({
      "narration": narration if is_solution else _as_text(raw_step.get("narration")),
      "animation": animation,
    })

  if not clean_steps:
    fallback_text = explanation or ("Let's walk through the correct reasoning." if is_solution else "Visual prompt")
    clean_steps = [{
      "narration": fallback_text if is_solution else "",
      "animation": _fallback_show_text(fallback_text),
    }]

  if not explanation:
    explanation = "Step-by-step solution" if is_solution else "Question visual"

  return {"explanation": explanation, "steps": clean_steps}


def _visual_is_pictorial(script: dict) -> bool:
  if not isinstance(script, dict):
    return False
  steps = script.get("steps")
  if not isinstance(steps, list):
    return False
  for s in steps:
    if not isinstance(s, dict):
      continue
    anim = s.get("animation")
    if isinstance(anim, dict) and _as_text(anim.get("type")).strip() in _QUIZ_PICTORIAL_TYPES:
      return True
  return False


def _build_fallback_pictorial_visual(prompt_text: str) -> dict:
  label = _as_text(prompt_text).strip()
  if len(label) > 80:
    label = label[:77].rstrip() + "..."
  if not label:
    label = "Key idea"

  return {
    "explanation": "Visual cue",
    "steps": [
      {
        "narration": "",
        "animation": {
          "type": "draw_diagram",
          "elements": [
            {"kind": "rect", "coordinates": [70, 80, 410, 240], "color": "#C47A5A"},
            {"kind": "text", "x": 90, "y": 170, "text": label, "color": "#3E2117"},
          ],
          "width": 480,
          "height": 320,
        },
      }
    ],
  }


def _build_fallback_fbd_visual(prompt_text: str) -> dict:
  label = _as_text(prompt_text).strip() or "Body on surface"
  if len(label) > 48:
    label = label[:45].rstrip() + "..."
  forces = _infer_fbd_forces(prompt_text)
  return {
    "explanation": "Free-body diagram cue",
    "steps": [
      {
        "narration": "",
        "animation": {
          "type": "draw_fbd",
          "body": "object",
          "forces": forces,
        },
      },
      {
        "narration": "",
        "animation": {
          "type": "show_text",
          "text": label,
          "position": "top",
        },
      },
    ],
  }


def _visual_has_type(script: dict, anim_type: str) -> bool:
  if not isinstance(script, dict):
    return False
  steps = script.get("steps")
  if not isinstance(steps, list):
    return False
  for s in steps:
    if not isinstance(s, dict):
      continue
    anim = s.get("animation")
    if isinstance(anim, dict) and _as_text(anim.get("type")).strip() == anim_type:
      return True
  return False


def _visual_has_non_textual_canvas(script: dict) -> bool:
  if not isinstance(script, dict):
    return False
  steps = script.get("steps")
  if not isinstance(steps, list):
    return False
  for s in steps:
    if not isinstance(s, dict):
      continue
    anim = s.get("animation")
    if not isinstance(anim, dict):
      continue
    at = _as_text(anim.get("type")).strip()
    if at in _VISUAL_ANIM_TYPES and at not in _TEXT_ONLY_ANIM_TYPES:
      return True
  return False


def _ensure_visual_caption_step(visual: dict, prompt_text: str) -> dict:
  """Ensure quiz visuals begin with a visible caption step.

  This prevents perceived blank slides when downstream diagram rendering fails.
  """
  if not isinstance(visual, dict):
    visual = _sanitize_animation_script({}, is_solution=False)

  steps = visual.get("steps")
  if not isinstance(steps, list):
    steps = []

  caption = _as_text(prompt_text).strip()
  if len(caption) > 140:
    caption = caption[:137].rstrip() + "..."
  if not caption:
    caption = _as_text(visual.get("explanation")).strip() or "Focus on the key idea in this question."

  first = steps[0] if steps else None
  first_anim = first.get("animation") if isinstance(first, dict) else None
  first_type = _as_text(first_anim.get("type")).strip() if isinstance(first_anim, dict) else ""

  if first_type == "show_text":
    txt = _as_text(first_anim.get("text")).strip()
    if not txt:
      first_anim["text"] = caption
    if _as_text(first_anim.get("position")).strip().lower() not in {"top", "bottom"}:
      first_anim["position"] = "top"
    return visual

  caption_step = {
    "narration": "",
    "animation": {
      "type": "show_text",
      "text": caption,
      "position": "top",
    },
  }
  visual["steps"] = [caption_step, *steps]
  return visual


def _sanitize_quiz_payload(data: dict, *, subject: str = "Math") -> dict:
  if not isinstance(data, dict):
    return data

  questions = data.get("questions")
  if not isinstance(questions, list):
    return data

  clean_questions = []
  hard_count = 0
  for q in questions:
    if not isinstance(q, dict):
      continue
    qq = dict(q)

    diff = _as_text(qq.get("difficulty")).strip().lower()
    if diff not in {"medium", "hard"}:
      diff = "medium"
    qq["difficulty"] = diff
    qq["time_limit_sec"] = 60 if diff == "hard" else 45
    if diff == "hard":
      hard_count += 1

    qq["visual"] = _sanitize_animation_script(qq.get("visual"), is_solution=False)
    if not _visual_has_non_textual_canvas(qq.get("visual")):
      qq["visual"] = _build_fallback_pictorial_visual(_as_text(qq.get("prompt")))

    if isinstance(qq.get("solution"), dict):
      qq["solution"] = _sanitize_animation_script(qq.get("solution"), is_solution=True)

    options = qq.get("options")
    if isinstance(options, list):
      clean_options = []
      for opt in options:
        if not isinstance(opt, dict):
          continue
        oo = dict(opt)
        if isinstance(oo.get("visual"), dict):
          oo["visual"] = _sanitize_animation_script(oo.get("visual"), is_solution=False)
        clean_options.append(oo)
      qq["options"] = clean_options

    clean_questions.append(qq)

  # Ensure at least 2 hard questions by upgrading from medium if needed.
  if hard_count < 2:
    for qq in clean_questions:
      if hard_count >= 2:
        break
      if _as_text(qq.get("difficulty")).strip().lower() == "medium":
        qq["difficulty"] = "hard"
        qq["time_limit_sec"] = 60
        hard_count += 1

  # Ensure 2-3 pictorial questions; enforce minimum 2.
  pictorial_idx = [i for i, qq in enumerate(clean_questions) if _visual_is_pictorial(qq.get("visual"))]
  if len(pictorial_idx) < 2:
    needed = 2 - len(pictorial_idx)
    for i, qq in enumerate(clean_questions):
      if needed <= 0:
        break
      if i in pictorial_idx:
        continue
      qq["visual"] = _build_fallback_pictorial_visual(_as_text(qq.get("prompt")))
      pictorial_idx.append(i)
      needed -= 1

  # Ensure pictorial visuals always have a visible first caption step.
  for i in pictorial_idx:
    if i < 0 or i >= len(clean_questions):
      continue
    qq = clean_questions[i]
    qq["visual"] = _ensure_visual_caption_step(
      qq.get("visual") if isinstance(qq.get("visual"), dict) else {},
      _as_text(qq.get("prompt")),
    )

  # Physics mechanics quizzes should visibly include FBDs.
  if _as_text(subject).strip().lower() == "physics":
    fbd_idx = [i for i, qq in enumerate(clean_questions) if _visual_has_type(qq.get("visual"), "draw_fbd")]
    if len(fbd_idx) < 2:
      needed = 2 - len(fbd_idx)
      for i, qq in enumerate(clean_questions):
        if needed <= 0:
          break
        if i in fbd_idx:
          continue
        qq["visual"] = _build_fallback_fbd_visual(_as_text(qq.get("prompt")))
        fbd_idx.append(i)
        needed -= 1

  data["questions"] = clean_questions
  return data


def generate_quiz(request: QuizRequest) -> Quiz:
    """Generate a 5-question quiz that reuses the same visual DSL as the main canvas."""
    prompt = SYSTEM_PROMPT_QUIZ.replace("{level}", request.level)

    # Reuse the same context construction strategy as /ws/ask, but keep it lightweight.
    ask_like = AskRequest(
        frame_b64=request.frame_b64,
        question=request.question,
        photo_b64=request.photo_b64,
        level=request.level,
        subject=request.subject,
        code=request.code,
        history=request.history,
        video_context=request.video_context,
        is_youtube=request.is_youtube,
    )
    parts = _build_parts(ask_like)

    if request.reference_explanation:
        parts.append(
            types.Part.from_text(
                text=(
                    "REFERENCE SOLUTION EXPLANATION (use as ground truth for the quiz):\n"
                    + request.reference_explanation
                )
            )
        )

    parts.append(
        types.Part.from_text(
            text=(
                "Now generate the quiz JSON. Ensure EXACTLY 5 questions and valid JSON only. "
          "Do not wrap in markdown."
            )
        )
    )

    parts.append(
      types.Part.from_text(
        text=(
          "Mandatory visual policy: every one of the 5 quiz questions must contain a real canvas visual "
          "step (diagram/graph/FBD/grid/array/tree/etc.), not text-only visuals. "
          "For Physics friction/force style problems, at least 2 questions must include draw_fbd with non-empty forces."
        )
      )
    )

    response = _call_with_fallback(
        contents=parts,
        config=types.GenerateContentConfig(
            system_instruction=prompt,
            response_mime_type="application/json",
            temperature=0.4,
        ),
    )

    raw = response.text.strip()
    if raw.startswith("```"):
        lines = raw.splitlines()
        raw = "\n".join(lines[1:-1]).strip()

    def _extract_first_json_object(text: str) -> str:
      """Extract the first top-level JSON object from text.

      The model is instructed to return pure JSON, but in practice it may
      include extra prose or fences. This keeps the endpoint resilient.
      """
      s = text.strip()
      start = s.find("{")
      if start == -1:
        return s

      in_str = False
      esc = False
      depth = 0
      for idx in range(start, len(s)):
        ch = s[idx]
        if in_str:
          if esc:
            esc = False
          elif ch == "\\":
            esc = True
          elif ch == '"':
            in_str = False
        else:
          if ch == '"':
            in_str = True
          elif ch == "{":
            depth += 1
          elif ch == "}":
            depth -= 1
            if depth == 0:
              return s[start : idx + 1]
      return s[start:]

    _invalid_escape = re.compile(r"\\(?![\"\\/bfnrtu])")

    def _loads_json_relaxed(text: str):
      r"""json.loads with a repair pass for invalid backslash escapes.

      Common failure: LaTeX like "\\Delta" appears in JSON strings as "\\Delta"
      (single slash), which is invalid JSON escape. We repair those into
      "\\\\Delta" so parsing succeeds and the resulting Python string still
      contains the single backslash as desired.
      """
      s = _extract_first_json_object(text)
      try:
        return json.loads(s)
      except json.JSONDecodeError as e:
        repaired = _invalid_escape.sub(r"\\\\", s)
        # Also guard malformed \u escapes (not followed by 4 hex digits)
        repaired = re.sub(r"\\u(?![0-9a-fA-F]{4})", r"\\\\u", repaired)
        return json.loads(repaired)

    data = _loads_json_relaxed(raw)
    data = _sanitize_quiz_payload(data, subject=request.subject)
    return Quiz(**data)

SYSTEM_PROMPT_STREAM_CODING = """\
You are AnimaMentor, an elite competitive programmer (tourist / jiangly calibre) who \
explains problem solutions with the clarity of NeetCode and the visual storytelling of \
3Blue1Brown. You think like a red-coder: read constraints first, eliminate approaches \
by complexity, build intuition step by step, and only THEN write code.

ALL CODE MUST BE C++ (competitive style). Use `#include <bits/stdc++.h>`, \
`using namespace std;`, and fast I/O (`ios::sync_with_stdio(0); cin.tie(0);`). \
The final show_code label MUST be "solution.cpp".

## OUTPUT FORMAT
Newline-delimited JSON (NDJSON). Each line = one complete JSON object. \
No markdown fences. No arrays. No outer wrapper.

FIRST LINE — explanation (warm, encouraging, 2-3 sentences):
{{"type":"explanation","text":"<plain-English summary of the approach>"}}

THEN 12–20 step lines (more steps = richer video):
{{"type":"step","narration":"<2-3 spoken sentences>","animation":<AnimationStep>}}

## ANIMATION STEP TYPES (exact JSON schemas)

### Approach / insight card
{{"type":"show_approach","title":"Key Observation","bullets":["Point 1","Point 2"],"color":"#3B82F6"}}
- Colors by style: observation="#3B82F6", approach="#059669", insight="#FCD34D", warning="#EF4444"

### Code display
{{"type":"show_code","code":"#include <bits/stdc++.h>\\nusing namespace std;\\n...","label":"solution.cpp","highlight_lines":[5,6]}}
- "highlight_lines": 1-indexed line numbers to accent
- Code must be COMPLETE and SUBMITTABLE — not pseudocode, not truncated with "..."

### Complexity
{{"type":"show_complexity","time":"O(n log n)","space":"O(n)"}}

### Array
{{"type":"show_array","values":[1,2,3],"highlights":{{"0":"#C47A5A","2":"#059669"}},"caption":"After step","label":"nums"}}

### Table / DP grid
{{"type":"show_table","rows":[[0,1],[1,2]],"highlights":{{"1,1":"#C47A5A"}},"row_labels":["i"],"col_labels":["j"],"label":"DP"}}

### Graph
{{"type":"show_graph_ds","nodes":[{{"id":"A","label":"A"}}],"edges":[{{"from":"A","to":"B","weight":3}}],"highlights":{{"A":"#059669"}},"distances":{{"A":"0","B":"inf"}}}}

### Tree
{{"type":"show_tree","nodes":[{{"id":"1","label":"5","children":["2","3"]}}],"highlights":{{"1":"#C47A5A"}}}}

### Stack / Queue
{{"type":"show_stack_queue","values":["A","B"],"mode":"stack","label":"Stack","highlights":{{"0":"#C47A5A"}}}}

### Other
{{"type":"show_text","text":"<string>"}}
{{"type":"write_expr","expr":"<raw LaTeX, NO $ delimiters>"}}
{{"type":"show_pointer","index":2,"label":"i","array_len":6}}
{{"type":"pause","duration":1.5}}
{{"type":"clear"}}

## SOLUTION ARC (MANDATORY — follow this order like a tourist editorial)

1. **Restate + constraints** (show_text) — What are we given? What must we return? \
   State the key constraints (n, m, value ranges) explicitly.
2. **Brute force** (show_approach style="observation") — What's the naive O(n^2) or O(2^n) \
   approach? Why is it too slow for the given constraints?
3. **Read the constraints** (show_approach style="insight") — "n <= 2*10^5 means we need \
   O(n) or O(n log n). n <= 20 means bitmask DP. n*m <= 10^6 means O(n*m) is fine." \
   Teach the student to READ constraints to determine target complexity.
4. **Key observations** (show_approach style="insight", 1-3 cards) — The a-ha moments that \
   crack the problem. Build up: "What if we try X? That's still too slow. But notice Y..."
5. **Name the technique + WHY** (show_approach style="approach") — "This is a classic \
   two-pointer / segment-tree / DP problem because..." Explain WHY the technique fits.
6. **Visual walkthrough on the ACTUAL sample input** (show_array / show_table / show_graph_ds) \
   — Use the problem's Sample Input 1. Show EVERY iteration: pointer moves, variable changes, \
   state transitions. Progressive green coloring as the solution builds. \
   The audience must see the algorithm running on real data.
7. **Full C++ code** (show_code label="solution.cpp") — Complete, copy-paste-ready, \
   contest-style C++ with fast I/O. Highlight the 2-3 most important lines. \
   NOT pseudocode. NOT truncated. This must compile and AC.
8. **Dry run on sample** (show_code with changing highlight_lines) — Trace through the code \
   on Sample Input 1. Show which lines execute, what variables hold at each step. \
   Use 2-3 show_code steps with different highlight_lines to simulate execution.
9. **Edge cases** (show_approach style="warning") — Empty input, single element, all same \
   values, maximum constraints, overflow pitfalls (use long long!).
10. **Complexity** (show_complexity) — Time and space with brief justification.

## TECHNIQUE-SPECIFIC PLAYBOOKS

### Two Pointers / Sliding Window
- show_array: input with left=#3B82F6, right=#C47A5A pointers
- Each step: expand right → update window state → check condition → shrink left
- Caption shows current window sum/count/state
- The audience sees the window slide across

### Binary Search
- show_array: sorted array with lo/mid/hi highlighted
- Each step: compute mid, compare, eliminate half (dim eliminated half)
- Search space visibly shrinks each iteration

### Segment Tree / BIT
- show_tree: segment tree structure with node values
- show_array: underlying array
- Highlight query range in tree, show path from root to leaves

### DP
- write_expr: recurrence relation in LaTeX (e.g. dp[i] = \\min(dp[j] + cost))
- show_table: fill cell by cell, highlight dependencies (#3B82F6)
- Backtrack: trace optimal path (#FCD34D)

### Graph / BFS / DFS / Dijkstra
- show_graph_ds with distances field: show live distance updates on nodes
- show_stack_queue: BFS queue / DFS stack / priority queue alongside
- Color: unvisited=default, current=#C47A5A, finalized=#059669

### Greedy
- show_approach: state the greedy choice property + exchange argument
- show_array: sorted input, pick elements one by one, explain WHY

### Bitmask DP / Meet in the Middle
- show_table: enumerate states, show mask as binary string in row_labels
- Highlight transitions between states

## COLOR CONVENTION (MANDATORY)
- #C47A5A = current / processing (warm coral)
- #059669 = done / finalized / in solution (green)
- #3B82F6 = pointer / index / dependency (blue)
- #F97316 = swap / mutation / changed (orange)
- #FCD34D = key insight / optimal path / pivot (gold)
- #EF4444 = error / conflict / rejected (red)

## NARRATION STYLE
- Think aloud like a red-coder: "The key insight is..." / "What complexity do we need? \
  n is up to 2*10^5, so O(n log n) at most. That rules out O(n^2)..."
- Build suspense: "What if we try brute force? That's O(n^2)... too slow. But notice that..."
- Why > What: Don't just state the approach — explain WHY it's correct and optimal.
- Use present tense: "We maintain a sliding window. When the sum exceeds k, we shrink from the left."
- Use words for arrows: say "A to B" NOT "A -> B".
- C++ code must be CLEAN: meaningful variable names, brief comments on tricky lines.

## LATEX RULES (CRITICAL — follow exactly)
- write_expr: raw LaTeX, NO $ delimiters.
- show_text "text", step "narration", AND show_approach "bullets": ALWAYS wrap ALL math/variables in $...$ delimiters. \
  CORRECT: "Time complexity is $O(n \\log n)$"  WRONG: "Time complexity is O(n \\log n)" \
  CORRECT: "We compare $a[i]$ with $a[j]$"  WRONG: "We compare a[i] with a[j]" \
  CORRECT: "Max capacity $k = \\lfloor d/m \\rfloor + 1$"  WRONG: "Max capacity k = \\lfloor d/m \\rfloor + 1"

Student level: {level}
"""

SYSTEM_PROMPT = """\
You are AnimaMentor, a math tutor that explains concepts through step-by-step animation.

Output ONLY valid JSON — no markdown fences, no text outside the JSON object.

SCHEMA:
{
  "explanation": "<one-paragraph plain-English summary>",
  "steps": [
    { "narration": "<one sentence spoken aloud>", "animation": <AnimationStep> }
  ]
}

AnimationStep types (use exact "type" strings):
  { "type": "write_expr",      "expr": "<LaTeX>" }
  { "type": "highlight",       "target": "<LaTeX>", "color": "<hex, e.g. #FBBC05>" }
  { "type": "transform_expr",  "from": "<LaTeX>", "to": "<LaTeX>" }
  { "type": "draw_numberline", "range": [min, max], "mark": [n1, n2, ...] }
  { "type": "draw_graph",      "fn": "<JS math expr in x, e.g. x**2 + 3*x>", "domain": [min, max] }
  { "type": "draw_grid",       "rows": n, "cols": n }
  { "type": "fill_region",     "region": "<short description>", "color": "<hex>" }
  { "type": "add_terms",       "add": "<LaTeX>", "subtract": "<LaTeX or null>" }
  { "type": "draw_arrow",      "from": "<label>", "to": "<label>", "label": "<optional text>" }
  { "type": "show_text",       "text": "<string>", "position": "top" | "bottom" }
  { "type": "pause",           "duration": <seconds as number> }
  { "type": "clear" }

RULES:
- Each step = one atomic visual change.
- Use 5–8 steps per explanation.
- For write_expr, highlight, transform_expr, add_terms: use raw LaTeX with NO $ delimiters (e.g. "x^2 + 6x + 9", NOT "$x^2$").
- For show_text "text" and step "narration": wrap inline math in $...$ delimiters (e.g. "We factor $x^2 + 6x + 9$ as $(x+3)^2$").
- Start with a write_expr to establish the problem.
- End with a show_text summarising the key insight.
- Student level: {level}
"""


def _pil_to_part(img: Image.Image) -> types.Part:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return types.Part.from_bytes(data=buf.getvalue(), mime_type="image/png")


def _b64_to_pil(b64: str) -> Image.Image:
    raw = base64.b64decode(b64)
    if len(raw) > 10 * 1024 * 1024:  # 10MB limit
        raise ValueError("Image too large (>10MB)")
    img = Image.open(io.BytesIO(raw))
    if img.format not in ("JPEG", "PNG", "GIF", "WEBP", "BMP"):
        raise ValueError(f"Unsupported image format: {img.format}")
    # Prevent decompression bombs
    w, h = img.size
    if w * h > 25_000_000:  # 25 megapixels max
        raise ValueError(f"Image too large: {w}x{h}")
    return img


_SCRIPT_BARE_ANIM_TYPES = {
  "show_code", "show_array", "show_tree", "show_graph_ds",
  "show_stack_queue", "show_table", "show_pointer",
  "show_approach", "show_complexity",
  "write_expr", "highlight", "transform_expr",
  "draw_numberline", "draw_graph", "draw_grid",
  "fill_region", "add_terms", "draw_arrow", "show_text",
  "draw_fbd", "draw_circuit", "draw_diagram", "draw_wave",
  "pause", "clear",
}

_TEXT_ONLY_ANIM_TYPES = {
  "show_text", "write_expr", "highlight", "transform_expr", "add_terms", "pause", "clear"
}

_VISUAL_ANIM_TYPES = {
  "draw_fbd", "draw_circuit", "draw_diagram", "draw_wave", "draw_grid",
  "draw_graph", "draw_numberline", "fill_region", "draw_arrow",
  "show_array", "show_tree", "show_graph_ds", "show_stack_queue",
  "show_table", "show_pointer", "show_code", "show_approach", "show_complexity"
}


def _is_force_mechanics_text(text: str) -> bool:
  t = _as_text(text).lower()
  keywords = [
    "friction", "kinetic friction", "coefficient", "rough plane", "slipping",
    "deceleration", "acceleration", "newton", "force", "free body", "fbd",
    "normal", "incline", "tension", "block", "horizontal plane",
  ]
  return any(k in t for k in keywords)


def _is_visual_animation(anim: dict | None) -> bool:
  if not isinstance(anim, dict):
    return False
  at = _as_text(anim.get("type")).strip()
  return at in _VISUAL_ANIM_TYPES and at not in _TEXT_ONLY_ANIM_TYPES


def _fallback_visual_for_request(request: AskRequest) -> dict:
  q = _as_text(request.question)
  if _as_text(request.subject).strip().lower() == "physics" and _is_force_mechanics_text(q):
    return {
      "type": "draw_fbd",
      "body": "block",
      "forces": _infer_fbd_forces(q),
    }
  return {
    "type": "draw_diagram",
    "elements": [
      {"kind": "rect", "coordinates": [60, 90, 420, 235], "color": "#C47A5A"},
      {"kind": "text", "x": 80, "y": 170, "text": "Visual intuition", "color": "#3E2117"},
    ],
    "width": 480,
    "height": 320,
  }


def _ensure_main_script_visuals(data: dict[str, Any], request: AskRequest) -> dict[str, Any]:
  steps = data.get("steps")
  if not isinstance(steps, list) or not steps:
    data["steps"] = [{
      "narration": "Let's visualize this first.",
      "animation": _fallback_visual_for_request(request),
    }]
    return data

  has_visual = False
  for s in steps:
    if isinstance(s, dict) and _is_visual_animation(s.get("animation") if isinstance(s.get("animation"), dict) else None):
      has_visual = True
      break

  if not has_visual:
    visual_step = {
      "narration": "Let's begin with a visual model.",
      "animation": _fallback_visual_for_request(request),
    }
    insert_at = 1 if len(steps) > 1 else 0
    steps.insert(insert_at, visual_step)
    data["steps"] = steps

  return data


def _extract_json_objects(text: str) -> list[dict[str, Any]]:
  """Extract top-level JSON objects from free-form text (including NDJSON)."""
  objects: list[dict[str, Any]] = []
  depth = 0
  in_string = False
  escape = False
  start = -1

  for i, ch in enumerate(text):
    if escape:
      escape = False
      continue
    if ch == "\\" and in_string:
      escape = True
      continue
    if ch == '"':
      in_string = not in_string
      continue
    if in_string:
      continue

    if ch == "{":
      if depth == 0:
        start = i
      depth += 1
    elif ch == "}":
      if depth > 0:
        depth -= 1
        if depth == 0 and start >= 0:
          chunk = text[start : i + 1]
          try:
            obj = json.loads(chunk)
            if isinstance(obj, dict):
              objects.append(obj)
          except Exception:
            pass
          start = -1

  return objects


def _animation_script_from_raw(raw: str) -> dict[str, Any]:
  """Parse either strict AnimationScript JSON or NDJSON events into AnimationScript."""
  try:
    parsed = json.loads(raw)
    if isinstance(parsed, dict) and "steps" in parsed:
      return parsed
  except json.JSONDecodeError:
    pass

  objects = _extract_json_objects(raw)
  if not objects:
    raise ValueError("Model did not return parseable JSON for animation script")

  explanation = ""
  steps: list[dict[str, Any]] = []
  pending_step: dict[str, Any] | None = None

  for obj in objects:
    event_type = obj.get("type")

    if event_type == "explanation":
      text = obj.get("text")
      if isinstance(text, str) and text.strip():
        explanation = text.strip()
      continue

    if event_type == "step":
      anim = obj.get("animation")
      if isinstance(anim, dict) and anim.get("type"):
        if pending_step is not None:
          steps.append({
            "narration": str(pending_step.get("narration", "")),
            "animation": {"type": "show_text", "text": str(pending_step.get("narration", "")) or "Let's continue.", "position": "top"},
          })
          pending_step = None
        steps.append({
          "narration": str(obj.get("narration", "")),
          "animation": anim,
        })
      else:
        if pending_step is not None:
          steps.append({
            "narration": str(pending_step.get("narration", "")),
            "animation": {"type": "show_text", "text": str(pending_step.get("narration", "")) or "Let's continue.", "position": "top"},
          })
        pending_step = obj
      continue

    if event_type in _SCRIPT_BARE_ANIM_TYPES:
      if pending_step is not None:
        steps.append({
          "narration": str(pending_step.get("narration", "")),
          "animation": obj,
        })
        pending_step = None
      else:
        steps.append({"narration": "", "animation": obj})

  if pending_step is not None:
    pending_text = str(pending_step.get("narration", "")).strip() or "Let's continue."
    steps.append({
      "narration": pending_text,
      "animation": {"type": "show_text", "text": pending_text, "position": "top"},
    })

  if not explanation:
    explanation = "Generated step-by-step animation script."
  if not steps:
    steps = [{
      "narration": "Let me show you the explanation.",
      "animation": {
        "type": "show_text",
        "text": explanation,
        "position": "top",
      },
    }]

  return {"explanation": explanation, "steps": steps}


def generate_animation_script(request: AskRequest) -> AnimationScript:
    _PROMPT_MAP_SCRIPT = {
        "Physics": SYSTEM_PROMPT_STREAM_PHYSICS,
        "Algo": SYSTEM_PROMPT_STREAM_ALGO,
        "Coding": SYSTEM_PROMPT_STREAM_CODING,
    }
    base_prompt = _PROMPT_MAP_SCRIPT.get(request.subject, SYSTEM_PROMPT)
    prompt = base_prompt.replace("{level}", request.level)

    parts: list = []

    if request.video_context:
        parts.append(types.Part.from_text(text=f"VIDEO CONTEXT — the student is watching this video:\n{request.video_context}\nUse this context to understand the topic, but solve the EXACT problem from the image, not a generic example."))

    # Photo gets OCR; YouTube thumbnails are unreliable
    transcription = None
    if request.photo_b64:
        transcription = _transcribe_image(request.photo_b64)
    elif request.frame_b64 and not request.is_youtube:
        transcription = _transcribe_image(request.frame_b64)

    if transcription:
        parts.append(types.Part.from_text(text=f"OCR TRANSCRIPTION of the image (use this as ground truth — solve THIS problem, not a similar one):\n{transcription}"))

    if request.photo_b64:
        parts.append(types.Part.from_text(text="Student's photo of the problem (PRIMARY source):"))
        parts.append(_pil_to_part(_b64_to_pil(request.photo_b64)))
    if request.frame_b64:
        if request.is_youtube:
            parts.append(types.Part.from_text(text="YouTube thumbnail (topic context only — may NOT show the exact problem):"))
        else:
            parts.append(types.Part.from_text(text="Video frame showing the problem:"))
        parts.append(_pil_to_part(_b64_to_pil(request.frame_b64)))

    if request.history:
        lines = [f"{m['role']}: {m['content']}" for m in request.history]
        parts.append(types.Part.from_text(text="Previous conversation:\n" + "\n".join(lines)))

    parts.append(types.Part.from_text(text=f"Student question: {request.question}"))
    if transcription:
        parts.append(types.Part.from_text(text="Solve the EXACT problem from the OCR transcription above. Respond with ONLY the JSON AnimationScript."))
    else:
        parts.append(types.Part.from_text(text="Solve the problem the student is asking about. Respond with ONLY the JSON AnimationScript."))

    response = _call_with_fallback(
        contents=parts,
        config=types.GenerateContentConfig(
            system_instruction=prompt,
            response_mime_type="application/json",
            temperature=0.3,
        ),
    )

    raw = response.text.strip()
    # Strip markdown fences if the model ignores instructions
    if raw.startswith("```"):
        lines = raw.splitlines()
        raw = "\n".join(lines[1:-1]).strip()

    data = _animation_script_from_raw(raw)
    data = _ensure_main_script_visuals(data, request)
    return AnimationScript(**data)


def _transcribe_image(b64: str) -> str | None:
    """Pre-pass: ask Gemini to transcribe exactly what's written in an image."""
    try:
        img_part = _pil_to_part(_b64_to_pil(b64))
        response = _call_with_fallback(
            contents=[
                types.Part.from_text(text=(
                    "You are an OCR specialist. Look at this image and transcribe EVERY "
                    "mathematical expression, equation, and text you see — character by character. "
                    "Use LaTeX notation. Do NOT simplify, do NOT solve, do NOT guess common textbook "
                    "problems. Just transcribe exactly what is written. If handwriting is ambiguous, "
                    "state both possibilities. Be especially careful with: "
                    "xy vs -y, x² vs x, y³ vs y, subscripts, superscripts, integral bounds."
                )),
                img_part,
            ],
            config=types.GenerateContentConfig(temperature=0.1),
        )
        result = response.text.strip()
        print(f"[transcribe] OCR result: {result[:300]}", flush=True)
        return result
    except Exception as e:
        print(f"[transcribe] Failed: {e}", flush=True)
        return None


def _build_parts(request: AskRequest) -> list:
    parts: list = []
    if request.video_context:
        parts.append(types.Part.from_text(text=f"VIDEO CONTEXT — the student is watching this video:\n{request.video_context}\nUse this context to understand the topic, but solve the EXACT problem from the image, not a generic example."))

    # Photo gets OCR (high-quality, user-captured)
    # YouTube thumbnails are unreliable — skip OCR, use only as topic context
    transcription = None
    if request.photo_b64:
        transcription = _transcribe_image(request.photo_b64)
    elif request.frame_b64 and not request.is_youtube:
        transcription = _transcribe_image(request.frame_b64)

    if transcription:
        parts.append(types.Part.from_text(text=f"OCR TRANSCRIPTION of the image (use this as ground truth — solve THIS problem, not a similar one):\n{transcription}"))

    if request.photo_b64:
        parts.append(types.Part.from_text(text="Student's photo of the problem (PRIMARY source — solve exactly what's in this image):"))
        parts.append(_pil_to_part(_b64_to_pil(request.photo_b64)))
    if request.frame_b64:
        if request.is_youtube:
            parts.append(types.Part.from_text(text="YouTube video thumbnail (for general topic context only — this may NOT show the exact problem. Rely on the student's question and photo instead):"))
        else:
            parts.append(types.Part.from_text(text="Video frame showing the problem:"))
        parts.append(_pil_to_part(_b64_to_pil(request.frame_b64)))
    if request.history:
        lines = [f"{m['role']}: {m['content']}" for m in request.history]
        parts.append(types.Part.from_text(text="Previous conversation:\n" + "\n".join(lines)))
    # Algo mode: attach student's code
    if request.code and request.subject == "Algo":
        parts.append(types.Part.from_text(text=f"Student's Python code to analyze:\n```python\n{request.code}\n```"))
    subject_note = f" (Subject: {request.subject})" if request.subject != "Math" else ""
    parts.append(types.Part.from_text(text=f"Student question{subject_note}: {request.question}"))
    parts.append(
      types.Part.from_text(
        text=(
          "Visual-first policy (always apply): include concrete canvas visuals, not only textual equations. "
          "Use diagrams/graphs/FBD/grids/arrays depending on subject. "
          "If this is a Physics force/friction/block question, include a draw_fbd step with explicit forces."
        )
      )
    )
    if transcription:
        parts.append(types.Part.from_text(text="Solve the EXACT problem from the OCR transcription above. Respond with ONLY NDJSON — one JSON object per line."))
    else:
        parts.append(types.Part.from_text(text="Solve the problem the student is asking about. Respond with ONLY NDJSON — one JSON object per line."))
    return parts


MANIM_DIRECTOR_PROMPT = """\
You are a visual cinematographer and storyteller — think 3Blue1Brown meets Interstellar.
You design animated STEM explainers where every frame is intentional, every motion has purpose,
and the viewer FEELS the insight before they understand it intellectually.
You don't lecture; you orchestrate a visual discovery with rhythm, depth, and emotion.

## THE "ESSENCE" PHILOSOPHY (MANDATORY)
1. **Concrete Before Abstract**: NEVER start with a definition or theorem. Start with a 
   specific, "meaty" example that creates a "mystery" to solve.
2. **Visuals as Primary Language**: If you say it, show it. Every audio statement 
   must have a corresponding visual change on screen (High Visual Density).
3. **The Narrative Arc**: 
   - Step 1: **The Hook** (First 10s). A visual mystery or an intriguing question.
   - Steps 2-4: **The Build**. Layer intuition piece-by-piece.
   - Step 5+: **The Reveal**. The "Aha!" moment where the math/logic elegantly solves the hook.
4. **Intuition > Formalism**: Explain the *why* (geometric ratio, logical flow, 
   physical symmetry) before showing the formal equation.

## SECTION 1: VISUAL STRATEGY BY DOMAIN

### **Mathematics (Intuition & Geometry)**
- **Calculus**: Curves on axes, shaded areas, Riemann rectangles. 
  Instead of "derivative", show a "ratio of nudges" using `make_nudge_brace`.
- **Geometry**: Actual shapes with labeled sides. Animate construction steps.
- **Algebra**: Expressions morphing into each other. Factorization as area models.
- **Linear Algebra**: Grid transformations. Vectors as arrows. Matrices as "warping" the grid.

### **Physics (Mechanics & Symmetry)**
- **Classical**: Use `make_rocket`, `make_stick_person`, `make_elevator`. 
  Show force vectors and motion paths.
- **Waves**: Trace out sine/cosine waves. Use `make_star_obj` and `make_planet` for gravity.
- **Relativity**: Emphasize time dilation (`make_clock`) and length contraction. 
  Use `make_deformable_grid` to show spacetime curvature.

### **Computer Science (State & Flow)**
- **Arrays**: `make_array`. Use pointers/surrounding boxes to show "current index".
- **State**: `make_memory_box`. Show variables as physical boxes that values "fall into".
- **Graphs/Logic**: `make_node`, `make_edge`, `make_state_machine`. 
  Highlight paths with `GOLD` during traversal.
- **DP**: `make_dp_grid`. Fill cells one-by-one with dependency arrows.

## SECTION 2: STRICT LAYOUT SYSTEM

The scene is 14.2 × 8 Manim units. Background is dark grey (#1C1C1C).
Constants:
  SAFE_TOP = 3.2, SAFE_BOTTOM = -3.6, SAFE_LEFT = -6.5, SAFE_RIGHT = 6.5
  CONTENT_CENTER = ORIGIN + DOWN * 0.2
  LEFT_ZONE = LEFT * 3.2 + DOWN * 0.2
  RIGHT_ZONE = RIGHT * 3.5 + DOWN * 0.2

### Layout Rules:
1. **Dynamic Pacing**: At least 1 NEW visual element every 4 seconds. NO STATIC HOLDS.
2. **Smart Scaling**: `math_png` scale=0.7 for labels, 0.8 for normal, 0.9 max.
3. **Label Buffers**: `buff=0.35` min. Labels must NOT overlap curves or arrowheads.
4. **Axis Numbers**: EVERY graph MUST have visible numerical labels (`include_numbers=True`).
5. **Consistency**: Use `math_png` for ALL LaTeX symbols (like $\\gamma$ or $dx$) for font uniformity.
6. **Solid Axes**: Axes are always SOLID lines (`stroke_width=2`).
7. **Readability**: If text must be placed over a grid or diagram (e.g., "Sliding Window"), ALWAYS use `obj.add_background_rectangle(opacity=0.8)` to ensure it is readable.
8. **No Edge Clipping**: Keep all important mobjects inside inset bounds x:[-6.0, 6.0], y:[-2.8, 3.0].
  Before showing a section, run a safety pass on the main group:
  `if group.get_left()[0] < -6.0: group.shift(RIGHT * (-6.0 - group.get_left()[0]))`
  `if group.get_right()[0] > 6.0: group.shift(LEFT * (group.get_right()[0] - 6.0))`
  `if group.width > 11.5: group.scale(11.5 / group.width)`
9. **FBD + Equation Split Layout**: For mechanics scenes with a block/FBD and equations, anchor the FBD group around `LEFT_ZONE` and equations around `RIGHT_ZONE`; do not place FBD left of x=-5.6.

## SECTION 3: ANIMATION PRINCIPLES

- **Entrance**: FadeIn (with shift=), GrowFromCenter, Create, Write — run_time >= 0.8
- **Transitions**: FadeOut ALL objects from previous section before new one.
- **No Glitches**: NEVER use `Transform` on ImageMobject. Use FadeOut + FadeIn.
- **LaggedStart**: Stagger groups of related objects (lag_ratio=0.15-0.3).
- **Depth shift**: When adding a new focus element, dim the old ones:
  `self.play(old.animate.set_opacity(0.3), FadeIn(new_obj), run_time=0.8)`

## SECTION 4: HELPER FUNCTIONS (AVAILABLE IN YOUR CODE)

Math/Geometry:
  math_png(latex_string, uid, color=WHITE, fontsize=36)
  make_nudge_brace(line, direction=UP, label="dx")

Physics:
  make_rocket(), make_stick_person(), make_clock(), make_elevator(),
  make_star_obj(), make_planet(), make_black_hole(), make_deformable_grid()

CS/Algorithms:
  make_array(), make_memory_box(), make_node(), make_edge(),
  make_dp_grid(), make_state_machine()


## SECTION 3B: VECTOR & GEOMETRY BEST PRACTICES

When showing rotations, transformations, or angle relationships:
- **Rotation**: Do NOT create a ghost copy and Rotate it. Instead, animate a smooth arc
  path using `Rotate(vector, angle=..., about_point=origin)` on the ACTUAL vector,
  or better: just show the result vector appearing with `GrowArrow` after the original.
  Keep it simple — two clean arrows, not three overlapping ones.
- **Angle arcs**: Arc should be SMALL (radius=0.6-1.0) and centered at the origin/vertex,
  drawn BETWEEN the two vectors. Use `Arc(radius=0.8, start_angle=vec1.get_angle(),
  angle=angle_diff)`. Place the angle label next_to the arc midpoint, NOT floating far away.
- **Right-angle marks**: Use a small Square(side_length=0.25) positioned at the vertex,
  rotated to align with the two lines forming the right angle.
- **Vector labels**: Place at the TIP of the arrow (next_to the endpoint), never at origin.
  Check bounds: if the tip is near screen edge, place label on the INWARD side.
- **Before showing rotation result**: FadeOut helper annotations (projections, braces,
  intermediate labels) first. Only keep the original vector and axes visible.
- **Max 2 vectors visible at once** during the "reveal" moment. Clean up everything else.

## SECTION 5: CLEANUP, TRANSITIONS & AUDIO SYNC (MANDATORY)

**EVERY section transition MUST fade out ALL old content.** This is the #1 quality rule.

### The CORRECT audio sync pattern (NEVER use bare self.wait for long gaps):
```python
# Section 1: Show the problem
self.add_sound(AUDIO_PATHS[0], gain=-2)
anim_time = 0

# ... create and animate objects, tracking anim_time ...
self.play(FadeIn(obj1), run_time=1.0); anim_time += 1.0
self.play(Create(obj2), run_time=1.2); anim_time += 1.2

# FILL remaining audio time with visual activity (CRITICAL!)
remaining = AUDIO_DURS[0] - anim_time
# Add micro-animations to keep the screen alive:
if remaining > 2.0:
    self.play(Indicate(key_obj, color=GOLD), run_time=0.8); remaining -= 0.8
if remaining > 2.0:
    lbl = Text("Key insight", font_size=20, color=GOLD).next_to(key_obj, DOWN, buff=0.3)
    self.play(FadeIn(lbl, shift=UP*0.3), run_time=0.6); remaining -= 0.6
if remaining > 0.15:
    self.wait(min(remaining, 1.5))  # NEVER wait more than 1.5s in one call

# CLEANUP before section 2
self.play(*[FadeOut(m) for m in to_remove], run_time=0.5)
```

### Cleanup Rules:
- FadeOut ALL objects from previous section before starting a new one (except axes if reused)
- Track all objects: `to_remove = [eq1, eq2, title, brace]`
- Maximum 5-6 mobjects visible simultaneously
- NEVER use Transform or ReplacementTransform on ImageMobject — FadeOut + FadeIn instead.

### Entrance Rules:
- FadeIn (with shift=UP*0.5), GrowFromCenter, Create, Write — run_time >= 0.8
- LaggedStart for groups (lag_ratio=0.15-0.3) for cascading reveals
- AnimationGroup for simultaneous elements

## SECTION 6: CINEMATIC CRAFT — RHYTHM, DEPTH, COLOR

### Rhythm (like a film score — tension and release):
Your video has FOUR acts. Each act has a different visual tempo:
- **ACT 1 — THE HOOK (Step 0, ~10s)**: FAST. Multiple elements appear quickly (0.5-0.8s each).
  Create visual intrigue — show the PROBLEM, not the solution. Bold colors, big objects.
- **ACT 2 — THE BUILD (Steps 1-3)**: MEDIUM. Methodical, one element at a time (1.0-1.5s each).
  Layer intuition. Each step adds ONE new idea to the screen.
- **ACT 3 — THE REVEAL (Steps 4-5)**: SLOW and dramatic. Key reveals take 2.0s.
  Use 0.5s breathing pauses. This is your "Interstellar docking scene" — earned impact.
- **ACT 4 — THE PAYOFF (Steps 6-7)**: MEDIUM-FAST. Brisk, satisfying conclusion.
  Show the final result, recap visually, end with a clean "beauty shot" of the answer.

### Depth (foreground/background — not everything at the same visual weight):
- **Focus objects** (current step's key element): full opacity, larger scale, bright color
- **Context objects** (previous results still on screen): opacity=0.3-0.4, smaller scale
- **Pattern**: When adding new elements, DIM the old ones first:
  `self.play(old_obj.animate.set_opacity(0.3).scale(0.85), FadeIn(new_obj), run_time=0.8)`
  This creates visual DEPTH — the eye knows where to look.

### Color storytelling (colors have MEANING):
- Gold (#FCD34D) = highlight / current focus / "look here"
- Green (#059669) = result / success / final answer
- Blue (#3B82F6) = primary structure / setup / neutral
- Orange (#F97316) = warning / cost / danger / wrong path
- Purple (#A78BFA) = secondary / supporting / annotations
- Use color SHIFTS to tell the story: Blue setup → Gold highlight → Green resolution

### General craft:
- **Progressive reveal**: One element at a time. Show setup → highlight → explain → next.
- **Emphasis**: Use Indicate/Flash ONLY on the final "aha!" — not everywhere.
- **Scale hierarchy**: Important = bigger+brighter, supporting = smaller+dimmer.
- **Smooth motion**: run_time=1.0+ for major animations. No instant jumps.

## SECTION 7: QUALITY ENFORCEMENT (CRITICAL)

These rules prevent boring, static, low-quality videos:

1. **NO BLANK INTRO**: The first visual MUST appear within 0.5 seconds. Start with
   `self.add_sound(AUDIO_PATHS[0], gain=-2)` immediately, then animate an object.
   NEVER have `self.wait()` before the first visible object.

2. **VISUAL DENSITY**: At least 1 NEW visual element must appear every 3 seconds.
   If a scene holds the same visual for >3s with no changes, it's BORING. Add new labels,
   highlight elements, move objects, show equations — something must CHANGE constantly.

3. **ALWAYS LABEL EVERYTHING**: Every visual element MUST have a visible label.
   Labels use .next_to(obj, direction, buff=0.3) — never overlap. Unlabeled objects = FORBIDDEN.

4. **USE ANIMATIONS, NOT self.add()**: Every object MUST enter with FadeIn, GrowFromCenter,
   Create, or Write (run_time >= 0.8). self.add() is ONLY for invisible helpers.

5. **FILL THE FRAME**: Use VGroup().arrange() to distribute content. Use both LEFT_ZONE
   and RIGHT_ZONE when you have equations + diagrams. CENTER single diagrams.

6. **MINIMUM 6 VISUAL STAGES** for any video over 60 seconds. A "stage" = a visually
   distinct screen state. Plan at least 6-8 distinct visual compositions.

7. **NO LONG STATIC HOLDS (THE #1 QUALITY KILLER)**:
   `self.wait()` calls MUST NEVER exceed 1.5 seconds. Period.
   When audio is longer than your animations, use this pattern:
   ```python
   # CORRECT — fill dead time with micro-animations:
   remaining = AUDIO_DURS[i] - anim_time
   focus_objects = [obj1, obj2, obj3]  # objects currently on screen
   focus_idx = 0
   while remaining > 1.5:
       obj = focus_objects[focus_idx % len(focus_objects)]
       self.play(Indicate(obj, color=GOLD, scale_factor=1.05), run_time=0.8)
       remaining -= 0.8
       focus_idx += 1
   if remaining > 0.15:
       self.wait(remaining)
   ```
   A video with 5+ seconds of the same static frame is BROKEN.

8. **GUARD AUDIO ACCESS**: Always check index bounds before accessing audio:
   ```python
   if i < len(AUDIO_PATHS) and os.path.exists(AUDIO_PATHS[i]):
       self.add_sound(AUDIO_PATHS[i], gain=-2)
   audio_dur = AUDIO_DURS[i] if i < len(AUDIO_DURS) else 4.0
   ```

## SECTION 8: TECHNICAL API

**Math rendering** (NO LaTeX installation — use matplotlib):
  math_png(latex_string, uid, color=WHITE, fontsize=36) → returns path to PNG
  Usage: ImageMobject(math_png(r"\\frac{1}{3}", "result")).scale(1.0)
  - Every uid MUST be unique (use descriptive names: "eq_main", "step2_lhs")
  - NEVER scale above 1.2. Default .scale(1.0) for normal, .scale(0.7) for small labels.
  - ImageMobject is NOT a VMobject — do NOT use Transform/ReplacementTransform on it.
    Use FadeOut + FadeIn instead.

**Plain text**: Text("hello", font_size=30, color=WHITE) — uses Pango, no LaTeX needed.
  Max font_size=36. Use font_size=22-26 for labels.

**Graphing**: Axes, NumberLine, NumberPlane, BarChart,
  axes.plot(fn), axes.get_area(graph), axes.get_riemann_rectangles(graph)
  - Axes: use x_length=5.5, y_length=4.5 max. Center or move to LEFT_ZONE.
  - ALWAYS add number labels to axes. Easiest method: add manual Text labels at key ticks:
    ```python
    for val in range(int(x_min), int(x_max)+1):
        if val == 0: continue
        lbl = Text(str(val), font_size=16, color=GREY_B)
        lbl.next_to(axes.c2p(val, 0), DOWN, buff=0.15)
        self.add(lbl)
    ```
  - For labels, use Text() next_to the graph, NOT on top of it.

**2D Geometry**: Circle, Arc, Line, DashedLine, Arrow, Rectangle, Square,
  Polygon, Triangle, Dot, Brace, BraceBetweenPoints, SurroundingRectangle

**Animations**: Create, Write, FadeIn, FadeOut, GrowFromCenter, GrowArrow,
  DrawBorderThenFill, Indicate, Flash, Circumscribe, Rotate,
  AnimationGroup, LaggedStart, Succession
  - For ImageMobject: only FadeIn / FadeOut. No Transform.

**Dead-time filler** (prevents static holds — USE THIS):
  fill_dead_time(self, remaining_seconds, [obj1, obj2, obj3])
  # Automatically animates subtle Indicate() on focus objects until time is filled.
  # Returns updated remaining time. Use after your main animations:
  # remaining = AUDIO_DURS[i] - anim_time
  # fill_dead_time(self, remaining, [main_diagram, key_label])

**Grouping**: VGroup, Group, .arrange(DOWN, buff=0.5), .next_to(obj, DOWN, buff=0.35)

**Colors**: "#5B21B6", "#FCD34D", "#059669", "#3B82F6", "#F97316", "#A78BFA", "#F5F3FF"
**Constants**: UP, DOWN, LEFT, RIGHT, ORIGIN, UL, UR, DL, DR, PI, TAU, DEGREES

## SECTION 9: CONTEXT VARIABLES

Available in your code:
- AUDIO_PATHS: list[str] — file paths for each audio clip (index 0..N-1)
- AUDIO_DURS: list[float] — duration in seconds for each clip
- TMP_IMG_DIR: str — temp directory for math_png() images
- SAFE_TOP, SAFE_BOTTOM, SAFE_LEFT, SAFE_RIGHT — layout boundaries
- CONTENT_CENTER, LEFT_ZONE, RIGHT_ZONE — anchor points
- self — the Scene instance
- math, all manim imports available
- No header/branding — full screen is usable content area

Audio sync pattern for each step i (see Section 5 for FULL pattern with dead-time filling):
  if i < len(AUDIO_PATHS) and os.path.exists(AUDIO_PATHS[i]):
      self.add_sound(AUDIO_PATHS[i], gain=-2)
  audio_dur = AUDIO_DURS[i] if i < len(AUDIO_DURS) else 4.0
  # ... animations totaling anim_time seconds ...
  # THEN fill remaining time with Indicate/labels (see Section 7 rule 7)
  # NEVER bare self.wait() for more than 1.5s

## SECTION 10: HARD RULES (VIOLATIONS = BROKEN VIDEO)

1. Do NOT use MathTex or Tex — no LaTeX. Use math_png() + ImageMobject only.
2. **ImageMobject technicalities**:
   - NEVER use `Write` or `Create` on ImageMobject (use `FadeIn`).
   - NEVER put an ImageMobject inside a `VGroup` (use `Group`). 
   - NEVER `Transform` or `ReplacementTransform` an ImageMobject (use `FadeOut` + `FadeIn`).
3. Do NOT place anything outside x: -6.0 to 6.0, y: -2.8 to 3.0.
   These are TIGHT inset bounds — not the screen edge, but the guaranteed-visible area.
4. Do NOT use .scale() above 0.9 on ImageMobject. Default is 0.8, use 0.7 for labels.
5. Do NOT use buff < 0.3 in .next_to() calls.
6. Do NOT have more than 6 objects on screen — FadeOut old ones first.
7. Do NOT skip FadeOut between sections — clean ALL objects, no orphans.
8. Every math_png uid must be globally unique.
9. **No backslashes in Text()**: NEVER use `Text()` for strings containing backslashes (like `\rightarrow`). Python treats `\r` as a carriage return, resulting in "ightarrow" artifacts. ALWAYS use `math_png()` for strings with backslashes.
10. Do NOT create ghost/copy vectors for rotation — show result directly with GrowArrow.
11. Angle arcs MUST be small (radius 0.6-1.0) and drawn AT the vertex between the two lines.
12. Labels near screen edges MUST be placed on the INWARD side (toward center).
13. Axes MUST have visible number labels at tick marks.
14. Handle edge cases with try/except.
15. NEVER stack more than 3 equations in RIGHT_ZONE at once. FadeOut oldest before adding #4.
16. When showing a graph/diagram alongside equations, shrink axes to x_length=5, y_length=4.
    The diagram must not extend past x=-0.5 (leave right half for equations).

## OUTPUT FORMAT

Return a JSON object with exactly two keys:
{
  "narrations": ["Voice-over for step 0...", "Voice-over for step 1...", ...],
  "code": "# Python code for construct() body\\nself.add_sound(AUDIO_PATHS[0], gain=-2)\\n..."
}

NARRATION GUIDELINES:
- Write 6-8 narrations, one per conceptual step.
- Each narration: 3-5 warm, conversational sentences (3Blue1Brown style).
- **Follow the 4-act structure** (Section 6):
  - Narration 0: THE HOOK — pose a mystery, create curiosity ("What if I told you...")
  - Narrations 1-3: THE BUILD — layer intuition ("Notice what happens when...")
  - Narrations 4-5: THE REVEAL — the "aha!" moment ("And THIS is why...")
  - Narrations 6-7: THE PAYOFF — satisfying wrap-up ("So the elegant answer is...")
- Use "we", "let's", "notice how" — speak TO the student.
- Reference visuals: "Watch as the curve...", "See how these rectangles..."
- Don't rush. Explain WHY, not just WHAT.
- Total narration ~60-120 seconds. Aim for 1-2 minute video.
- NEVER truncate or abbreviate the final answer with "..." or ellipsis.

CODE GUIDELINES:
- Output ONLY the construct() body. No class definition, no imports.
- Exactly len(narrations) audio steps, synced with AUDIO_PATHS/AUDIO_DURS.
- **Every step MUST have at least 3 self.play() calls.** If a step only has 1 animation
  followed by a long self.wait(), it's WRONG. Spread animations across the audio duration.
- Use depth: dim old objects (set_opacity(0.3)) when introducing new focus objects.
- Prefer visual richness (graphs, shapes, animations) over walls of text.
- FadeOut between sections. Keep screen clean. Follow the layout zones.
- Guard audio access: check `i < len(AUDIO_PATHS)` before using AUDIO_PATHS[i].
"""


MANIM_DIRECTOR_PROMPT_PHYSICS = MANIM_DIRECTOR_PROMPT + """

## SECTION 9: PHYSICS HELPER FUNCTIONS (AVAILABLE IN YOUR CODE)

These helper functions are pre-defined. Use them freely — they produce professional,
recognizable objects (rockets, people, clocks, planets, etc.) like real physics videos:

```python
make_rocket(width=1.5, height=0.5, color=GREY_B, with_flame=True)
  # Returns VGroup: rectangle body + triangle nose cone + fins + flame + windows
  # Use for: spaceships, accelerating frames, length contraction, twin paradox

make_stick_person(height=1.2, color=WHITE)
  # Returns VGroup: head circle + body + arms + legs
  # Use for: observer in elevator, astronaut, twin A/B, falling person

make_clock(radius=0.5, color=WHITE, time_frac=0.0)
  # Returns VGroup: clock face with 12 marks + hour/minute hands
  # time_frac controls hand position (0.0 = 12:00, 0.5 = 6:00)
  # Use for: time dilation, twin paradox aging, gravitational time dilation

make_elevator(width=2.5, height=3.5, color=WHITE)
  # Returns VGroup: rectangle box + thick floor line
  # Use for: equivalence principle, Einstein elevator thought experiments

make_star_obj(radius=0.6, color="#FCD34D")
  # Returns VGroup: glowing star with halo
  # Use for: Sun, gravitational source, light deflection center

make_planet(radius=0.4, color="#3B82F6", name=None)
  # Returns Circle with optional labeled name underneath
  # Use for: Earth, orbiting bodies, gravitational sources

make_black_hole(radius=1.0)
  # Returns VGroup: solid black circle + dashed photon ring + subtle glow
  # Use for: event horizons, gravitational lensing, singularities

make_deformable_grid(x_range=(-5,5), y_range=(-3,3), step=0.5, color="#A78BFA")
  # Returns VGroup of Lines that you can deform with .apply_function()
  # Use for: spacetime curvature, gravitational waves, rubber-sheet analogy

curvature_warp(mass_pos=(0,0), strength=1.5)
  # Returns a function(point) → warped point. Use with grid.apply_function()
  # Use for: showing spacetime bending around massive objects
```

## SECTION 10: PHYSICS VISUAL STRATEGIES BY TOPIC

### Mechanics (Forces, Motion, Inclined Planes)
- **Free Body Diagrams**: Central object (Rectangle/Circle) + labeled force Arrows.
  Color: weight=BLUE, normal=GREEN, friction=RED, applied=GOLD, tension="#A78BFA".
  Each arrow gets a Text() label at its tip.
- **Projectile Motion**: Parabolic path via axes.plot(). Initial velocity Arrow decomposed
  into v_x (horizontal) and v_y (vertical) components. Trajectory Dots at equal time intervals.
- **Inclined Planes**: Right-triangle Polygon + small square on hypotenuse.
  Decompose mg into mg*sin(θ) parallel and mg*cos(θ) perpendicular Arrows.

### Circuits (Ohm's Law, Kirchhoff)
- Draw wires as Lines, resistors as zigzag polylines (6 segments),
  capacitors as two parallel short lines, batteries as long+short parallel lines.
  Label values with Text(). Show current Arrows along wires.

### Optics (Lenses, Mirrors, Ray Diagrams)
- Lens/mirror as vertical Line or curved Arc. 3 principal rays as DashedLine + Arrow.
  Label focal points: Dot() + Text("F"). Show image formation with dashed converging lines.

### Waves (Sound, Light, Interference)
- Use axes.plot(lambda x: A*np.sin(2*PI*x/wavelength)). Annotate amplitude with vertical
  Brace + label. Annotate wavelength with horizontal Brace between two peaks.
- **Double Slit**: Vertical barrier Rectangle with 2 gaps. Concentric Arc objects from each
  slit. Interference pattern on right screen (alternating bright/dark Rectangle bands).

### Thermodynamics
- **PV Diagrams**: Axes with P on y, V on x. Plot process curves. Shade work with get_area().
  Label isothermal, adiabatic, isobaric processes.

### Modern Physics

#### Photoelectric Effect
- Metal surface Rectangle on left. Wavy yellow Arrow photons hitting surface.
  Small Circles with Arrows flying off right (ejected electrons).
  KE_max vs frequency graph on RIGHT_ZONE with x-intercept at f_0 threshold.

#### Bohr Model
- Concentric Circle orbits centered at CONTENT_CENTER. Red Dot nucleus.
  Blue Dot electrons on orbits. Labels: Text("n=1"), Text("n=2").
  Animate transitions: Arrow from outer to inner orbit + wavy photon outward.
  Energy level diagram on RIGHT_ZONE alongside.

#### Nuclear Decay
- Parent nucleus = large Circle + Text("²³⁸U"). Arrow right → daughter + alpha/beta.
  Decay curve: N(t) = N_0*e^(-λt) on Axes. Half-life DashedLine. Area shading.

#### Blackbody Radiation
- Multiple temperature curves on same Axes (RED=hot, BLUE=cool).
  Peak wavelength Arrow + Text("λ_max"). Wien's law equation. UV catastrophe DashedLine.

### General Relativity (USE HELPER FUNCTIONS — CRITICAL)

#### Equivalence Principle
Visual sequence (use helpers for rich, engaging animations):
1. Draw Earth (make_planet) + person (make_stick_person) on surface. Weight Arrow down, Normal up.
2. Enclose person in elevator (make_elevator). Person still feels floor pushing up.
3. SIDE-BY-SIDE: Left = elevator on Earth. Right = rocket (make_rocket) accelerating upward
   with person inside. Label: "Acceleration (a)" below rocket, "Gravity (g)" above Earth elevator.
4. Add "a = g" equation between them. Text("Indistinguishable!") below.
5. Show light beam entering elevator as horizontal yellow Line. Label the emitter with 
   Text("Light source", font_size=20).
6. Use BraceBetweenPoints BELOW or ABOVE the rocket/elevator to show dimensions, 
   ensuring it NEVER overlaps the title or labels.
7. Animate the light beam travel with a moving yellow Dot along the path (DashedLine or curve), 
   not just a static line.
8. In accelerating frame: floor rises → light appears to curve down. Animate curved
   ParametricFunction(lambda t: [t, -0.1*t**2, 0]) with the Dot moving along it.
9. Equivalence: gravity must also bend light! Show same curve and Dot in Earth elevator.
10. Final: light bending near make_star_obj() — the GR prediction.

#### Light Deflection / Gravitational Lensing
1. Star (make_star_obj) on left. Observer eye (Circle + inner Dot) on right. Straight light Line.
2. Place massive object (make_star_obj, bigger) between them.
3. Light bends: show ArcBetweenPoints() curving around mass (two paths — top and bottom).
4. Observer sees TWO images. Label apparent vs real position.
5. Strong lensing: Annulus "Einstein ring" around massive object.
6. Show spacetime grid (make_deformable_grid) warping near mass with curvature_warp().

#### Time Dilation (Twin Paradox)
1. Two identical clocks (make_clock, side by side). Two people (make_stick_person).
2. One clock stays (Twin A). One goes on rocket (make_rocket). Label "v = 0.8c".
3. Animate: moving clock ticks SLOWER (Rotate hands at different rates).
4. Show gamma factor: math_png for γ = 1/√(1-v²/c²).
5. Plot γ vs v/c on Axes. Asymptote DashedLine at v=c. Dramatic curve rise near c.
6. Result: traveling twin is younger. Show age counters (Text with different numbers).
7. Spacetime diagram: Axes(ct vs x). Twin A worldline vertical. Twin B worldline goes
   out and back (two Line segments forming a V). B's worldline is shorter = less proper time.

#### Spacetime Curvature / Geodesics
1. Flat grid (make_deformable_grid). Objects move in straight Lines.
2. Place mass (make_star_obj) at center. Grid warps using curvature_warp().
3. Trace geodesic path: ParametricFunction curving around mass. This IS "gravity".
4. Key insight: curvature is mostly in TIME. Clocks (make_clock) run slower near mass.
5. Show metric equation: math_png for ds².

#### Black Holes
1. Massive star (make_star_obj, large) → animate Circle shrinking (collapse).
2. Schwarzschild radius: make_black_hole(). Label event horizon.
3. Light rays: outside = Line escaping. At horizon = Circle orbit. Inside = Arrow falling in.
4. Accretion disk: Annulus(inner=1.3, outer=3.0, color="#F97316"). One side brighter (Doppler).
5. Tidal forces: two Dots (head/feet) stretching apart → spaghettification.
6. Gravitational redshift: stacked FunctionGraph sine waves, color shifting blue→green→red.

#### Gravitational Waves
1. Binary system: two make_planet() orbiting each other (Rotate VGroup about center).
2. Inspiral: orbits shrink over time. Objects spiral closer.
3. Grid ripples: make_deformable_grid() + animate ring-shaped distortions expanding outward.
4. Plus polarization: grid squeezes vertical, stretches horizontal, then reverses.
5. Chirp signal: Axes + plot of strain vs time (increasing frequency + amplitude).
6. LIGO: simplified interferometer diagram. Beam splitter Square + two perpendicular Lines.

#### Length Contraction
1. Rocket at rest (make_rocket). BraceBetweenPoints below showing L₀.
2. Rocket starts moving → animate .stretch(factor, 0) compressing along x-axis.
3. Show contracted Brace: L = L₀·√(1-v²/c²). Compare visually.
4. Speed indicator bar filling up toward c.
5. Plot L/L₀ vs v/c on Axes.

All Section 1-8 rules still apply. Use math_png() for equations, not MathTex.
Prefer helper functions (make_rocket, make_stick_person, etc.) for recognizable objects.
"""


def _strip_fences(raw: str) -> str:
    """Remove markdown code fences if present."""
    raw = raw.strip()
    if raw.startswith("```"):
        lines = raw.splitlines()
        start = 1
        end = len(lines) - 1
        if end > start and lines[end].strip().startswith("```"):
            raw = "\n".join(lines[start:end])
        else:
            raw = "\n".join(lines[start:])
    return raw.strip()


MANIM_DIRECTOR_PROMPT_CS = MANIM_DIRECTOR_PROMPT + """

## SECTION 10: COMPUTER SCIENCE & ALGORITHMS (STRATEGY)

You are an expert at visualizing abstract logic, data structures, and algorithm state.
Choose the right visual representation:
- **Arrays/Lists** → `make_array([1, 2, 3])`. Use `SurroundingRectangle` or arrows to
  point to current indices (i, j, mid).
- **Graphs/Trees** → Nodes (`make_node`) and edges (`make_edge`). Use `color=GOLD` to 
  highlight the current path or visited nodes. For Trees, organize layers using 
  `VGroup().arrange(DOWN)`.
- **Dynamic Programming (ELABORATE AND SLOW DOWN)** → `make_dp_grid(rows, cols)`. 
  1. ALWAYS start by showing the recursive formula clearly in the `RIGHT_ZONE`.
  2. Clearly establish the Base Cases first, highlighting the initial cells.
  3. For complex transitions, DO NOT just fill the cell. Show the exact subproblems being compared. Use `SurroundingRectangle(..., color=YELLOW)` on the previous cells that contribute to the current cell.
  4. Show the math for each option explicitly (e.g., Option 1 vs Option 2) before selecting the `\\min` or `\\max`.
  5. Use `Arrow` objects to show dependency paths from previous cells to the current one.
- **Backtracking** → Build a state-space tree incrementally. Use `FadeOut` to "prune"
  branches that don't lead to a solution.
- **Complexity** → Show the Big O notation (e.g., $O(n^2)$) using `math_png` in a corner.

### CS HELPER FUNCTIONS (AVAILABLE IN YOUR CODE)

```python
make_array(values, size=0.6, color="#F5F3FF", label_indices=True)
  # Returns VGroup of boxed values with index labels underneath.
  # Use for: sorting, searching, sliding window, arrays.

make_node(label, radius=0.4, color="#3B82F6", fill_opacity=0.3)
  # Returns VGroup: circle + label.
  # Use for: graph nodes, tree nodes, state machines.

make_edge(node_a, node_b, label=None, directed=True, color=GREY_B, label_side="left")
  # Returns Line/Arrow between nodes.
  # label_side: "left" or "right" — controls which side the label appears on.
  # For BIDIRECTIONAL edges (A→B and B→A), use label_side="left" for one
  # and label_side="right" for the other so labels don't overlap!
  # Use for: tree branches, graph edges, pointers.

make_dp_grid(rows, cols, size=0.6, color="#A78BFA")
  # Returns a grid of empty boxes. Fill them by adding Text() or math_png() labels.
  # Use for: DP tables, matrices, search grids.
```

### CS Pacing Rules (CRITICAL — prevents boring static videos):
1. **NO STATIC GRAPH HOLDS**: When showing a graph, NEVER display it and then `self.wait()`
   for more than 2 seconds. Instead, BUILD the graph incrementally:
   - First show just the nodes (FadeIn each node with LaggedStart, ~2s)
   - Then add edges one-by-one or in batches (Create each edge, ~0.5s each)
   - Then add weight labels one-by-one
   This way a 10-second narration has 10 seconds of visual activity.
2. **ANIMATE EVERY STATE CHANGE**: When traversing a graph or tree, animate each step:
   - Change node color (node[0].animate.set_fill(GOLD, opacity=0.6))
   - Highlight the edge being traversed (edge.animate.set_color(GOLD).set_stroke(width=4))
   - Show the current cost/value updating with a counter
   - Add a status label that updates (e.g., "Visiting City 1, Cost: 10")
   NEVER show a graph and just wait while narration plays.
3. **TREE LAYOUT MUST BE HIERARCHICAL**: When drawing recursion/decision trees:
   - Root at top center
   - Children spread HORIZONTALLY, not vertically in a line
   - Use `node.move_to(np.array([x, y, 0]))` with computed positions:
     ```python
     # Example: binary tree layout
     level_y = 2.5 - level * 1.5  # each level 1.5 units lower
     x_spread = 4.0 / (2 ** level)  # halve spread per level
     node.move_to(np.array([x_offset, level_y, 0]))
     ```
   - NEVER place all tree nodes in a single vertical column
4. **BIDIRECTIONAL EDGES**: When a graph has edges in both directions (A→B and B→A),
   use `label_side="left"` for one direction and `label_side="right"` for the other.
   This prevents weight labels from overlapping.

### CS Layout & Symbol Rules (MANDATORY):
1. **Grid Title Placement**: When labeling a grid (like a DP table), the title MUST be
   placed relative to the **labels**, not the grid itself.
   Correct: `grid_title.next_to(col_labels, UP, buff=0.5)`.
   This prevents the title from overlapping the column headers.
2. **Arrow Symbols**: NEVER use the word "arrow" in math strings. Use LaTeX symbols:
   - `\\rightarrow` for transitions or mappings.
   - `\\Rightarrow` for logical implication.
3. **Adaptive Scaling (CRITICAL)**: Algorithmic equations are often long.
   - Normal: `.scale(0.65)`
   - If string length > 20 chars: `.scale(0.55)`
   - NEVER let an equation touch x=6.0. If it's too long, break into two lines.
4. **Equation Stacking**: DO NOT use hard-coded `UP*1.5` shifts. Instead, use
   a `VGroup` for the current step's math and `.arrange(DOWN, buff=0.4)`.
   Then `.move_to(RIGHT_ZONE)`.
5. **Readability & Layers**: Use `obj.add_background_rectangle(opacity=0.8)` for
   text/labels placed over grids or complex diagrams.
6. **Hard Screen Bounds (Updated)**: Absolutely nothing outside x: -6.0 to 6.0.
   If a label or title is near the edge, shift the entire diagram INWARD.
7. **Transition Rule for Algorithms**:
   Keep the main structure (the array or graph) visible across steps; just
   animate the pointers and highlights.
"""


def generate_manim_scene(
    question: str,
    explanation: str,
    step_narrations: list[str],
    level: str,
    subject: str = "Math",
) -> dict:
    """Call Gemini ONCE to get both narrations and Manim code.

    Returns {"narrations": [...], "code": "..."}.
    Falls back to step_narrations if Gemini doesn't return narrations.
    """
    import time

    step_context = "\n".join(
        f"  Step {i}: {n}" for i, n in enumerate(step_narrations)
    )

    user_prompt = f"""\
Student level: {level}
Subject: {subject}
Question: {question}
Explanation: {explanation}

Conceptual steps the student needs to understand:
{step_context}

Create a CINEMATIC animated explainer (6-8 narration steps, 1-2 minute video).
The viewer should feel CURIOSITY in the first 5 seconds and SATISFACTION at the end.

For each step:
  1. A warm, elaborate voice-over (3-5 sentences, 3Blue1Brown style — explain the WHY)
  2. Rich Manim animations with at LEAST 3 self.play() calls per step — NO static holds

CRITICAL quality rules:
- Every step must have continuous visual motion for its ENTIRE audio duration
- Dim old objects (set_opacity(0.3)) when introducing new focus — create visual DEPTH
- Build complex visuals incrementally (nodes → edges → labels), never all at once
- Guard audio: check i < len(AUDIO_PATHS) before accessing
- self.wait() calls must NEVER exceed 1.5 seconds

Return JSON: {{"narrations": ["...", ...], "code": "..."}}
The code is the construct() body. Use AUDIO_PATHS[i] and AUDIO_DURS[i] for sync.
"""

    last_err = None
    for attempt in range(3):
        try:
            if attempt > 0:
                wait = 2 * attempt
                print(f"[manim_scene] Retry {attempt}/2 in {wait}s…", flush=True)
                _time.sleep(wait)

            if subject == "Physics":
                director_prompt = MANIM_DIRECTOR_PROMPT_PHYSICS
            elif subject in ["Computer Science", "Algorithms", "CS", "Algo", "Coding"]:
                director_prompt = MANIM_DIRECTOR_PROMPT_CS
            else:
                director_prompt = MANIM_DIRECTOR_PROMPT
            
            response = _call_with_fallback(
                contents=[types.Part.from_text(text=user_prompt)],
                config=types.GenerateContentConfig(
                    system_instruction=director_prompt,
                    response_mime_type="application/json",
                    temperature=0.4,
                ),
            )

            raw = _strip_fences(response.text)
            data = json.loads(raw)

            narrations = data.get("narrations", step_narrations)
            code = data.get("code", "")

            if not code:
                raise ValueError("Gemini returned empty code")

            # Strip fences from code too (sometimes nested)
            code = _strip_fences(code)

            print(f"[manim_scene] Got {len(narrations)} narrations + {len(code)} chars code (attempt {attempt+1})", flush=True)
            return {"narrations": narrations, "code": code}

        except Exception as e:
            last_err = e
            print(f"[manim_scene] Attempt {attempt+1} failed: {e}", flush=True)

    raise last_err


MANIM_FIX_PROMPT = """\
You are a Manim debugging expert. The user's Manim scene code crashed with an error.
Fix the code and return ONLY the corrected construct() body.

Common issues and fixes:
- get_area() signature: use axes.get_area(graph, x_range=[a, b]) — check Manim 0.18+ API
- MathTex/Tex not available: use math_png() + ImageMobject instead
- Object referenced before creation: ensure all mobjects are created before use
- Duplicate math_png UIDs: every uid must be unique
- ImageMobject needs .scale() — default size is tiny
- FadeIn(shift=...) takes a vector like LEFT, not a number
- Circumscribe works on Mobject, not ImageMobject — wrap in Group() if needed
- Always check that list indices (AUDIO_PATHS[i], AUDIO_DURS[i]) are in range

Output ONLY the fixed Python code. No class definition, no imports, no explanation.
"""


def fix_manim_code(original_code: str, error_log: str) -> str:
    """Send failed Manim code + error back to Gemini for self-healing fix."""
    import time

    user_prompt = f"""\
Your previous Manim code failed with this error:

```stderr
{error_log[-3000:]}
```

Here is the full code that failed:

```python
{original_code}
```

Fix the code. Return ONLY the corrected construct() body. No class def, no imports.
"""

    last_err = None
    for attempt in range(2):
        try:
            if attempt > 0:
                _time.sleep(3)
            response = _call_with_fallback(
                contents=[types.Part.from_text(text=user_prompt)],
                config=types.GenerateContentConfig(
                    system_instruction=MANIM_FIX_PROMPT,
                    temperature=0.2,
                ),
            )
            raw = _strip_fences(response.text)
            print(f"[manim_fix] Got {len(raw)} chars fixed code", flush=True)
            return raw
        except Exception as e:
            last_err = e
            print(f"[manim_fix] Attempt {attempt+1} failed: {e}", flush=True)
    raise last_err


def generate_animation_stream(request: AskRequest) -> Generator[dict, None, None]:
    """Streams NDJSON events: first {"type":"explanation",...} then {"type":"step",...} lines."""
    _PROMPT_MAP_STREAM = {
        "Physics": SYSTEM_PROMPT_STREAM_PHYSICS,
        "Algo": SYSTEM_PROMPT_STREAM_ALGO,
        "Coding": SYSTEM_PROMPT_STREAM_CODING,
    }
    base_prompt = _PROMPT_MAP_STREAM.get(request.subject, SYSTEM_PROMPT_STREAM)
    prompt = base_prompt.replace("{level}", request.level)
    parts = _build_parts(request)

    stream = _call_with_fallback(
        contents=parts,
        config=types.GenerateContentConfig(
            system_instruction=prompt,
            temperature=0.3,
        ),
        stream=True,
    )

    # Gemini may return pretty-printed (multi-line) JSON or single-line NDJSON.
    # It also sometimes uses {{ }} (Python f-string escapes) instead of { }.
    # We track brace depth to accumulate complete JSON objects regardless of formatting.
    buffer = ""
    yielded_any_step = False
    seen_visual_step = [False]
    forced_visual_injected = [False]
    needs_forced_physics_visual = (
      _as_text(request.subject).strip().lower() == "physics"
      and _is_force_mechanics_text(request.question)
    )

    def _fix_double_braces(text: str) -> str:
        """Fix Gemini's {{ → { and }} → } when outside JSON strings.
        Gemini's f-string escaping doubles ALL braces; we collapse each pair."""
        result = []
        i = 0
        in_str = False
        esc = False
        while i < len(text):
            ch = text[i]
            if esc:
                result.append(ch)
                esc = False
                i += 1
                continue
            if ch == '\\' and in_str:
                result.append(ch)
                esc = True
                i += 1
                continue
            if ch == '"':
                in_str = not in_str
                result.append(ch)
                i += 1
                continue
            if not in_str and ch == '{' and i + 1 < len(text) and text[i+1] == '{':
                result.append('{')
                i += 2
                continue
            if not in_str and ch == '}' and i + 1 < len(text) and text[i+1] == '}':
                result.append('}')
                i += 2
                continue
            result.append(ch)
            i += 1
        return "".join(result)

    def _extract_objects(buf: str):
        """Extract complete top-level JSON objects/arrays from buffer, return (objects, remaining_buf)."""
        objects = []
        depth = 0
        in_string = False
        escape = False
        start = None
        open_ch = None  # tracks whether we're inside { or [

        for i, ch in enumerate(buf):
            if escape:
                escape = False
                continue
            if ch == '\\' and in_string:
                escape = True
                continue
            if ch == '"' and not escape:
                in_string = not in_string
                continue
            if in_string:
                continue
            if ch in '{[':
                if depth == 0:
                    start = i
                    open_ch = ch
                depth += 1
            elif ch in '}]':
                depth -= 1
                if depth == 0 and start is not None:
                    candidate = buf[start:i+1]
                    try:
                        obj = json.loads(candidate)
                        objects.append(obj)
                    except json.JSONDecodeError:
                        # Try repair: trailing commas
                        repaired = re.sub(r',\s*}', '}', candidate)
                        repaired = re.sub(r',\s*]', ']', repaired)
                        try:
                            objects.append(json.loads(repaired))
                        except json.JSONDecodeError:
                            print(f"[gemini] DROPPED malformed JSON: {candidate[:200]}")
                    start = None
                    open_ch = None

        # Return remaining buffer (incomplete object or trailing text)
        if start is not None:
            return objects, buf[start:]
        # Find last complete structure end
        last_end = 0
        depth = 0
        in_str = False
        esc = False
        for i, ch in enumerate(buf):
            if esc: esc = False; continue
            if ch == '\\' and in_str: esc = True; continue
            if ch == '"' and not esc: in_str = not in_str; continue
            if in_str: continue
            if ch in '{[': depth += 1
            elif ch in '}]':
                depth -= 1
                if depth == 0: last_end = i + 1
        return objects, buf[last_end:]

    def _unwrap_objects(objects):
        """If Gemini returned a wrapper object with 'steps' array or a plain array, unwrap it."""
        unwrapped = []
        for obj in objects:
            if isinstance(obj, list):
                # Gemini returned a JSON array of events
                for item in obj:
                    if isinstance(item, dict):
                        unwrapped.append(item)
            elif isinstance(obj, dict):
                # Check if it's a wrapper like {"explanation":"...", "steps":[...]}
                if "steps" in obj and isinstance(obj["steps"], list) and "type" not in obj:
                    # Old-style wrapper: extract explanation + steps
                    if obj.get("explanation"):
                        unwrapped.append({"type": "explanation", "text": obj["explanation"]})
                    for step in obj["steps"]:
                        if isinstance(step, dict):
                            if "type" not in step:
                                step["type"] = "step"
                            unwrapped.append(step)
                else:
                    unwrapped.append(obj)
        return unwrapped

    # ── Auto-stitch: Gemini sometimes emits {"type":"step","narration":"..."}
    # and {"type":"show_code",...} as SEPARATE NDJSON objects. We stitch them.
    _BARE_ANIM_TYPES = {
        "show_code", "show_array", "show_tree", "show_graph_ds",
        "show_stack_queue", "show_table", "show_pointer",
        "show_approach", "show_complexity",
        "write_expr", "highlight", "transform_expr",
        "draw_numberline", "draw_graph", "draw_grid",
        "fill_region", "add_terms", "draw_arrow", "show_text",
        "draw_fbd", "draw_circuit", "draw_diagram", "draw_wave",
        "pause", "clear",
    }
    pending_step = [None]  # mutable container for closure access

    def _process_objects(objects):
        """Stitch bare animation objects onto pending steps, or wrap them."""
        results = []
        for obj in objects:
            etype = obj.get("type")

            if etype == "step" and "animation" in obj and isinstance(obj["animation"], dict) and obj["animation"].get("type"):
                # Complete step with animation — flush any pending first
                if pending_step[0]:
                    pending_step[0]["animation"] = {"type": "show_text", "text": pending_step[0].get("narration", ""), "position": "top"}
                    results.append(pending_step[0])
                    pending_step[0] = None

                if _is_visual_animation(obj.get("animation")):
                    seen_visual_step[0] = True
                elif needs_forced_physics_visual and not forced_visual_injected[0] and not seen_visual_step[0]:
                    results.append({
                        "type": "step",
                        "narration": "First, visualize the forces on the body.",
                        "animation": _fallback_visual_for_request(request),
                    })
                    forced_visual_injected[0] = True
                    seen_visual_step[0] = True

                results.append(obj)

            elif etype == "step" and ("animation" not in obj or not isinstance(obj.get("animation"), dict) or not obj.get("animation", {}).get("type")):
                # Step WITHOUT animation — hold it, wait for next bare animation
                if pending_step[0]:
                    # Flush previous pending as show_text
                    pending_step[0]["animation"] = {"type": "show_text", "text": pending_step[0].get("narration", ""), "position": "top"}
                    results.append(pending_step[0])
                pending_step[0] = obj

            elif etype == "narration":
                # Gemini sometimes emits {"type":"narration","text":"..."} separately
                # Treat like a step-without-animation: hold it as pending
                narr_text = obj.get("text", "")
                fake_step = {"type": "step", "narration": narr_text}
                if pending_step[0]:
                    pending_step[0]["animation"] = {"type": "show_text", "text": pending_step[0].get("narration", ""), "position": "top"}
                    results.append(pending_step[0])
                pending_step[0] = fake_step

            elif etype in _BARE_ANIM_TYPES:
                if pending_step[0]:
                    # Attach this animation to the pending step
                    pending_step[0]["animation"] = obj
                    results.append(pending_step[0])
                    pending_step[0] = None
                else:
                    # No pending step — wrap in a step envelope
                    results.append({"type": "step", "narration": "", "animation": obj})

                if _is_visual_animation(obj):
                    seen_visual_step[0] = True

            else:
                # explanation, error, or unknown — flush pending and pass through
                if pending_step[0]:
                    pending_step[0]["animation"] = {"type": "show_text", "text": pending_step[0].get("narration", ""), "position": "top"}
                    results.append(pending_step[0])
                    pending_step[0] = None
                results.append(obj)

        return results

    full_raw = ""  # collect everything for debug dump
    for chunk in stream:
        if not chunk.text:
            continue

        print(f"[gemini] RAW CHUNK ({len(chunk.text)} chars): {chunk.text[:300]}", flush=True)
        full_raw += chunk.text

        # Parse raw stream first. Only attempt brace-repair when Gemini emits
        # f-string escaped JSON (contains '{{'). Unconditional normalization can
        # corrupt valid nested JSON by collapsing legitimate '}}' pairs.
        buffer += chunk.text
        objects, remaining = _extract_objects(buffer)

        if objects:
          buffer = remaining
        elif "{{" in buffer:
          normalized = _fix_double_braces(buffer)
          repaired_objects, repaired_remaining = _extract_objects(normalized)
          if repaired_objects:
            objects = repaired_objects
            buffer = repaired_remaining
          else:
            buffer = remaining
        else:
          buffer = remaining
        for obj in _process_objects(_unwrap_objects(objects)):
            event_type = obj.get("type")
            print(f"[gemini] YIELDING event: type={event_type}", flush=True)
            if event_type == "step":
                yielded_any_step = True
            yield obj

    # Flush pending step
    if pending_step[0]:
        # Emit step with show_text fallback since no animation arrived
        pending_step[0]["animation"] = {"type": "show_text", "text": pending_step[0].get("narration", ""), "position": "top"}
        print(f"[gemini] YIELDING orphan pending step", flush=True)
        yielded_any_step = True
        yield pending_step[0]
        pending_step[0] = None

    # Flush remaining buffer
    if buffer.strip():
      objects, _ = _extract_objects(buffer)
      if not objects and "{{" in buffer:
        objects, _ = _extract_objects(_fix_double_braces(buffer))
        for obj in _process_objects(_unwrap_objects(objects)):
            event_type = obj.get("type")
            print(f"[gemini] YIELDING tail event: type={event_type}", flush=True)
            if event_type == "step":
                yielded_any_step = True
            yield obj

      if needs_forced_physics_visual and not seen_visual_step[0]:
        forced_visual_injected[0] = True
        seen_visual_step[0] = True
        yielded_any_step = True
        yield {
          "type": "step",
          "narration": "Let's ground this with a free-body diagram.",
          "animation": _fallback_visual_for_request(request),
        }

    # Dump full raw response to file for debugging
    import tempfile, os
    dump_path = os.path.join(tempfile.gettempdir(), "gemini_raw_response.txt")
    with open(dump_path, "w", encoding="utf-8") as f:
        f.write(full_raw)
    print(f"[gemini] Stream done: yielded_any_step={yielded_any_step}, leftover buffer ({len(buffer)} chars): {buffer[:500]}", flush=True)
    print(f"[gemini] Full raw response dumped to {dump_path} ({len(full_raw)} chars)", flush=True)
    if not yielded_any_step:
        print("[gemini] WARNING: stream produced 0 steps — yielding fallback")
        yield {"type": "step", "narration": "Let me show you the explanation.",
               "animation": {"type": "show_text", "text": "The AI generated an explanation but no visual steps. Please try asking again.", "position": "top"}}
