# AnimaMentor

AI-powered animated STEM explainer. Students watch a video, pause at any moment, ask a question, and get a live step-by-step animated explanation powered by Gemini 3.1 Pro — with a polished 1080p 60fps Manim video generated in the background.

Built for the **Google Gemini Live Agent Challenge 2026**.

## Architecture

```mermaid
flowchart TB
    subgraph Client ["Frontend (Next.js 16 + Tailwind)"]
        UI["Subject Pages\nMath | Physics | Algo | Coding"]
        VP["Video Player\nYouTube / Upload / URL"]
        AC["Animation Canvas\nKaTeX + SVG + Canvas API"]
        MP["Manim Player\n1080p Polished Video"]
        QB["Quiz Panel + Chatbot"]
    end

    subgraph Backend ["Backend (FastAPI + Python 3.13)"]
        WS["/ws/ask\nWebSocket Streaming"]
        RENDER["/api/render\nBackground Thread"]
        QUIZ["/api/quiz"]
        CHAT["/api/chatbot"]
        GEMINI["Gemini 3.1 Pro\ngoogle-genai SDK"]
        MANIM["Manim Engine\n1080p 60fps Render"]
        TTS["gTTS\nNarration Audio"]
    end

    subgraph GCP ["Google Cloud Platform"]
        CR_FE["Cloud Run\nFrontend Service"]
        CR_BE["Cloud Run\nBackend Service\n8 vCPUs / 4Gi RAM"]
        FS["Firebase Firestore\nSession History"]
        AUTH["Firebase Auth\nGoogle Sign-In"]
    end

    UI -->|WebSocket| WS
    UI -->|POST| RENDER
    UI -->|POST| QUIZ
    UI -->|POST| CHAT
    WS --> GEMINI
    RENDER --> GEMINI
    RENDER --> TTS
    RENDER --> MANIM
    QUIZ --> GEMINI
    CHAT --> GEMINI
    VP -->|Frame Capture| WS
    WS -->|DSL Steps| AC
    RENDER -->|MP4 URL| MP
    UI --> FS
    UI --> AUTH
    CR_FE -.->|Serves| Client
    CR_BE -.->|Serves| Backend
```

## How It Works

1. **Watch** — Load a YouTube video or upload your own
2. **Pause & Ask** — Pause at any moment, type your question, optionally upload a screenshot
3. **Instant Animation** — Gemini generates a step-by-step DSL script streamed via WebSocket. The canvas renders each step live with KaTeX math, graphs, diagrams, and narration
4. **Polished Video** — In the background, Gemini generates full Manim Python code. The backend renders a 1080p 60fps video with TTS narration, available in ~2-5 minutes
5. **Quiz & Chat** — Auto-generated quiz tests understanding. A contextual chatbot answers follow-up questions

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Next.js 16, TypeScript, Tailwind CSS, KaTeX, Canvas API |
| Backend | FastAPI, Python 3.13, Uvicorn |
| AI Model | Gemini 3.1 Pro (google-genai SDK) |
| Animation | Manim Community 0.20 (matplotlib MathText, no LaTeX needed) |
| TTS | gTTS (Google Text-to-Speech) |
| Auth | Firebase Authentication (Google Sign-In) |
| Database | Firebase Firestore (session history) |
| Hosting | Google Cloud Run (frontend + backend services) |

## Subjects Supported

- **Math** — Calculus, algebra, geometry, linear algebra with graphs, number lines, and expression transforms
- **Physics** — Mechanics, waves, relativity with free body diagrams, circuits, and force vectors
- **Algorithms** — Code tracing with array visualizations, DP grids, graph traversals, state machines
- **Coding** — Competitive programming problems with animated walkthroughs and C++ solutions

## Setup

### Prerequisites

- Python 3.13+
- Node.js 18+
- FFmpeg (for Manim video rendering)
- A [Gemini API key](https://aistudio.google.com/apikey)

### Backend

```bash
cd backend

# Install dependencies
pip install -r requirements.txt

# Set environment variables
cp .env.example .env
# Edit .env and add your GEMINI_API_KEY

# Run
uvicorn main:app --reload --port 8000
```

### Frontend

```bash
cd frontend

# Install dependencies
npm install

# Set environment variables
cp .env.local.example .env.local
# Edit .env.local:
#   NEXT_PUBLIC_API_URL=http://localhost:8000
#   (Firebase config is pre-filled)

# Run
npm run dev -- --port 3001
```

Open http://localhost:3001 in your browser.

### Deploy to Google Cloud Run

```bash
# Backend
cd backend
gcloud run deploy animamentor-backend \
  --source . \
  --region asia-south1 \
  --allow-unauthenticated \
  --cpu 8 --memory 4Gi

# Frontend
cd frontend
gcloud run deploy animamentor-frontend \
  --source . \
  --region asia-south1 \
  --allow-unauthenticated
```

## Live Demo

- **Frontend**: https://animamentor-frontend-236270039902.asia-south1.run.app
- **Backend**: https://animamentor-backend-236270039902.asia-south1.run.app

## Project Structure

```
animation/
├── backend/
│   ├── main.py              # FastAPI app, CORS, all endpoints
│   ├── gemini.py            # Gemini 3.1 Pro client, prompts, streaming
│   ├── models.py            # Pydantic models (AskRequest, AnimationScript, etc.)
│   ├── manim_render.py      # Manim render pipeline (TTS + AI code gen + render)
│   ├── algo_render.py       # Algorithm-specific Manim renderer
│   ├── compiler_routes.py   # Code compilation endpoint
│   ├── jobs.py              # Background job tracking
│   ├── Dockerfile           # Python 3.13-slim + ffmpeg + cairo + pango
│   └── requirements.txt
├── frontend/
│   ├── app/
│   │   ├── page.tsx         # Landing page
│   │   ├── app/math/        # Math subject page
│   │   ├── app/physics/     # Physics subject page
│   │   ├── app/algo/        # Algorithms subject page
│   │   └── app/coding/      # Coding subject page
│   ├── components/
│   │   ├── SubjectPage.tsx      # Main subject layout (video + question + canvas)
│   │   ├── VideoPlayer.tsx      # YouTube embed + file upload + URL input
│   │   ├── AnimationCanvas.tsx  # Live step-by-step renderer (KaTeX + SVG + Canvas)
│   │   ├── QuestionPanel.tsx    # Question input + photo upload
│   │   ├── ManimPlayer.tsx      # Polished video player with progress
│   │   ├── QuizPanel.tsx        # Auto-generated quiz UI
│   │   ├── FloatingChatbot.tsx  # Contextual AI chatbot
│   │   └── MathText.tsx         # KaTeX math renderer
│   ├── lib/
│   │   ├── api.ts           # API client (WebSocket + REST)
│   │   ├── types.ts         # TypeScript types for animation DSL
│   │   ├── saveSession.ts   # Firestore session persistence
│   │   └── getSessions.ts   # Session history retrieval
│   ├── Dockerfile           # Node 22 + Next.js standalone
│   └── .env.local.example
└── README.md
```

## Animation DSL

AnimaMentor uses a custom animation DSL with 16+ step types:

`write_expr` | `highlight` | `transform_expr` | `draw_numberline` | `draw_graph` | `draw_grid` | `fill_region` | `add_terms` | `draw_arrow` | `show_text` | `pause` | `clear` | `draw_fbd` | `draw_circuit` | `draw_diagram` | `draw_wave`

Each step includes a narration (spoken via TTS) and an animation definition. Steps are streamed one-by-one via WebSocket for instant feedback.

## License

MIT
