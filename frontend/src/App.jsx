import { useState } from "react";
import { createInterview, getResult, submitAnswer } from "./api";
import InterviewScreen from "./components/InterviewScreen";
import ReadyScreen from "./components/ReadyScreen";
import ResultScreen from "./components/ResultScreen";
import SetupScreen from "./components/SetupScreen";
import { Card, Spinner } from "./components/ui";

export default function App() {
  const [screen, setScreen] = useState("setup"); // setup | ready | interview | scoring | result
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [session, setSession] = useState(null); // { id, topics, total }
  const [question, setQuestion] = useState(null);
  const [result, setResult] = useState(null);

  async function handleCreate(jd, resume) {
    setBusy(true);
    setError(null);
    try {
      const res = await createInterview(jd, resume);
      setSession({ id: res.session_id, topics: res.topics, total: res.num_questions });
      setQuestion(res.question);
      setScreen("ready");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAnswer(text) {
    setError(null);
    const isLast = question.question_idx === session.total - 1;
    if (isLast) setScreen("scoring");
    try {
      const res = await submitAnswer(session.id, text);
      if (res.done) {
        const r = await getResult(session.id);
        setResult(r);
        setScreen("result");
      } else {
        setQuestion(res.question);
      }
    } catch (e) {
      setError(e.message);
      if (isLast) setScreen("interview");
      throw e;
    }
  }

  async function handleVoiceComplete() {
    try {
      const r = await getResult(session.id);
      setResult(r);
      setScreen("result");
    } catch (e) {
      setError(e.message);
    }
  }

  function handleRestart() {
    setScreen("setup");
    setSession(null);
    setQuestion(null);
    setResult(null);
    setError(null);
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex w-full max-w-5xl items-center gap-3 px-6 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">
            N
          </div>
          <span className="text-base font-semibold text-slate-900">NeoIntelli</span>
          <span className="ml-auto text-xs font-medium text-slate-400">AI interview agent</span>
        </div>
      </header>

      <main
        className={`mx-auto w-full flex-1 px-6 py-10 ${
          screen === "interview" ? "max-w-[1560px]" : "max-w-5xl"
        }`}
      >
        {error && (
          <div className="mx-auto mb-6 max-w-2xl rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {screen === "setup" && <SetupScreen onCreate={handleCreate} busy={busy} />}

        {screen === "ready" && (
          <ReadyScreen
            topics={session.topics}
            total={session.total}
            onStart={() => {
              setError(null);
              setScreen("interview");
            }}
          />
        )}

        {screen === "interview" && (
          <InterviewScreen
            sessionId={session.id}
            question={question}
            total={session.total}
            onSubmitText={handleAnswer}
            onComplete={handleVoiceComplete}
            onError={setError}
          />
        )}

        {screen === "scoring" && (
          <Card className="mx-auto max-w-md p-10 text-center">
            <Spinner className="mx-auto h-8 w-8 text-indigo-600" />
            <h2 className="mt-6 text-lg font-semibold text-slate-900">Scoring your interview…</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-500">
              The agent is reviewing all {session?.total} answers against the job
              description. This takes about half a minute.
            </p>
          </Card>
        )}

        {screen === "result" && <ResultScreen result={result} onRestart={handleRestart} />}
      </main>

      <footer className="border-t border-slate-200 py-4 text-center text-xs text-slate-400">
        NeoIntelli — practice interviews powered by LangGraph, Deepgram &amp; Qwen
      </footer>
    </div>
  );
}
