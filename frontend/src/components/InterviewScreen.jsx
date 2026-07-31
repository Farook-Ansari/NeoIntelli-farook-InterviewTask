import { useEffect, useRef, useState } from "react";
import { Badge, Button, CameraOffIcon, Card, ProgressBar, Spinner } from "./ui";

const API_BASE = import.meta.env.VITE_API_URL ?? "http://localhost:8000";
const WS_BASE = API_BASE.replace(/^http/, "ws");

function CameraTile({ stream }) {
  const videoRef = useRef(null);
  const hasVideo = (stream?.getVideoTracks().length ?? 0) > 0;

  useEffect(() => {
    if (videoRef.current && stream) videoRef.current.srcObject = stream;
  }, [stream]);

  return (
    <div className="relative aspect-video overflow-hidden rounded-2xl border border-slate-200 bg-slate-900">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="h-full w-full -scale-x-100 object-cover"
      />
      {!hasVideo && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400">
          <CameraOffIcon />
          <span className="text-xs">Camera unavailable</span>
        </div>
      )}
      {hasVideo && (
        <span className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-medium text-white">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />
          You
        </span>
      )}
    </div>
  );
}

export default function InterviewScreen({
  sessionId,
  question: restQuestion,
  total,
  onSubmitText,
  onComplete,
  onError,
}) {
  const [voiceMode, setVoiceMode] = useState(null); // null = initializing
  const [wsQuestion, setWsQuestion] = useState(null);
  const [stage, setStage] = useState("connecting"); // connecting | speaking | listening | processing | scoring
  const [captions, setCaptions] = useState("");
  const [stream, setStream] = useState(null);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);

  const wsRef = useRef(null);
  const recorderRef = useRef(null);
  const audioRef = useRef(null);
  const streamRef = useRef(null);

  useEffect(() => {
    let cancelled = false;

    function startRecording() {
      const tracks = streamRef.current?.getAudioTracks() ?? [];
      if (!tracks.length || recorderRef.current) return;
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime });
      rec.ondataavailable = (e) => {
        if (e.data.size > 0 && wsRef.current?.readyState === 1) wsRef.current.send(e.data);
      };
      rec.start(250);
      recorderRef.current = rec;
    }

    function stopRecording() {
      try {
        if (recorderRef.current && recorderRef.current.state !== "inactive") {
          recorderRef.current.stop();
        }
      } catch {
        // recorder already gone
      }
      recorderRef.current = null;
    }

    function requestListening() {
      if (wsRef.current?.readyState === 1) {
        wsRef.current.send(JSON.stringify({ type: "start_answer" }));
      }
    }

    function playQuestion(audioUrl) {
      const el = audioRef.current;
      if (!el) {
        requestListening();
        return;
      }
      el.src = `${API_BASE}${audioUrl}`;
      el.onended = requestListening;
      el.onerror = requestListening;
      el.play().catch(requestListening);
    }

    function handleMessage(msg) {
      if (msg.type === "question") {
        setWsQuestion(msg.question);
        setCaptions("");
        setStage("speaking");
        playQuestion(msg.audio_url);
      } else if (msg.type === "listening") {
        startRecording();
        setStage("listening");
      } else if (msg.type === "partial") {
        setCaptions(msg.text);
      } else if (msg.type === "answer_saved") {
        stopRecording();
        setStage("processing");
      } else if (msg.type === "scoring") {
        stopRecording();
        setStage("scoring");
      } else if (msg.type === "complete") {
        onComplete();
      } else if (msg.type === "error") {
        onError(msg.message);
      }
    }

    async function init() {
      let media = null;
      let hasMic = false;
      try {
        media = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        hasMic = true;
      } catch {
        try {
          media = await navigator.mediaDevices.getUserMedia({ video: true });
        } catch {
          media = null;
        }
      }
      if (cancelled) {
        media?.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = media;
      setStream(media);

      if (!hasMic) {
        setVoiceMode(false);
        return;
      }

      const ws = new WebSocket(`${WS_BASE}/ws/interviews/${sessionId}`);
      wsRef.current = ws;
      ws.onmessage = (e) => handleMessage(JSON.parse(e.data));
      ws.onerror = () => {
        if (!cancelled) setVoiceMode(false);
      };
      setVoiceMode(true);
    }

    init();
    return () => {
      cancelled = true;
      try {
        if (recorderRef.current && recorderRef.current.state !== "inactive") {
          recorderRef.current.stop();
        }
      } catch {
        // recorder already gone
      }
      recorderRef.current = null;
      wsRef.current?.close();
      wsRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [sessionId, onComplete, onError]);

  function finishAnswer() {
    try {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
    } catch {
      // recorder already gone
    }
    recorderRef.current = null;
    if (wsRef.current?.readyState === 1) {
      wsRef.current.send(JSON.stringify({ type: "done" }));
    }
    setStage("processing");
  }

  async function submitTyped() {
    if (!answer.trim() || busy) return;
    setBusy(true);
    try {
      await onSubmitText(answer.trim());
      setAnswer("");
    } catch {
      // parent surfaces the error banner; keep the typed answer
    } finally {
      setBusy(false);
    }
  }

  const q = voiceMode ? wsQuestion : restQuestion;

  if (voiceMode === null || (voiceMode && !q)) {
    return (
      <Card className="mx-auto max-w-md p-10 text-center">
        <Spinner className="mx-auto h-8 w-8 text-indigo-600" />
        <h2 className="mt-6 text-lg font-semibold text-slate-900">Setting up your interview room…</h2>
        <p className="mt-2 text-sm text-slate-500">Allow camera and microphone access when asked.</p>
      </Card>
    );
  }

  if (stage === "scoring" && voiceMode) {
    return (
      <Card className="mx-auto max-w-md p-10 text-center">
        <Spinner className="mx-auto h-8 w-8 text-indigo-600" />
        <h2 className="mt-6 text-lg font-semibold text-slate-900">Scoring your interview…</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-500">
          All {total} answers are in. The agent is reviewing them against the job
          description — about half a minute.
        </p>
      </Card>
    );
  }

  const n = q.question_idx + 1;
  const isLast = n === total;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium text-slate-700">
          Question {n} of {total}
        </span>
        <span className="text-slate-400">{Math.round(((n - 1) / total) * 100)}% complete</span>
      </div>
      <ProgressBar className="mt-2" value={n - 1} max={total} />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_260px]">
        <Card className="p-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="indigo">{q.topic}</Badge>
            <Badge tone={q.difficulty === "easy" ? "emerald" : "amber"}>
              {q.difficulty === "easy" ? "easy · warm-up" : "mid · follow-up"}
            </Badge>
          </div>
          <p className="mt-4 text-xl font-medium leading-relaxed text-slate-900">{q.text}</p>

          {voiceMode ? (
            <>
              {stage === "speaking" && (
                <div className="mt-5 flex items-center gap-3 rounded-xl bg-indigo-50 px-4 py-3 text-sm font-medium text-indigo-700">
                  <span className="flex gap-1" aria-hidden="true">
                    <span className="h-4 w-1 animate-pulse rounded-full bg-indigo-500" />
                    <span className="h-4 w-1 animate-pulse rounded-full bg-indigo-400 [animation-delay:150ms]" />
                    <span className="h-4 w-1 animate-pulse rounded-full bg-indigo-500 [animation-delay:300ms]" />
                  </span>
                  The interviewer is asking the question…
                </div>
              )}
              {stage === "listening" && (
                <>
                  <div className="mt-5 flex items-center gap-2 text-sm font-medium text-red-600">
                    <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-500" />
                    Listening — answer out loud
                  </div>
                  <div className="mt-3 min-h-24 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm italic leading-relaxed text-slate-600">
                    {captions || "Your words will appear here as you speak…"}
                  </div>
                  <div className="mt-4 flex items-center justify-between">
                    <span className="text-xs text-slate-400">
                      Pauses are fine — click when you're finished.
                    </span>
                    <Button onClick={finishAnswer}>
                      {isLast ? "Done — finish interview" : "I'm done answering"}
                    </Button>
                  </div>
                </>
              )}
              {(stage === "processing" || stage === "connecting") && (
                <div className="mt-5 flex items-center gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-500">
                  <Spinner /> Saving your answer…
                </div>
              )}
            </>
          ) : (
            <>
              <textarea
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submitTyped();
                }}
                placeholder="Microphone unavailable — type the answer you would say out loud…"
                className="mt-5 h-40 w-full resize-none rounded-xl border border-slate-300 p-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                disabled={busy}
              />
              <div className="mt-4 flex items-center justify-between">
                <span className="text-xs text-slate-400">Ctrl + Enter to submit</span>
                <Button onClick={submitTyped} disabled={!answer.trim() || busy}>
                  {busy ? (
                    <>
                      <Spinner /> Submitting…
                    </>
                  ) : isLast ? (
                    "Submit final answer"
                  ) : (
                    "Submit answer"
                  )}
                </Button>
              </div>
            </>
          )}
        </Card>

        <div className="space-y-4">
          <CameraTile stream={stream} />
          <Card className="p-4">
            <p className="text-xs font-semibold text-slate-700">Tips</p>
            <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-slate-500">
              <li>Answer out loud, like a real interview — 1 to 3 minutes.</li>
              <li>Use a concrete example from your own experience.</li>
              <li>It's fine to say what you would look up.</li>
            </ul>
          </Card>
        </div>
      </div>

      <audio ref={audioRef} className="hidden" />
    </div>
  );
}
