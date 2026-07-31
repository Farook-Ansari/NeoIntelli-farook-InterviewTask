# NeoIntelli — AI Voice Interview Agent

Paste a job description and your resume → an AI agent derives 5 interview topics, asks 10 tailored questions **out loud** (an easy warm-up + a mid-level follow-up per topic), listens to your spoken answers with live captions, and scores the whole interview with per-question feedback.

## Stack

| Layer | Tech |
|---|---|
| Frontend | React (Vite) + Tailwind CSS v4, light theme, Inter font |
| Backend | Python FastAPI (managed with `uv`) |
| Agent | LangGraph state machine with interrupt/resume + checkpointer |
| LLM | Qwen 2.5 72B via OpenRouter (question generation + evaluation) |
| Voice | Deepgram — Aura-2 TTS (pre-generated question audio) + nova-3 live STT over WebSocket |

## Architecture

One LangGraph graph drives the whole interview (rendered live at `GET /graph`):

```mermaid
graph TD;
    __start__ --> generate_questions
    generate_questions --> ask_question
    ask_question --> await_answer
    await_answer --> store_answer
    store_answer -.->|more questions| ask_question
    store_answer -.->|all 10 answered| evaluate
    evaluate --> __end__
```

- `generate_questions` — one structured-output LLM call: 5 topics × (easy + mid) = 10 questions, order enforced in code
- `await_answer` — pauses the graph with `interrupt()`; resumed with the answer transcript
- `evaluate` — one LLM call scoring all answers: per-question 0–10 + feedback, strengths, improvements, overall 0–100
- State (`jd`, `resume`, `questions`, `answers`, `evaluation`, …) is checkpointed per session (`thread_id` = session id)

Voice lives **outside** the graph, in the FastAPI session layer:

1. After question generation, all 10 question audio clips are pre-synthesized with Deepgram TTS (zero speech latency during the interview)
2. The browser connects to `WS /ws/interviews/{id}`: server sends each question + audio URL → browser plays it → mic audio streams back → server pipes it to Deepgram live STT
3. Interim transcripts stream to the UI as live captions; the turn ends on 2s of silence (`UtteranceEnd`) or the "I'm done answering" button
4. The final transcript resumes the graph → next question (or evaluation)

If the microphone is unavailable, the UI automatically falls back to typed answers over REST.

## API

| Endpoint | Purpose |
|---|---|
| `POST /interviews` | Create session: generates questions + TTS audio, returns topics + first question |
| `WS /ws/interviews/{id}` | Voice channel: question/caption/progress events out, mic audio in |
| `GET /interviews/{id}/audio/{idx}` | Pre-generated question audio (mp3) |
| `POST /interviews/{id}/answer` | Typed-answer fallback |
| `GET /interviews/{id}/result` | Questions, transcripts, evaluation |
| `GET /graph` | Live Mermaid diagram of the compiled graph (`/graph.json` for raw) |

## Running locally

**Prereqs**: Python 3.13+, Node 20+, [uv](https://docs.astral.sh/uv/), an [OpenRouter](https://openrouter.ai) API key, a [Deepgram](https://deepgram.com) API key.

### Backend

```bash
cd backend
cp .env.example .env   # then paste your real keys into .env
uv sync
uv run uvicorn main:app --reload --port 8000
```

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173, paste a JD + resume, allow camera/microphone, and start the interview.
