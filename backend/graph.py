from typing import Literal, TypedDict

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from llm import evaluate_answers, generate_question_set


class InterviewState(TypedDict, total=False):
    jd: str
    resume: str
    questions: list[dict]  # {topic, difficulty, text}
    current_idx: int
    answers: list[dict]  # {question_idx, transcript}
    pending_answer: str | None
    evaluation: dict | None
    phase: Literal["analyzing", "interviewing", "done"]


async def generate_questions(state: InterviewState) -> dict:
    questions = await generate_question_set(state["jd"], state["resume"])
    return {
        "questions": questions,
        "current_idx": 0,
        "answers": [],
        "evaluation": None,
        "phase": "interviewing",
    }


async def ask_question(state: InterviewState) -> dict:
    # Voice phase will hook in here: trigger TTS playback of the current question.
    return {}


async def await_answer(state: InterviewState) -> dict:
    idx = state["current_idx"]
    q = state["questions"][idx]
    answer = interrupt(
        {
            "question_idx": idx,
            "total": len(state["questions"]),
            "topic": q["topic"],
            "difficulty": q["difficulty"],
            "text": q["text"],
        }
    )
    return {"pending_answer": answer}


async def store_answer(state: InterviewState) -> dict:
    idx = state["current_idx"]
    answers = state["answers"] + [{"question_idx": idx, "transcript": state["pending_answer"]}]
    return {"answers": answers, "current_idx": idx + 1, "pending_answer": None}


def route_after_store(state: InterviewState) -> Literal["ask_question", "evaluate"]:
    if state["current_idx"] < len(state["questions"]):
        return "ask_question"
    return "evaluate"


async def evaluate(state: InterviewState) -> dict:
    evaluation = await evaluate_answers(
        state["jd"], state["resume"], state["questions"], state["answers"]
    )
    return {"evaluation": evaluation, "phase": "done"}


def build_graph():
    g = StateGraph(InterviewState)
    g.add_node("generate_questions", generate_questions)
    g.add_node("ask_question", ask_question)
    g.add_node("await_answer", await_answer)
    g.add_node("store_answer", store_answer)
    g.add_node("evaluate", evaluate)

    g.add_edge(START, "generate_questions")
    g.add_edge("generate_questions", "ask_question")
    g.add_edge("ask_question", "await_answer")
    g.add_edge("await_answer", "store_answer")
    g.add_conditional_edges("store_answer", route_after_store)
    g.add_edge("evaluate", END)

    return g.compile(checkpointer=InMemorySaver())
