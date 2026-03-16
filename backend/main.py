import asyncio
import threading
from pathlib import Path

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response
from pydantic import BaseModel
from dotenv import load_dotenv

load_dotenv()

from models import (
    AskRequest,
    AskResponse,
    AnimationScript,
    QuizRequest,
    QuizResponse,
    ChatbotRequest,
    ChatbotResponse,
)
from gemini import (
    generate_animation_script,
    generate_animation_stream,
    generate_quiz,
    generate_chatbot_reply,
)
from jobs import create_job, get_job, update_job
from manim_render import render_script, OUT_DIR
from algo_render import render_algo_script
from compiler_routes import router as compiler_router

app = FastAPI(title="AnimaMentor API", version="0.1.0")
app.include_router(compiler_router)


def _get_ffmpeg_exe() -> str:
    """Return an ffmpeg executable path.

    Prefers the bundled binary from imageio-ffmpeg (works on Windows without PATH).
    Falls back to plain 'ffmpeg' if the package isn't available.
    """
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def _youtube_direct_url(video_url: str) -> tuple[str, dict]:
    """Resolve a YouTube watch URL to a direct media URL + HTTP headers using yt-dlp."""
    try:
        from yt_dlp import YoutubeDL  # type: ignore
    except Exception as exc:  # pragma: no cover
        raise RuntimeError(
            "yt-dlp is not installed. Install backend requirements and restart the API."
        ) from exc

    ydl_opts = {
        "format": "best[height<=720]/best",
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
    }

    with YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(video_url, download=False)

    # If a playlist sneaks in, take the first entry.
    if isinstance(info, dict) and info.get("_type") == "playlist" and info.get("entries"):
        info = next(iter(info["entries"]))

    if not isinstance(info, dict):
        raise RuntimeError("yt-dlp returned unexpected info")

    # Extract HTTP headers that YouTube requires (User-Agent, cookies, etc.)
    http_headers = info.get("http_headers") or {}

    direct = info.get("url")
    if isinstance(direct, str) and direct.strip():
        return direct.strip(), http_headers

    # Fallback: scan formats for the first usable URL.
    for fmt in info.get("formats") or []:
        u = fmt.get("url")
        if isinstance(u, str) and u.strip():
            return u.strip(), fmt.get("http_headers") or http_headers

    raise RuntimeError("Could not resolve a direct stream URL")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[f"http://localhost:{p}" for p in range(3000, 3006)],
    allow_origin_regex=r"https://animamentor[a-z0-9.-]*\.(run\.app|vercel\.app)",
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-XSS-Protection"] = "1; mode=block"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        return response

app.add_middleware(SecurityHeadersMiddleware)


@app.post("/api/ask", response_model=AskResponse)
async def ask(request: AskRequest):
    try:
        script = generate_animation_script(request)
        return AskResponse(script=script)
    except Exception as exc:
        print(f"[error] {exc}", flush=True)
        raise HTTPException(status_code=500, detail="Internal server error")


@app.post("/api/quiz", response_model=QuizResponse)
async def quiz(request: QuizRequest):
    """Generate a 5-question, timed quiz based on the student's question and context.

    Designed to be called in parallel with /ws/ask so the quiz is ready instantly
    when the user clicks "Take a quiz".
    """
    try:
        q = generate_quiz(request)
        return QuizResponse(quiz=q)
    except Exception as exc:
        print(f"[error] {exc}", flush=True)
        raise HTTPException(status_code=500, detail="Internal server error")


@app.post("/api/chatbot", response_model=ChatbotResponse)
async def chatbot(request: ChatbotRequest):
    """Small contextual chatbot for subject pages (supports optional image input)."""
    try:
        answer = generate_chatbot_reply(request)
        return ChatbotResponse(answer=answer)
    except Exception as exc:
        print(f"[error] {exc}", flush=True)
        raise HTTPException(status_code=500, detail="Internal server error")


@app.websocket("/ws/ask")
async def ws_ask(websocket: WebSocket):
    await websocket.accept()
    loop = asyncio.get_event_loop()
    try:
        data = await asyncio.wait_for(websocket.receive_json(), timeout=30.0)
        request = AskRequest(**data)

        queue: asyncio.Queue = asyncio.Queue()

        def run_stream():
            try:
                for event in generate_animation_stream(request):
                    print(f"[ws] queuing event: type={event.get('type')}", flush=True)
                    loop.call_soon_threadsafe(queue.put_nowait, event)
            except Exception as exc:
                import traceback
                traceback.print_exc()
                print(f"[ws] stream error: {exc}", flush=True)
                loop.call_soon_threadsafe(
                    queue.put_nowait, {"type": "error", "message": str(exc)}
                )
            finally:
                loop.call_soon_threadsafe(queue.put_nowait, None)

        loop.run_in_executor(None, run_stream)

        while True:
            event = await queue.get()
            if event is None:
                await websocket.send_json({"type": "done"})
                break
            await websocket.send_json(event)

    except WebSocketDisconnect:
        pass
    except asyncio.TimeoutError:
        try:
            await websocket.send_json({"type": "error", "message": "Connection timed out"})
            await websocket.close()
        except Exception:
            pass
    except Exception as exc:
        print(f"[error] {exc}", flush=True)
        try:
            await websocket.send_json({"type": "error", "message": "Internal server error"})
        except Exception:
            pass


class RenderRequest(BaseModel):
    script: AnimationScript
    level:  str = "High School"
    question: str = ""
    explanation: str = ""
    subject: str = "Math"


def _render_bg(job_id: str, script_dict: dict, level: str,
               question: str = "", explanation: str = "",
               subject: str = "Math") -> None:
    update_job(job_id, status="rendering", progress="Starting render pipeline…")
    try:
        if subject in ("Algo", "Coding"):
            mp4_path = render_algo_script(
                script_dict, job_id, level,
                question=question, explanation=explanation,
                on_progress=lambda msg: update_job(job_id, progress=msg),
                subject=subject,
            )
        else:
            mp4_path = render_script(
                script_dict, job_id, level,
                question=question, explanation=explanation,
                on_progress=lambda msg: update_job(job_id, progress=msg),
                subject=subject,
            )
        # Build a relative URL the frontend can fetch
        rel = Path(mp4_path).relative_to(OUT_DIR.parent)
        url = f"/videos/{rel.as_posix()}"
        update_job(job_id, status="done", url=url, progress="Done!")
    except Exception as exc:
        update_job(job_id, status="failed", error=str(exc)[-500:], progress="Failed")


@app.post("/api/render")
async def start_render(req: RenderRequest):
    job_id = create_job()
    threading.Thread(
        target=_render_bg,
        args=(job_id, req.script.model_dump(), req.level, req.question, req.explanation, req.subject),
        daemon=True,
    ).start()
    return {"job_id": job_id}


@app.get("/api/render/{job_id}")
async def render_status(job_id: str):
    job = get_job(job_id)
    if not job:
        return {
            "status": "failed",
            "url": None,
            "error": "Render job not found (server may have restarted)",
            "progress": "Render job lost",
        }
    return {"status": job.status, "url": job.url, "error": job.error, "progress": job.progress}


class YtFrameRequest(BaseModel):
    video_id: str
    timestamp: float = 0.0


def _yt_thumbnail_fallback(video_id: str) -> str:
    """Fetch YouTube thumbnail as base64 — simple HTTP, no yt-dlp needed."""
    import base64
    import urllib.request

    # Try highest quality first, fall back to lower
    for quality in ("maxresdefault", "sddefault", "hqdefault"):
        thumb_url = f"https://img.youtube.com/vi/{video_id}/{quality}.jpg"
        try:
            req = urllib.request.Request(thumb_url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=10) as resp:
                if resp.status == 200:
                    data = resp.read()
                    if len(data) > 1000:  # maxresdefault returns tiny placeholder if unavailable
                        print(f"[yt-frame] Thumbnail fallback OK ({quality}, {len(data)} bytes)", flush=True)
                        return base64.b64encode(data).decode()
        except Exception:
            continue

    raise RuntimeError("Could not fetch YouTube thumbnail")


def _yt_frame_sync(video_id: str, timestamp: float) -> str:
    """Try yt-dlp exact frame, fall back to YouTube thumbnail."""
    import base64
    import os
    import subprocess
    import tempfile

    url = f"https://www.youtube.com/watch?v={video_id}"
    print(f"[yt-frame] Attempting exact frame for {video_id} at t={timestamp}", flush=True)

    # Step 1: Try yt-dlp (works for some videos, blocked for others)
    try:
        from yt_dlp import YoutubeDL

        tmp_dir = tempfile.mkdtemp(prefix="ytframe_")
        clip_path = os.path.join(tmp_dir, "clip.mp4")
        frame_path = os.path.join(tmp_dir, "frame.jpg")

        try:
            ydl_opts = {
                "format": "best[height<=480]/best",
                "quiet": True,
                "no_warnings": True,
                "noplaylist": True,
                "outtmpl": clip_path,
                "download_ranges": lambda info, ydl: [{"start_time": max(0, timestamp - 0.5), "end_time": timestamp + 1.5}],
                "force_keyframes_at_cuts": True,
                "extractor_args": {"youtube": {"player_client": ["android", "web"]}},
            }

            with YoutubeDL(ydl_opts) as ydl:
                ydl.download([url])

            if not os.path.exists(clip_path) or os.path.getsize(clip_path) == 0:
                for f in os.listdir(tmp_dir):
                    if f.endswith((".mp4", ".webm", ".mkv")):
                        clip_path = os.path.join(tmp_dir, f)
                        break

            if os.path.exists(clip_path) and os.path.getsize(clip_path) > 0:
                print(f"[yt-frame] Clip downloaded: {os.path.getsize(clip_path)} bytes", flush=True)
                ffmpeg_exe = _get_ffmpeg_exe()
                result = subprocess.run(
                    [ffmpeg_exe, "-y", "-ss", "0.5", "-i", clip_path,
                     "-frames:v", "1", "-q:v", "2", frame_path],
                    capture_output=True, timeout=30,
                )
                if result.returncode == 0 and os.path.exists(frame_path) and os.path.getsize(frame_path) > 0:
                    with open(frame_path, "rb") as f:
                        b64 = base64.b64encode(f.read()).decode()
                    print(f"[yt-frame] Exact frame success — {len(b64)} chars", flush=True)
                    return b64
        finally:
            import shutil
            shutil.rmtree(tmp_dir, ignore_errors=True)

    except Exception as e:
        print(f"[yt-frame] yt-dlp failed: {e}, falling back to thumbnail", flush=True)

    # Step 2: Fallback to YouTube thumbnail
    return _yt_thumbnail_fallback(video_id)


@app.post("/api/yt-frame")
async def yt_frame(req: YtFrameRequest):
    """Extract a single frame from a YouTube video at the given timestamp."""
    print(f"[yt-frame] REQUEST received: video_id={req.video_id}, t={req.timestamp}", flush=True)
    loop = asyncio.get_event_loop()
    try:
        b64 = await asyncio.wait_for(
            loop.run_in_executor(None, _yt_frame_sync, req.video_id, req.timestamp),
            timeout=90,
        )
        return {"frame_b64": b64}
    except asyncio.TimeoutError:
        print("[yt-frame] TIMEOUT after 90s", flush=True)
        raise HTTPException(status_code=500, detail="Internal server error")
    except HTTPException:
        raise
    except Exception as exc:
        print(f"[yt-frame] ERROR: {exc}", flush=True)
        raise HTTPException(status_code=500, detail="Internal server error")


class UrlFrameRequest(BaseModel):
    url: str
    timestamp: float = 0.0


def _url_frame_sync(url: str, timestamp: float) -> str:
    """Blocking helper — runs ffmpeg on a direct URL and returns base64 JPEG."""
    import base64
    import os
    import subprocess
    import tempfile

    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tmp:
        tmp_path = tmp.name

    ffmpeg_exe = _get_ffmpeg_exe()

    result = subprocess.run(
        [
            ffmpeg_exe, "-y",
            "-ss", str(timestamp),
            "-i", url,
            "-frames:v", "1",
            "-q:v", "2",
            tmp_path,
        ],
        capture_output=True, timeout=30,
    )

    if result.returncode != 0:
        err = (result.stderr or b"")[-800:]
        try:
            err_text = err.decode(errors="ignore")
        except Exception:
            err_text = str(err)
        raise RuntimeError(f"ffmpeg failed: {err_text.strip()[:300]}")

    if not os.path.exists(tmp_path) or os.path.getsize(tmp_path) == 0:
        raise RuntimeError("Frame extraction produced empty file")

    try:
        with open(tmp_path, "rb") as f:
            b64 = base64.b64encode(f.read()).decode()
    finally:
        try:
            os.unlink(tmp_path)
        except Exception:
            pass

    return b64


@app.post("/api/url-frame")
async def url_frame(req: UrlFrameRequest):
    """Extract a single frame from any video URL at the given timestamp using ffmpeg."""
    print(f"[url-frame] REQUEST received: t={req.timestamp}", flush=True)
    loop = asyncio.get_event_loop()
    try:
        b64 = await asyncio.wait_for(
            loop.run_in_executor(None, _url_frame_sync, req.url, req.timestamp),
            timeout=45,
        )
        print(f"[url-frame] Success — {len(b64)} chars base64", flush=True)
        return {"frame_b64": b64}
    except asyncio.TimeoutError:
        print("[url-frame] TIMEOUT after 45s", flush=True)
        raise HTTPException(status_code=500, detail="Internal server error")
    except HTTPException:
        raise
    except Exception as exc:
        print(f"[url-frame] ERROR: {exc}", flush=True)
        raise HTTPException(status_code=500, detail="Internal server error")


@app.get("/health")
async def health():
    return {"status": "ok"}


# Serve rendered MP4s as static files — MUST be after all route definitions
OUT_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/videos", StaticFiles(directory=str(OUT_DIR.parent)), name="videos")
