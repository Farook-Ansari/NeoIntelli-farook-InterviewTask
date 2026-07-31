import asyncio
import json
import os

import httpx
import websockets
from dotenv import load_dotenv

load_dotenv()

DEEPGRAM_API_KEY = os.environ.get("DEEPGRAM_API_KEY", "")
TTS_MODEL = os.environ.get("DEEPGRAM_TTS_MODEL", "aura-2-thalia-en")

TTS_URL = "https://api.deepgram.com/v1/speak"
STT_URL = (
    "wss://api.deepgram.com/v1/listen"
    "?model=nova-3&language=en&smart_format=true&interim_results=true"
    "&vad_events=true&utterance_end_ms=2000&diarize=true"
)


async def synthesize(text: str, client: httpx.AsyncClient) -> bytes:
    resp = await client.post(
        TTS_URL,
        params={"model": TTS_MODEL},
        headers={"Authorization": f"Token {DEEPGRAM_API_KEY}"},
        json={"text": text},
        timeout=60,
    )
    resp.raise_for_status()
    return resp.content


async def synthesize_text(text: str) -> bytes:
    """One-off synthesis, used for follow-up questions generated mid-interview."""
    async with httpx.AsyncClient() as client:
        return await synthesize(text, client)


async def synthesize_questions(questions: list[dict]) -> list[bytes]:
    """Pre-generate TTS audio for every question so the interview itself has zero TTS latency."""
    async with httpx.AsyncClient() as client:
        sem = asyncio.Semaphore(4)

        async def one(q: dict) -> bytes:
            async with sem:
                return await synthesize(q["text"], client)

        return list(await asyncio.gather(*(one(q) for q in questions)))


class DeepgramLive:
    """One live-STT connection per answer turn. Events are forwarded to `on_event`."""

    def __init__(self, conn, reader):
        self._conn = conn
        self._reader = reader

    @classmethod
    async def connect(cls, on_event):
        conn = await websockets.connect(
            STT_URL,
            additional_headers={"Authorization": f"Token {DEEPGRAM_API_KEY}"},
        )

        async def read():
            try:
                async for raw in conn:
                    await on_event(json.loads(raw))
            except websockets.ConnectionClosed:
                pass

        return cls(conn, asyncio.create_task(read()))

    async def send_audio(self, chunk: bytes):
        try:
            await self._conn.send(chunk)
        except websockets.ConnectionClosed:
            pass

    async def close(self):
        """Ask Deepgram to flush remaining results, wait for them, then close."""
        try:
            await self._conn.send(json.dumps({"type": "CloseStream"}))
        except websockets.ConnectionClosed:
            pass
        try:
            await asyncio.wait_for(asyncio.shield(self._reader), timeout=3)
        except asyncio.TimeoutError:
            self._reader.cancel()
        try:
            await self._conn.close()
        except Exception:
            pass
