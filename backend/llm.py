import json
import os
import re
from typing import Literal

import httpx
from dotenv import load_dotenv
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, Field

load_dotenv()

OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
VISION_MODEL = os.environ.get("OPENROUTER_VISION_MODEL", "qwen/qwen3-vl-8b-instruct")

FRAME_PROMPT = (
    "This is a webcam frame from a proctored job interview. Reply ONLY with minified JSON, "
    "no other text: {\"people\": <number of people visible>, \"looking_at_screen\": "
    "<true if the main person's eyes are directed at the screen/camera, false if they are "
    "looking away to the side, down at a phone or desk, or their eyes are not visible>}"
)


async def analyze_frame(image_data_uri: str) -> dict | None:
    """Vision check on one webcam frame. Returns {people, looking} or None on failure."""
    try:
        async with httpx.AsyncClient(timeout=25) as client:
            r = await client.post(
                f"{OPENROUTER_BASE_URL}/chat/completions",
                headers={"Authorization": f"Bearer {os.environ['OPENROUTER_API_KEY']}"},
                json={
                    "model": VISION_MODEL,
                    "max_tokens": 60,
                    "messages": [
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": FRAME_PROMPT},
                                {"type": "image_url", "image_url": {"url": image_data_uri}},
                            ],
                        }
                    ],
                },
            )
            r.raise_for_status()
            text = r.json()["choices"][0]["message"]["content"]
        match = re.search(r"\{.*\}", text, re.S)
        data = json.loads(match.group(0))
        return {
            "people": int(data.get("people", 1)),
            "looking": bool(data.get("looking_at_screen", True)),
        }
    except Exception:
        return None


def get_llm(temperature: float = 0.3) -> ChatOpenAI:
    return ChatOpenAI(
        model=os.environ.get("OPENROUTER_MODEL", "qwen/qwen-2.5-72b-instruct"),
        api_key=os.environ["OPENROUTER_API_KEY"],
        base_url=OPENROUTER_BASE_URL,
        temperature=temperature,
    )


class OpenerQuestion(BaseModel):
    topic: str = Field(description="One of the 5 derived topics, copied verbatim")
    text: str = Field(description="The easy opening question for this topic")


class OpenerSet(BaseModel):
    topics: list[str] = Field(description="Exactly 5 topics derived from the JD and resume")
    questions: list[OpenerQuestion] = Field(
        description="Exactly 5 questions: one easy opener per topic"
    )


GENERATE_SYSTEM = """You are an expert technical interviewer preparing a screening interview.

From the job description and the candidate's resume, derive exactly 5 interview topics.
Pick topics where the job's requirements and the candidate's experience overlap, or where
the fit needs to be probed.

For each topic write exactly ONE "easy" opening question (warm-up, definitional or
experience-based) that invites the candidate to talk about that topic. A deeper follow-up
will be generated later from their answer, so the opener should surface material to dig
into.

Questions will be spoken aloud to the candidate, so they must be self-contained,
answerable verbally in 1-3 minutes, and must not reference "the resume" or
"the job description" directly."""


class FollowupQuestion(BaseModel):
    text: str = Field(description="The single mid-level follow-up question")


FOLLOWUP_SYSTEM = """You are an expert technical interviewer in the middle of a live
screening interview. The candidate just answered the opening question on a topic.

Write exactly ONE mid-level follow-up question that digs deeper into their specific
answer: probe a claim they made, ask them to go one level deeper on something they
mentioned, or pose a scenario built on their own example. If their answer was empty,
vague or off-topic, ask a standard mid-level applied question on the topic instead.

The question is spoken aloud: keep it self-contained, one or two sentences, natural
conversational phrasing, answerable verbally in 1-3 minutes."""


class AnswerIntent(BaseModel):
    intent: Literal["answered", "skip", "off_topic", "repeat", "end_interview"]


CLASSIFY_SYSTEM = """You classify a candidate's spoken reply to an interview question.

- "answered": any genuine attempt to engage with the interview — including partial,
  weak, wrong, "I don't know", or answers that miss the point of the question. If
  they are talking about their own work, skills or projects at all, it is "answered".
- "skip": they explicitly ask to skip or pass this question
- "repeat": they ask to hear the question again, or say they didn't catch or
  understand the question
- "off_topic": non-interview content only — unrelated chat (weather, sports, small
  talk), personal demands, jokes, or an explicit refusal to answer
- "end_interview": they ask to stop, end or leave the interview

When in doubt between "answered" and "off_topic", choose "answered"."""


async def classify_intent(question: str, answer: str) -> str:
    llm = get_llm(temperature=0).with_structured_output(AnswerIntent, method="function_calling")
    messages = [
        ("system", CLASSIFY_SYSTEM),
        ("human", f"Interview question: {question}\n\nCandidate reply: {answer}"),
    ]
    try:
        result = await llm.ainvoke(messages)
        return result.intent
    except Exception:
        return "answered"  # fail open: never block the interview on the classifier


class QuestionEval(BaseModel):
    question_idx: int = Field(description="0-based index of the question being scored")
    score: int = Field(ge=0, le=10, description="0-10 score for this answer")
    feedback: str = Field(description="1-2 sentence feedback on this answer")


class Evaluation(BaseModel):
    per_question: list[QuestionEval]
    strengths: list[str] = Field(description="3-5 observed strengths")
    improvements: list[str] = Field(description="3-5 areas to improve")
    malpractice: list[str] = Field(
        default_factory=list,
        description=(
            "Plain-language list of integrity violations from the proctoring report, "
            "e.g. 'Left the interview tab twice for 38 seconds in total'. "
            "Empty if the proctoring report shows no violations."
        ),
    )
    overall_score: int = Field(ge=0, le=100)
    summary: str = Field(description="A short hiring-style summary paragraph")


EVALUATE_SYSTEM = """You are an expert technical interviewer scoring a completed screening
interview. Score each answer 0-10 for correctness, depth and relevance to the question
asked. Empty or off-topic answers score low. Questions marked as skipped or refused
score 0-1. If the interview ended early, evaluate only the questions that were asked
and note the early end in the summary. Be fair but candid. Then summarise the
candidate's strengths, areas for improvement, an overall 0-100 score, and a short
hiring-style summary paragraph.

A proctoring report is included with the transcript. If it lists violations (leaving
the interview tab, face not visible, multiple people on camera, looking away, a second
voice in the audio), you MUST: (1) list each distinct issue in "malpractice" in plain
language with counts and durations, grouping repeats of the same kind into one entry,
and (2) explicitly mention the integrity concerns in the summary, noting the answers
they coincided with. Scores still reflect answer quality; report integrity separately.
If the report shows no violations, return an empty malpractice list and do not invent
any concerns."""


async def generate_openers(jd: str, resume: str) -> tuple[list[str], list[dict]]:
    """Returns (topics, base_questions): 5 topics, one easy opener each."""
    llm = get_llm().with_structured_output(OpenerSet, method="function_calling")
    messages = [
        ("system", GENERATE_SYSTEM),
        ("human", f"Job description:\n{jd}\n\nCandidate resume:\n{resume}"),
    ]
    for _ in range(2):
        result = await llm.ainvoke(messages)
        normalized = _normalize_openers(result)
        if normalized is not None:
            return normalized
    raise ValueError("model returned a malformed opener set after 2 attempts")


def _normalize_openers(qs: OpenerSet) -> tuple[list[str], list[dict]] | None:
    if len(qs.topics) != 5:
        return None
    openers: list[dict] = []
    for topic in qs.topics:
        match = next((q for q in qs.questions if q.topic == topic), None)
        if match is None:
            return None
        openers.append({"topic": topic, "difficulty": "easy", "text": match.text})
    return list(qs.topics), openers


async def generate_followup(jd: str, topic: str, opener: str, answer: str) -> dict:
    llm = get_llm(temperature=0.4).with_structured_output(FollowupQuestion, method="function_calling")
    messages = [
        ("system", FOLLOWUP_SYSTEM),
        (
            "human",
            f"Job description (for context):\n{jd}\n\n"
            f"Topic: {topic}\n\n"
            f"Opening question asked: {opener}\n\n"
            f"Candidate's answer:\n{answer}",
        ),
    ]
    result = await llm.ainvoke(messages)
    return {"topic": topic, "difficulty": "mid", "text": result.text}


PROCTOR_LLM_LABELS = {
    "left_interview": "candidate left the interview tab/window",
    "no_face": "candidate's face was not visible on camera",
    "multiple_faces": "more than one person was visible on camera",
    "looking_away": "candidate was looking away from the screen",
    "multiple_voices": "a second voice was detected in the answer audio",
    "face_check_unavailable": "automated face checking was unavailable",
}


def _format_proctoring(events: list[dict] | None) -> str:
    if events is None:
        return "Proctoring was not available for this interview."
    if not events:
        return "No integrity violations were detected."
    lines = []
    for e in events:
        t = float(e.get("t", 0))
        desc = PROCTOR_LLM_LABELS.get(e.get("event"), str(e.get("event")))
        extra = f" for ~{round(e['duration_ms'] / 1000)}s" if e.get("duration_ms") else ""
        lines.append(
            f"- At {int(t // 60)}:{int(t % 60):02d}, during question {e.get('question_idx', 0) + 1}: {desc}{extra}"
        )
    return "\n".join(lines)


async def evaluate_answers(
    jd: str,
    resume: str,
    questions: list[dict],
    answers: list[dict],
    proctor_events: list[dict] | None = None,
) -> dict:
    llm = get_llm(temperature=0.1).with_structured_output(Evaluation, method="function_calling")
    transcript = []
    for i, q in enumerate(questions):
        entry = next((a for a in answers if a["question_idx"] == i), None)
        answer = (entry or {}).get("transcript", "")
        marker = ""
        intent = (entry or {}).get("intent")
        if intent and intent != "answered":
            marker = f" [candidate did not answer this question: {intent}]"
        transcript.append(
            f"Q{i + 1} [{q['topic']} / {q['difficulty']}]: {q['text']}\n"
            f"A{i + 1}: {answer or '(no answer)'}{marker}"
        )
    messages = [
        ("system", EVALUATE_SYSTEM),
        (
            "human",
            f"Job description:\n{jd}\n\nCandidate resume:\n{resume}\n\n"
            "Interview transcript:\n" + "\n\n".join(transcript)
            + "\n\nProctoring report:\n" + _format_proctoring(proctor_events),
        ),
    ]
    result = await llm.ainvoke(messages)
    return result.model_dump()
