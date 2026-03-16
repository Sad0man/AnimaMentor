from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from compiler_service import (
    debug_timeline_with_gemini,
    fix_code_with_gemini,
    optimize_code_with_gemini,
    visualize_code_with_gemini,
)
from sandbox_runner import SandboxExecutionError, run_code_in_sandbox

router = APIRouter(prefix="/api/compiler", tags=["compiler"])


class CompilerRunRequest(BaseModel):
    language: str
    code: str
    stdin: str = ""
    # Backward compatibility for old payloads.
    input: str | None = None


class CompilerFixRequest(BaseModel):
    language: str
    code: str
    error: str | None = None


class CompilerOptimizeRequest(BaseModel):
    language: str
    code: str


class CompilerVisualizeRequest(BaseModel):
    language: str
    code: str


class CompilerDebugRequest(BaseModel):
    language: str
    code: str
    input: str | None = None
    stderr: str | None = None
    stdout: str | None = None


@router.post("/run")
async def run_code(req: CompilerRunRequest):
    try:
        stdin = req.stdin if req.stdin != "" else (req.input or "")
        return run_code_in_sandbox(req.language, req.code, stdin)
    except SandboxExecutionError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/fix")
async def fix_code(req: CompilerFixRequest):
    try:
        return fix_code_with_gemini(req.language, req.code, req.error)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/optimize")
async def optimize_code(req: CompilerOptimizeRequest):
    try:
        return optimize_code_with_gemini(req.language, req.code)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/visualize")
async def visualize_code(req: CompilerVisualizeRequest):
    try:
        script, explanation = visualize_code_with_gemini(req.language, req.code)
        return {"script": script, "explanation": explanation}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/debug")
async def debug_code(req: CompilerDebugRequest):
    try:
        script, explanation = debug_timeline_with_gemini(
            req.language,
            req.code,
            req.input,
            req.stderr,
            req.stdout,
        )
        return {"script": script, "explanation": explanation}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
