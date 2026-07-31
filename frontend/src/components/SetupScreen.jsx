import { useState } from "react";
import { Button, Card, Spinner } from "./ui";

const textareaCls =
  "mt-2 h-64 w-full resize-none rounded-xl border border-slate-300 bg-white p-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100";

export default function SetupScreen({ onCreate, busy }) {
  const [jd, setJd] = useState("");
  const [resume, setResume] = useState("");
  const ready = jd.trim().length > 0 && resume.trim().length > 0;

  return (
    <div>
      <div className="text-center">
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
          Rehearse the interview before it happens
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-slate-500">
          Paste the job description and your resume. The agent derives 5 topics
          and asks 10 questions — an easy opener per topic, then a follow-up
          built live from your answer.
        </p>
      </div>

      <Card className="mt-10 p-6 sm:p-8">
        <div className="grid gap-6 md:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            Job description
            <textarea
              value={jd}
              onChange={(e) => setJd(e.target.value)}
              placeholder="Paste the job description here…"
              className={textareaCls}
              disabled={busy}
            />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Your resume
            <textarea
              value={resume}
              onChange={(e) => setResume(e.target.value)}
              placeholder="Paste your resume here…"
              className={textareaCls}
              disabled={busy}
            />
          </label>
        </div>

        <div className="mt-6 flex flex-col items-center gap-3">
          <Button disabled={!ready || busy} onClick={() => onCreate(jd.trim(), resume.trim())} className="px-8">
            {busy ? (
              <>
                <Spinner /> Preparing your interview…
              </>
            ) : (
              "Analyze & prepare interview"
            )}
          </Button>
          <p className="text-xs text-slate-400">
            {busy
              ? "Reading both documents and framing your questions — about 30 seconds."
              : "Takes about 30 seconds to analyze."}
          </p>
        </div>
      </Card>
    </div>
  );
}
