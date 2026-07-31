import asyncio
import json
from uuid import uuid4

from dotenv import load_dotenv

load_dotenv()

from fastapi import FastAPI, HTTPException, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from langgraph.types import Command
from pydantic import BaseModel, Field

from graph import build_graph
from voice import DeepgramLive, synthesize_questions

app = FastAPI(title="Interview agent API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)

graph = build_graph()

# Pre-generated question audio per session: {session_id: [mp3 bytes, ...]}
AUDIO_STORE: dict[str, list[bytes]] = {}


class CreateInterviewRequest(BaseModel):
    jd: str = Field(min_length=1)
    resume: str = Field(min_length=1)


class AnswerRequest(BaseModel):
    answer: str = Field(min_length=1)


def _config(session_id: str) -> dict:
    return {"configurable": {"thread_id": session_id}}


def _current_question(result: dict) -> dict | None:
    interrupts = result.get("__interrupt__") or []
    return interrupts[0].value if interrupts else None


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/graph", response_class=HTMLResponse)
async def graph_architecture():
    """The compiled LangGraph structure, rendered as a Mermaid diagram."""
    mermaid = graph.get_graph().draw_mermaid()
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>NeoIntelli · interview graph</title>
<style>
  body {{ margin: 0; min-height: 100vh; display: flex; flex-direction: column;
         align-items: center; justify-content: center; background: #f8fafc;
         font-family: system-ui, sans-serif; color: #0f172a; }}
  h1 {{ font-size: 18px; font-weight: 600; margin: 24px 0 8px; }}
  p  {{ margin: 0 0 16px; font-size: 13px; color: #64748b; }}
  .mermaid {{ background: #fff; border: 1px solid #e2e8f0; border-radius: 16px;
              padding: 24px; margin-bottom: 32px; }}
</style>
</head>
<body>
<h1>Interview agent — LangGraph architecture</h1>
<p>Generated live from the compiled graph. Raw JSON at <code>/graph.json</code></p>
<pre class="mermaid">{mermaid}</pre>
<script type="module">
  import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";
  mermaid.initialize({{ startOnLoad: true }});
</script>
</body>
</html>"""


@app.get("/graph.json")
async def graph_architecture_json():
    """The compiled LangGraph structure as raw data."""
    drawable = graph.get_graph()
    return {
        "nodes": list(drawable.nodes.keys()),
        "mermaid": drawable.draw_mermaid(),
    }


@app.post("/interviews")
async def create_interview(req: CreateInterviewRequest):
    session_id = uuid4().hex
    try:
        result = await graph.ainvoke(
            {"jd": req.jd, "resume": req.resume, "phase": "analyzing"},
            _config(session_id),
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"question generation failed: {exc}")

    question = _current_question(result)
    if question is None:
        raise HTTPException(status_code=502, detail="graph did not pause at the first question")

    try:
        AUDIO_STORE[session_id] = await synthesize_questions(result["questions"])
        voice_ready = True
    except Exception:
        voice_ready = False

    return {
        "session_id": session_id,
        "num_questions": len(result["questions"]),
        "topics": [q["topic"] for q in result["questions"][::2]],
        "question": question,
        "voice_ready": voice_ready,
    }


@app.get("/interviews/{session_id}/audio/{idx}")
async def question_audio(session_id: str, idx: int):
    clips = AUDIO_STORE.get(session_id)
    if clips is None or not 0 <= idx < len(clips):
        raise HTTPException(status_code=404, detail="no audio for this question")
    return Response(content=clips[idx], media_type="audio/mpeg")


@app.websocket("/ws/interviews/{session_id}")
async def interview_ws(ws: WebSocket, session_id: str):
    """Voice channel: streams mic audio in, sends question/caption/progress events out."""
    await ws.accept()
    config = _config(session_id)
    snapshot = await graph.aget_state(config)
    if not snapshot.values or snapshot.values.get("phase") != "interviewing":
        await ws.send_json({"type": "error", "message": "unknown or finished session"})
        await ws.close()
        return

    state = {"dg": None, "parts": [], "interim": "", "finalizing": False}

    async def send_current_question(values):
        idx = values["current_idx"]
        questions = values["questions"]
        q = questions[idx]
        await ws.send_json(
            {
                "type": "question",
                "question": {"question_idx": idx, "total": len(questions), **q},
                "audio_url": f"/interviews/{session_id}/audio/{idx}",
            }
        )

    async def on_dg_event(evt):
        etype = evt.get("type")
        if etype == "Results":
            alt = evt.get("channel", {}).get("alternatives", [{}])[0]
            text = alt.get("transcript", "")
            if evt.get("is_final"):
                if text.strip():
                    state["parts"].append(text.strip())
                state["interim"] = ""
            else:
                state["interim"] = text
            live = " ".join(state["parts"] + ([state["interim"]] if state["interim"] else []))
            await ws.send_json({"type": "partial", "text": live.strip()})
        elif etype == "UtteranceEnd" and state["parts"] and not state["finalizing"]:
            # finalize in a separate task: this callback runs inside the Deepgram
            # reader task, and finalize() waits for that same reader to flush
            asyncio.get_running_loop().create_task(finalize())

    async def finalize():
        if state["finalizing"]:
            return
        state["finalizing"] = True
        dg, state["dg"] = state["dg"], None
        if dg:
            await dg.close()
        transcript = " ".join(state["parts"]).strip() or "(no answer)"
        state["parts"], state["interim"] = [], ""
        await ws.send_json({"type": "answer_saved", "text": transcript})

        values = (await graph.aget_state(config)).values
        if values["current_idx"] == len(values["questions"]) - 1:
            await ws.send_json({"type": "scoring"})
        result = await graph.ainvoke(Command(resume=transcript), config)
        if result.get("__interrupt__"):
            await send_current_question(result)
            state["finalizing"] = False
        else:
            await ws.send_json({"type": "complete"})

    await send_current_question(snapshot.values)

    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes"):
                if state["dg"]:
                    await state["dg"].send_audio(msg["bytes"])
            elif msg.get("text"):
                data = json.loads(msg["text"])
                if data.get("type") == "start_answer":
                    if state["dg"] is None and not state["finalizing"]:
                        state["parts"], state["interim"] = [], ""
                        state["dg"] = await DeepgramLive.connect(on_dg_event)
                    await ws.send_json({"type": "listening"})
                elif data.get("type") == "done":
                    if state["dg"] and not state["finalizing"]:
                        await finalize()
    except WebSocketDisconnect:
        pass
    finally:
        if state["dg"]:
            await state["dg"].close()


@app.post("/interviews/{session_id}/answer")
async def submit_answer(session_id: str, req: AnswerRequest):
    config = _config(session_id)
    snapshot = await graph.aget_state(config)
    if not snapshot.values:
        raise HTTPException(status_code=404, detail="unknown session")
    if snapshot.values.get("phase") == "done":
        raise HTTPException(status_code=409, detail="interview already finished")
    if not snapshot.next:
        raise HTTPException(status_code=409, detail="interview is not waiting for an answer")

    try:
        result = await graph.ainvoke(Command(resume=req.answer), config)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"agent failed: {exc}")

    question = _current_question(result)
    answered = len(result.get("answers", []))
    total = len(result.get("questions", []))
    if question is not None:
        return {"done": False, "answered": answered, "total": total, "question": question}
    return {"done": True, "answered": answered, "total": total}


@app.get("/interviews/{session_id}")
async def interview_status(session_id: str):
    snapshot = await graph.aget_state(_config(session_id))
    values = snapshot.values
    if not values:
        raise HTTPException(status_code=404, detail="unknown session")
    return {
        "phase": values.get("phase"),
        "answered": len(values.get("answers", [])),
        "total": len(values.get("questions", [])),
    }


@app.get("/interviews/{session_id}/result")
async def interview_result(session_id: str):
    snapshot = await graph.aget_state(_config(session_id))
    values = snapshot.values
    if not values:
        raise HTTPException(status_code=404, detail="unknown session")
    if values.get("phase") != "done":
        raise HTTPException(status_code=409, detail="interview is not finished yet")
    return {
        "questions": values["questions"],
        "answers": values["answers"],
        "evaluation": values["evaluation"],
    }
