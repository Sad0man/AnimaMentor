from pydantic import BaseModel, Field
from typing import Optional, List


class AskRequest(BaseModel):
    frame_b64: Optional[str] = Field(None, max_length=10_000_000)
    question: str = Field(max_length=2000)
    photo_b64: Optional[str] = Field(None, max_length=10_000_000)
    level: str = Field("High School", max_length=50)
    subject: str = Field("Math", max_length=50)
    code: Optional[str] = Field(None, max_length=50_000)
    history: Optional[List[dict]] = None
    video_context: Optional[str] = None
    is_youtube: bool = False


class Step(BaseModel):
    narration: str
    animation: dict  # pass-through — avoids 'from' keyword conflict


class AnimationScript(BaseModel):
    explanation: str
    steps: List[Step]


class AskResponse(BaseModel):
    script: AnimationScript


# ─── Quiz models ─────────────────────────────────────────────────────────────


class QuizOption(BaseModel):
    id: str
    text: Optional[str] = None
    # Optional visual option (future-proof). Keep schema compatible with frontend.
    visual: Optional[AnimationScript] = None


class QuizQuestion(BaseModel):
    id: str
    prompt: str
    visual: AnimationScript
    options: List[QuizOption]
    correct_option_id: str
    difficulty: str = "medium"  # easy | medium | hard
    time_limit_sec: int = 45
    solution: Optional[AnimationScript] = None


class Quiz(BaseModel):
    quiz_id: str
    title: str
    questions: List[QuizQuestion]


class QuizRequest(BaseModel):
    # Same context as AskRequest so we can generate quiz in parallel
    frame_b64: Optional[str] = Field(None, max_length=10_000_000)
    question: str = Field(max_length=2000)
    photo_b64: Optional[str] = Field(None, max_length=10_000_000)
    level: str = Field("High School", max_length=50)
    subject: str = Field("Math", max_length=50)
    code: Optional[str] = Field(None, max_length=50_000)
    history: Optional[List[dict]] = None
    video_context: Optional[str] = None
    is_youtube: bool = False

    # Optional: if frontend already has the solution, it can pass it for tighter alignment.
    reference_explanation: Optional[str] = None


class QuizResponse(BaseModel):
    quiz: Quiz


class ChatbotRequest(BaseModel):
    class Attachment(BaseModel):
        b64: str = Field(max_length=10_000_000)
        mime: str = Field(max_length=100)
        name: str = Field(max_length=255)

    subject: str = Field("Math", max_length=50)
    question: str = Field(max_length=2000)
    history: Optional[List[dict]] = None
    image_b64: Optional[str] = Field(None, max_length=10_000_000)
    attachment_b64: Optional[str] = Field(None, max_length=10_000_000)
    attachment_mime: Optional[str] = Field(None, max_length=100)
    attachment_name: Optional[str] = Field(None, max_length=255)
    attachments: Optional[List[Attachment]] = None
    context: Optional[str] = Field(None, max_length=5000)


class ChatbotResponse(BaseModel):
    answer: str
