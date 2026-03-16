"""Simple in-memory job store for async Manim render jobs."""

import threading
import uuid
from dataclasses import dataclass
from typing import Optional

@dataclass
class RenderJob:
    id:       str
    status:   str            = "pending"   # pending | rendering | done | failed
    progress: Optional[str]  = None        # human-readable stage description
    url:      Optional[str]  = None
    error:    Optional[str]  = None

_lock: threading.Lock       = threading.Lock()
_store: dict[str, RenderJob] = {}


def create_job() -> str:
    job_id = uuid.uuid4().hex[:10]
    with _lock:
        _store[job_id] = RenderJob(id=job_id)
    return job_id


def get_job(job_id: str) -> Optional[RenderJob]:
    return _store.get(job_id)


def update_job(job_id: str, **kwargs) -> None:
    with _lock:
        job = _store.get(job_id)
        if job:
            for k, v in kwargs.items():
                setattr(job, k, v)
