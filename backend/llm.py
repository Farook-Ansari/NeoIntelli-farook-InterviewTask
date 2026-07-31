import os
from typing import Literal

from dotenv import load_dotenv
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, Field

load_dotenv()

OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"


def get_llm(temperature: float = 0.3) -> ChatOpenAI:
    return ChatOpenAI(
        model=os.environ.get("OPENROUTER_MODEL", "qwen/qwen-2.5-72b-instruct"),
        api_key=os.environ["OPENROUTER_API_KEY"],
        base_url=OPENROUTER_BASE_URL,
        temperature=temperature,
    )


class GeneratedQuestion(BaseModel):
    topic: str = Field(description="One of the 5 derived topics, copied verbatim")
    difficulty: Literal["easy", "mid"]
    text: str = Field(description="The interview question to ask the candidate")


class QuestionSet(BaseModel):
    topics: list[str] = Field(description="Exactly 5 topics derived from the JD and resume")
    questions: list[GeneratedQuestion] = Field(
        description="Exactly 10 questions: one easy and one mid question per topic"
    )


GENERATE_SYSTEM = """You are an expert technical interviewer preparing a screening interview.

From the job description and the candidate's resume, derive exactly 5 interview topics.
Pick topics where the job's requirements and the candidate's experience overlap, or where
the fit needs to be probed.

For each topic write exactly 2 questions:
- one "easy" question (warm-up, definitional or experience-based)
- one "mid" question (applied, scenario or trade-off based)

Questions will be spoken aloud to the candidate, so they must be self-contained,
answerable verbally in 1-3 minutes, and must not reference "the resume" or
"the job description" directly."""


class QuestionEval(BaseModel):
    question_idx: int = Field(description="0-based index of the question being scored")
    score: int = Field(ge=0, le=10, description="0-10 score for this answer")
    feedback: str = Field(description="1-2 sentence feedback on this answer")


class Evaluation(BaseModel):
    per_question: list[QuestionEval]
    strengths: list[str] = Field(description="3-5 observed strengths")
    improvements: list[str] = Field(description="3-5 areas to improve")
    overall_score: int = Field(ge=0, le=100)
    summary: str = Field(description="A short hiring-style summary paragraph")


EVALUATE_SYSTEM = """You are an expert technical interviewer scoring a completed screening
interview. Score each answer 0-10 for correctness, depth and relevance to the question
asked. Empty or off-topic answers score low. Be fair but candid. Then summarise the
candidate's strengths, areas for improvement, an overall 0-100 score, and a short
hiring-style summary paragraph."""


async def generate_question_set(jd: str, resume: str) -> list[dict]:
    llm = get_llm().with_structured_output(QuestionSet, method="function_calling")
    messages = [
        ("system", GENERATE_SYSTEM),
        ("human", f"Job description:\n{jd}\n\nCandidate resume:\n{resume}"),
    ]
    for _ in range(2):
        result = await llm.ainvoke(messages)
        normalized = _normalize_questions(result)
        if normalized is not None:
            return normalized
    raise ValueError("model returned a malformed question set after 2 attempts")


def _normalize_questions(qs: QuestionSet) -> list[dict] | None:
    """Order as topic1-easy, topic1-mid, topic2-easy, ... or None if the set is unusable."""
    if len(qs.topics) != 5:
        return None
    ordered: list[dict] = []
    for topic in qs.topics:
        by_diff = {q.difficulty: q for q in qs.questions if q.topic == topic}
        if "easy" not in by_diff or "mid" not in by_diff:
            return None
        for difficulty in ("easy", "mid"):
            ordered.append({"topic": topic, "difficulty": difficulty, "text": by_diff[difficulty].text})
    return ordered


async def evaluate_answers(jd: str, resume: str, questions: list[dict], answers: list[dict]) -> dict:
    llm = get_llm(temperature=0.1).with_structured_output(Evaluation, method="function_calling")
    transcript = []
    for i, q in enumerate(questions):
        answer = next((a["transcript"] for a in answers if a["question_idx"] == i), "")
        transcript.append(
            f"Q{i + 1} [{q['topic']} / {q['difficulty']}]: {q['text']}\n"
            f"A{i + 1}: {answer or '(no answer)'}"
        )
    messages = [
        ("system", EVALUATE_SYSTEM),
        (
            "human",
            f"Job description:\n{jd}\n\nCandidate resume:\n{resume}\n\n"
            "Interview transcript:\n" + "\n\n".join(transcript),
        ),
    ]
    result = await llm.ainvoke(messages)
    return result.model_dump()
