import asyncio
import json
import time
from uuid import uuid4

from dotenv import load_dotenv

load_dotenv()

from fastapi import FastAPI, HTTPException, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from langgraph.types import Command
from pydantic import BaseModel, Field

from graph import build_graph
from llm import analyze_frame
from voice import DeepgramLive, synthesize_questions, synthesize_text

app = FastAPI(title="Interview agent API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)

graph = build_graph()

# Question audio per session: {session_id: {key: mp3 bytes}} where key is the
# question index ("3") or its redirect variant ("3r"). Openers are pre-generated;
# follow-ups and redirects are synthesized when created.
AUDIO_STORE: dict[str, dict[str, bytes]] = {}

REDIRECT_PREFIX = "Let's stay focused on the interview. I'll ask the question again. "

# Proctoring events per session: {session_id: {"started": epoch, "events": [...]}}
PROCTOR_STORE: dict[str, dict] = {}
# Only tab/window tracking is client-reported; face checks are server-analyzed.
PROCTOR_CLIENT_EVENTS = {"left_interview"}
MAX_PROCTOR_EVENTS = 300
MAX_PROCTOR_IMAGES = 12

PROCTOR_WARNINGS = {
    "no_face": "Your face is not visible — please stay in front of the camera.",
    "multiple_faces": "More than one person detected in the camera.",
    "looking_away": "Please keep your eyes on the screen.",
    "multiple_voices": "A second voice was detected in your answer.",
}
FRAME_CONSECUTIVE_TO_FIRE = 2
FRAME_COOLDOWN_S = 15
FRAME_ANALYZE_GAP_S = 2.0
MAX_FRAME_FAILURES = 3


def _proctor(session_id: str) -> dict:
    return PROCTOR_STORE.setdefault(session_id, {"started": time.time(), "events": []})


def _proctor_events_for_llm(session_id: str) -> list[dict] | None:
    record = PROCTOR_STORE.get(session_id)
    if record is None:
        return None
    return [{k: v for k, v in e.items() if k != "image"} for e in record["events"]]


def _proctor_add(session_id: str, event: dict) -> None:
    record = _proctor(session_id)
    if len(record["events"]) >= MAX_PROCTOR_EVENTS:
        return
    if event.get("image") and sum(1 for e in record["events"] if e.get("image")) >= MAX_PROCTOR_IMAGES:
        event.pop("image")
    event["t"] = round(time.time() - record["started"], 1)
    record["events"].append(event)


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

    base_questions = result["base_questions"]
    try:
        clips = await synthesize_questions(base_questions)
        AUDIO_STORE[session_id] = {str(2 * i): clip for i, clip in enumerate(clips)}
        voice_ready = True
    except Exception:
        AUDIO_STORE[session_id] = {}
        voice_ready = False

    return {
        "session_id": session_id,
        "num_questions": 2 * len(base_questions),
        "topics": result["topics"],
        "question": question,
        "voice_ready": voice_ready,
    }


@app.get("/interviews/{session_id}/audio/{key}")
async def question_audio(session_id: str, key: str):
    clips = AUDIO_STORE.get(session_id)
    if clips is None or key not in clips:
        raise HTTPException(status_code=404, detail="no audio for this question")
    return Response(content=clips[key], media_type="audio/mpeg")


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

    state = {"dg": None, "parts": [], "interim": "", "finalizing": False, "speakers": {}}
    current = {"idx": 0}
    latest_frame = {"data": None}
    _proctor(session_id)  # start the proctoring clock at connect

    async def analyze_frames():
        """Background loop: analyze the most recent webcam frame with the vision model."""
        consec = {"no_face": 0, "multiple_faces": 0, "looking_away": 0}
        last_fired: dict[str, float] = {}
        failures = 0
        while True:
            frame = latest_frame["data"]
            if frame is None:
                await asyncio.sleep(0.5)
                continue
            latest_frame["data"] = None
            verdict = await analyze_frame(frame)
            if verdict is None:
                failures += 1
                if failures >= MAX_FRAME_FAILURES:
                    _proctor_add(session_id, {"event": "face_check_unavailable"})
                    return
                await asyncio.sleep(FRAME_ANALYZE_GAP_S)
                continue
            failures = 0
            if verdict["people"] == 0:
                key = "no_face"
            elif verdict["people"] > 1:
                key = "multiple_faces"
            elif not verdict["looking"]:
                key = "looking_away"
            else:
                key = None
            for k in consec:
                if k != key:
                    consec[k] = 0
            if key is not None:
                consec[key] += 1
                if consec[key] >= FRAME_CONSECUTIVE_TO_FIRE:
                    consec[key] = 0
                    now = time.time()
                    if now - last_fired.get(key, 0) >= FRAME_COOLDOWN_S:
                        last_fired[key] = now
                        _proctor_add(
                            session_id,
                            {"event": key, "question_idx": current["idx"], "image": frame},
                        )
                        try:
                            await ws.send_json(
                                {"type": "proctor_warning", "message": PROCTOR_WARNINGS[key]}
                            )
                        except Exception:
                            return
            await asyncio.sleep(FRAME_ANALYZE_GAP_S)

    analyzer_task = asyncio.create_task(analyze_frames())

    async def send_current_question(values):
        idx = len(values["questions"]) - 1
        current["idx"] = idx
        q = values["questions"][idx]
        total = values.get("planned_total") or 2 * len(values["base_questions"])
        repeat = bool(values.get("repeat_requested"))
        redirect = bool(values.get("redirected")) and not repeat
        key = f"{idx}r" if redirect else str(idx)
        clips = AUDIO_STORE.setdefault(session_id, {})
        if key not in clips:
            # follow-up or redirect created mid-interview: synthesize its audio now
            speak = (REDIRECT_PREFIX + q["text"]) if redirect else q["text"]
            try:
                clips[key] = await synthesize_text(speak)
            except Exception:
                pass  # no audio: the client falls through to listening immediately
        await ws.send_json(
            {
                "type": "question",
                "question": {"question_idx": idx, "total": total, "redirect": redirect, **q},
                "audio_url": f"/interviews/{session_id}/audio/{key}",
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
                for w in alt.get("words", []):
                    speaker = w.get("speaker")
                    if speaker is not None:
                        state["speakers"][speaker] = state["speakers"].get(speaker, 0) + 1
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
        # Second-voice detection: 2+ diarized speakers with real word counts
        strong_speakers = {s: c for s, c in state["speakers"].items() if c >= 2}
        if len(strong_speakers) >= 2:
            _proctor_add(
                session_id,
                {
                    "event": "multiple_voices",
                    "question_idx": current["idx"],
                    "speaker_words": {str(k): v for k, v in strong_speakers.items()},
                },
            )
            try:
                await ws.send_json(
                    {"type": "proctor_warning", "message": PROCTOR_WARNINGS["multiple_voices"]}
                )
            except Exception:
                pass
        state["speakers"] = {}
        await ws.send_json({"type": "answer_saved", "text": transcript})

        result = await graph.ainvoke(Command(resume=transcript), config)
        if result.get("__interrupt__"):
            await send_current_question(result)
            state["finalizing"] = False
            return
        snapshot = await graph.aget_state(config)
        if snapshot.next:  # graph paused before the evaluate node
            await ws.send_json({"type": "scoring"})
            await graph.aupdate_state(
                config, {"proctor_events": _proctor_events_for_llm(session_id)}
            )
            await graph.ainvoke(None, config)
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
                elif data.get("type") == "frame":
                    img = data.get("image")
                    if isinstance(img, str) and img.startswith("data:image/jpeg") and len(img) < 200_000:
                        latest_frame["data"] = img
                elif data.get("type") == "proctor":
                    ev = data.get("event")
                    if ev in PROCTOR_CLIENT_EVENTS:
                        entry = {"event": ev, "question_idx": current["idx"]}
                        if isinstance(data.get("duration_ms"), (int, float)):
                            entry["duration_ms"] = int(data["duration_ms"])
                        img = data.get("image")
                        if isinstance(img, str) and img.startswith("data:image/jpeg") and len(img) < 200_000:
                            entry["image"] = img
                        _proctor_add(session_id, entry)
    except WebSocketDisconnect:
        pass
    finally:
        analyzer_task.cancel()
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
        question = _current_question(result)
        if question is None:
            after = await graph.aget_state(config)
            if after.next:  # graph paused before the evaluate node
                await graph.aupdate_state(
                    config, {"proctor_events": _proctor_events_for_llm(session_id)}
                )
                result = await graph.ainvoke(None, config)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"agent failed: {exc}")

    answered = len(result.get("answers", []))
    total = result.get("planned_total") or 2 * len(result.get("base_questions", []))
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
        "total": values.get("planned_total") or 2 * len(values.get("base_questions", [])),
    }


@app.get("/interviews/{session_id}/result")
async def interview_result(session_id: str):
    snapshot = await graph.aget_state(_config(session_id))
    values = snapshot.values
    if not values:
        raise HTTPException(status_code=404, detail="unknown session")
    if values.get("phase") != "done":
        raise HTTPException(status_code=409, detail="interview is not finished yet")
    proctoring = PROCTOR_STORE.get(session_id)
    return {
        "questions": values["questions"],
        "answers": values["answers"],
        "evaluation": values["evaluation"],
        "proctoring": {"events": proctoring["events"]} if proctoring else None,
    }
