import { useEffect, useRef, useState } from "react";
import { startProctoring } from "../proctor";
import { Badge, Button, CameraOffIcon, Card, ProgressBar, Spinner } from "./ui";

const API_BASE = import.meta.env.VITE_API_URL ?? "http://localhost:8000";
const WS_BASE = API_BASE.replace(/^http/, "ws");

function AgentAvatar({ speaking }) {
  return (
    <div className="relative flex h-28 w-28 items-center justify-center">
      {speaking && (
        <span className="absolute h-24 w-24 animate-ping rounded-full bg-indigo-500/25" />
      )}
      <div className="relative flex h-24 w-24 flex-col items-center justify-center gap-2.5 rounded-full bg-indigo-500">
        <div className="flex gap-3.5">
          <span className="h-3.5 w-3.5 animate-blink rounded-full bg-white" />
          <span className="h-3.5 w-3.5 animate-blink rounded-full bg-white" />
        </div>
        {speaking ? (
          <div className="flex h-4 items-center gap-[3px]">
            {[0, 150, 300, 450].map((d) => (
              <span
                key={d}
                className="h-4 w-[3px] origin-center animate-soundbar rounded-full bg-white"
                style={{ animationDelay: `${d}ms` }}
              />
            ))}
          </div>
        ) : (
          <span className="h-[5px] w-7 rounded-full bg-white/90" />
        )}
      </div>
    </div>
  );
}

function AgentTile({ stage, topic, className = "" }) {
  const label =
    stage === "speaking"
      ? "Speaking…"
      : stage === "listening"
        ? "Listening to you"
        : stage === "processing"
          ? "Thinking…"
          : "Getting ready…";
  return (
    <div
      className={`relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border border-slate-200 bg-slate-900 ${className}`}
    >
      <span className="absolute left-3 top-3 rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-medium text-white">
        Interviewer
      </span>
      <AgentAvatar speaking={stage === "speaking"} />
      <span className="text-xs font-medium text-slate-300">{label}</span>
      {topic && (
        <span className="absolute bottom-3 left-3 max-w-[85%] truncate rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium text-slate-200">
          {topic}
        </span>
      )}
    </div>
  );
}

function CameraTile({ stream, active, className = "" }) {
  const videoRef = useRef(null);
  const hasVideo = (stream?.getVideoTracks().length ?? 0) > 0;

  useEffect(() => {
    if (videoRef.current && stream) videoRef.current.srcObject = stream;
  }, [stream]);

  return (
    <div
      className={`relative overflow-hidden rounded-2xl border border-slate-200 bg-slate-900 ${className}`}
    >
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
          {active && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />}
          You
        </span>
      )}
    </div>
  );
}

function TypingDots() {
  return (
    <span className="flex items-center gap-1 py-1">
      {[0, 150, 300].map((d) => (
        <span
          key={d}
          className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400"
          style={{ animationDelay: `${d}ms` }}
        />
      ))}
    </span>
  );
}

function Bubble({ m, spokenChars }) {
  if (m.role === "system") {
    return (
      <div className="flex justify-center">
        <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-medium text-amber-700">
          {m.text}
        </span>
      </div>
    );
  }
  const isAgent = m.role === "agent";
  const text = isAgent && m.live && !m.thinking ? m.text.slice(0, spokenChars) : m.text;
  const bubbleCls = isAgent
    ? "rounded-2xl rounded-tl-md bg-slate-100 text-slate-800"
    : m.live
      ? "rounded-2xl rounded-tr-md border border-indigo-200 bg-indigo-50 italic text-slate-600"
      : "rounded-2xl rounded-tr-md bg-indigo-600 text-white";
  return (
    <div className={`flex ${isAgent ? "justify-start" : "justify-end"}`}>
      <div className={`max-w-[85%] px-4 py-3 text-sm leading-relaxed ${bubbleCls}`}>
        {isAgent && m.topic && (
          <span className="mb-1.5 flex flex-wrap gap-1.5">
            <Badge tone="indigo">{m.topic}</Badge>
            <Badge tone={m.difficulty === "easy" ? "emerald" : "amber"}>
              {m.difficulty === "easy" ? "easy" : "follow-up"}
            </Badge>
          </span>
        )}
        {m.thinking ? (
          <TypingDots />
        ) : (
          <p>
            {text || (!isAgent && m.live ? "Speak — your words appear here…" : "")}
            {m.live && !m.thinking && (
              <span className="ml-0.5 inline-block h-4 w-[2px] animate-pulse bg-slate-400 align-middle" />
            )}
          </p>
        )}
      </div>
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
  const [messages, setMessages] = useState([]);
  const [spokenChars, setSpokenChars] = useState(0);
  const [stream, setStream] = useState(null);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);

  const wsRef = useRef(null);
  const recorderRef = useRef(null);
  const audioRef = useRef(null);
  const streamRef = useRef(null);
  const chatRef = useRef(null);
  const idRef = useRef(0);
  const proctorStopRef = useRef(null);
  const toastTimerRef = useRef(null);
  const proctorQueueRef = useRef([]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [messages, spokenChars]);

  useEffect(() => {
    let cancelled = false;
    const nextId = () => ++idRef.current;

    function showToast(msg) {
      setToast(msg);
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => setToast(null), 4000);
    }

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

    function finishSpeech() {
      setSpokenChars(Number.MAX_SAFE_INTEGER);
      setMessages((p) =>
        p.map((m) => (m.role === "agent" && m.live && !m.thinking ? { ...m, live: false } : m))
      );
      requestListening();
    }

    function playQuestion(audioUrl, text) {
      audioRef.current?.pause();
      const audio = new Audio(`${API_BASE}${audioUrl}`);
      audioRef.current = audio;
      audio.ontimeupdate = () => {
        if (audio.duration) {
          setSpokenChars(Math.ceil((audio.currentTime / audio.duration) * text.length));
        }
      };
      audio.onended = finishSpeech;
      audio.onerror = finishSpeech;
      audio.play().catch(finishSpeech);
    }

    function handleMessage(msg) {
      if (msg.type === "question") {
        const q = msg.question;
        setWsQuestion(q);
        setMessages((p) => {
          const kept = p.filter((m) => !m.thinking);
          const additions = [];
          if (q.redirect) {
            additions.push({
              id: nextId(),
              role: "system",
              text: "That was off-topic — the interviewer asks the question again.",
            });
          }
          additions.push({
            id: nextId(),
            role: "agent",
            text: q.text,
            live: true,
            topic: q.topic,
            difficulty: q.difficulty,
          });
          return [...kept, ...additions];
        });
        setSpokenChars(0);
        setStage("speaking");
        playQuestion(msg.audio_url, q.text);
      } else if (msg.type === "listening") {
        startRecording();
        setStage("listening");
        setMessages((p) => [...p, { id: nextId(), role: "user", text: "", live: true }]);
      } else if (msg.type === "partial") {
        setMessages((p) =>
          p.map((m) => (m.role === "user" && m.live ? { ...m, text: msg.text } : m))
        );
      } else if (msg.type === "answer_saved") {
        stopRecording();
        setStage("processing");
        setMessages((p) => [
          ...p.map((m) =>
            m.role === "user" && m.live ? { ...m, live: false, text: msg.text } : m
          ),
          { id: nextId(), role: "agent", text: "", live: true, thinking: true },
        ]);
      } else if (msg.type === "scoring") {
        stopRecording();
        setStage("scoring");
      } else if (msg.type === "proctor_warning") {
        showToast(msg.message);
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
      ws.onopen = () => {
        for (const p of proctorQueueRef.current.splice(0)) {
          ws.send(JSON.stringify({ type: "proctor", ...p }));
        }
      };
      ws.onerror = () => {
        if (!cancelled) setVoiceMode(false);
      };
      setVoiceMode(true);

      proctorStopRef.current = startProctoring({
        stream: media,
        send: (p) => {
          if (wsRef.current?.readyState === 1) {
            wsRef.current.send(JSON.stringify({ type: "proctor", ...p }));
          } else if (wsRef.current && wsRef.current.readyState === 0) {
            proctorQueueRef.current.push(p);
          }
        },
        sendFrame: (image) => {
          if (wsRef.current?.readyState === 1) {
            wsRef.current.send(JSON.stringify({ type: "frame", image }));
          }
        },
        warn: showToast,
      });
    }

    init();
    return () => {
      cancelled = true;
      proctorStopRef.current?.();
      proctorStopRef.current = null;
      clearTimeout(toastTimerRef.current);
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
      if (audioRef.current) {
        audioRef.current.ontimeupdate = null;
        audioRef.current.onended = null;
        audioRef.current.onerror = null;
        audioRef.current.pause();
        audioRef.current = null;
      }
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
          All answers are in. The agent is reviewing them against the job
          description — about half a minute.
        </p>
      </Card>
    );
  }

  const qTotal = q.total ?? total;
  const n = q.question_idx + 1;
  const isLast = n === qTotal;

  if (voiceMode) {
    return (
      <div className="w-full">
        {toast && (
          <div className="fixed left-1/2 top-20 z-50 -translate-x-1/2 rounded-full bg-slate-900 px-4 py-2 text-sm font-medium text-white shadow-lg">
            {toast}
          </div>
        )}
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium text-slate-700">
            Question {n} of {qTotal}
          </span>
          <span className="text-slate-400">{Math.round(((n - 1) / qTotal) * 100)}% complete</span>
        </div>
        <ProgressBar className="mt-2" value={n - 1} max={qTotal} />

        <div className="mt-6 grid gap-4 lg:h-[calc(100vh-250px)] lg:min-h-[480px] lg:grid-cols-[300px_minmax(0,1fr)_440px]">
          <AgentTile
            stage={stage}
            topic={q.topic}
            className="order-1 aspect-video lg:aspect-auto lg:h-full"
          />
          <Card className="order-3 flex min-h-0 flex-col overflow-hidden lg:order-2 lg:h-full">
            <div
              ref={chatRef}
              className="max-h-80 min-h-40 flex-1 space-y-3 overflow-y-auto p-5 lg:max-h-none"
            >
              {messages.map((m) => (
                <Bubble key={m.id} m={m} spokenChars={spokenChars} />
              ))}
            </div>
            {stage === "listening" && (
              <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3">
                <span className="text-xs text-slate-400">
                  Pauses are fine — click when you're finished.
                </span>
                <Button onClick={finishAnswer}>
                  {isLast ? "Done — finish interview" : "I'm done answering"}
                </Button>
              </div>
            )}
          </Card>
          <CameraTile
            stream={stream}
            active={stage === "listening"}
            className="order-2 aspect-video lg:order-3 lg:aspect-auto lg:h-full"
          />
        </div>
      </div>
    );
  }

  // Text fallback (no microphone)
  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium text-slate-700">
          Question {n} of {qTotal}
        </span>
        <span className="text-slate-400">{Math.round(((n - 1) / qTotal) * 100)}% complete</span>
      </div>
      <ProgressBar className="mt-2" value={n - 1} max={qTotal} />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_260px]">
        <Card className="p-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="indigo">{q.topic}</Badge>
            <Badge tone={q.difficulty === "easy" ? "emerald" : "amber"}>
              {q.difficulty === "easy" ? "easy · warm-up" : "mid · follow-up"}
            </Badge>
          </div>
          <p className="mt-4 text-xl font-medium leading-relaxed text-slate-900">{q.text}</p>
          {q.redirect && (
            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-700">
              Your last reply was off-topic — the interviewer is asking this
              question one more time.
            </div>
          )}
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
        </Card>

        <div className="space-y-4">
          <CameraTile stream={stream} active={false} className="aspect-video" />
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
    </div>
  );
}
