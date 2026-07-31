from typing import Literal, TypedDict

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from llm import classify_intent, evaluate_answers, generate_followup, generate_openers

MAX_NON_ANSWER_STREAK = 3


class InterviewState(TypedDict, total=False):
    jd: str
    resume: str
    topics: list[str]  # 5 derived topics
    base_questions: list[dict]  # 5 pre-generated easy openers, one per topic
    questions: list[dict]  # questions asked so far, follow-ups appended as created
    answers: list[dict]  # {question_idx, transcript, intent}
    topic_idx: int
    planned_total: int  # shrinks when a skipped opener drops its follow-up
    pending_answer: str | None
    pending_intent: str | None
    redirected: bool  # current question already got its one off-topic redirect
    repeat_requested: bool  # candidate asked to hear the question again
    non_answer_streak: int
    ended_early: bool
    proctor_events: list[dict] | None  # injected by the transport before evaluation
    evaluation: dict | None
    phase: Literal["analyzing", "interviewing", "done"]


async def generate_openers_node(state: InterviewState) -> dict:
    topics, base_questions = await generate_openers(state["jd"], state["resume"])
    return {
        "topics": topics,
        "base_questions": base_questions,
        "questions": [],
        "answers": [],
        "topic_idx": 0,
        "planned_total": 2 * len(base_questions),
        "redirected": False,
        "repeat_requested": False,
        "non_answer_streak": 0,
        "ended_early": False,
        "evaluation": None,
        "phase": "interviewing",
    }


async def ask_opener(state: InterviewState) -> dict:
    opener = state["base_questions"][state["topic_idx"]]
    return {
        "questions": state["questions"] + [opener],
        "redirected": False,
        "repeat_requested": False,
    }


async def generate_followup_node(state: InterviewState) -> dict:
    opener = state["questions"][-1]
    answer = state["answers"][-1]["transcript"]
    followup = await generate_followup(state["jd"], opener["topic"], opener["text"], answer)
    return {
        "questions": state["questions"] + [followup],
        "redirected": False,
        "repeat_requested": False,
    }


async def await_answer(state: InterviewState) -> dict:
    idx = len(state["questions"]) - 1
    q = state["questions"][idx]
    answer = interrupt(
        {
            "question_idx": idx,
            "total": state["planned_total"],
            "redirect": bool(state.get("redirected")) and not state.get("repeat_requested"),
            "repeat": bool(state.get("repeat_requested")),
            **q,
        }
    )
    return {"pending_answer": answer}


async def classify_answer(state: InterviewState) -> dict:
    transcript = (state.get("pending_answer") or "").strip()
    if not transcript or transcript == "(no answer)":
        return {"pending_intent": "skip"}
    intent = await classify_intent(state["questions"][-1]["text"], transcript)
    return {"pending_intent": intent}


def route_after_classify(
    state: InterviewState,
) -> Literal["redirect_question", "repeat_question", "store_answer"]:
    if state["pending_intent"] == "repeat":
        return "repeat_question"
    if state["pending_intent"] == "off_topic" and not state.get("redirected"):
        return "redirect_question"
    return "store_answer"


async def redirect_question(state: InterviewState) -> dict:
    # One polite re-ask of the same question; the voice layer speaks the redirect.
    return {
        "redirected": True,
        "repeat_requested": False,
        "pending_answer": None,
        "pending_intent": None,
    }


async def repeat_question(state: InterviewState) -> dict:
    # Candidate asked to hear the question again — no penalty, no redirect note.
    return {"repeat_requested": True, "pending_answer": None, "pending_intent": None}


async def store_answer(state: InterviewState) -> dict:
    idx = len(state["answers"])
    intent = state.get("pending_intent") or "answered"
    q = state["questions"][-1]
    answers = state["answers"] + [
        {"question_idx": idx, "transcript": state["pending_answer"], "intent": intent}
    ]
    streak = 0 if intent == "answered" else state["non_answer_streak"] + 1

    update: dict = {
        "answers": answers,
        "pending_answer": None,
        "pending_intent": None,
        "non_answer_streak": streak,
    }
    if intent == "end_interview" or streak >= MAX_NON_ANSWER_STREAK:
        update["ended_early"] = True
    if q["difficulty"] == "mid":
        update["topic_idx"] = state["topic_idx"] + 1
    elif intent != "answered":
        # opener not genuinely answered: drop its follow-up, move to the next topic
        update["topic_idx"] = state["topic_idx"] + 1
        update["planned_total"] = state["planned_total"] - 1
    return update


def route_after_store(
    state: InterviewState,
) -> Literal["generate_followup", "ask_opener", "evaluate"]:
    if state.get("ended_early"):
        return "evaluate"
    last_q = state["questions"][-1]
    last_intent = state["answers"][-1]["intent"]
    if last_q["difficulty"] == "easy" and last_intent == "answered":
        return "generate_followup"
    if state["topic_idx"] < len(state["base_questions"]):
        return "ask_opener"
    return "evaluate"


async def evaluate(state: InterviewState) -> dict:
    evaluation = await evaluate_answers(
        state["jd"],
        state["resume"],
        state["questions"],
        state["answers"],
        state.get("proctor_events"),
    )
    return {"evaluation": evaluation, "phase": "done"}


def build_graph():
    g = StateGraph(InterviewState)
    g.add_node("generate_openers", generate_openers_node)
    g.add_node("ask_opener", ask_opener)
    g.add_node("generate_followup", generate_followup_node)
    g.add_node("await_answer", await_answer)
    g.add_node("classify_answer", classify_answer)
    g.add_node("redirect_question", redirect_question)
    g.add_node("repeat_question", repeat_question)
    g.add_node("store_answer", store_answer)
    g.add_node("evaluate", evaluate)

    g.add_edge(START, "generate_openers")
    g.add_edge("generate_openers", "ask_opener")
    g.add_edge("ask_opener", "await_answer")
    g.add_edge("generate_followup", "await_answer")
    g.add_edge("await_answer", "classify_answer")
    g.add_conditional_edges("classify_answer", route_after_classify)
    g.add_edge("redirect_question", "await_answer")
    g.add_edge("repeat_question", "await_answer")
    g.add_conditional_edges("store_answer", route_after_store)
    g.add_edge("evaluate", END)

    # Pause before the (slow) evaluation so the transport layer can notify the
    # client, then resume with ainvoke(None, config).
    return g.compile(checkpointer=InMemorySaver(), interrupt_before=["evaluate"])
