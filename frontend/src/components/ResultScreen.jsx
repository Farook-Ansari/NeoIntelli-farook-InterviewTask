import { ArrowUpIcon, Badge, Button, Card, CheckIcon } from "./ui";

const PROCTOR_LABELS = {
  left_interview: "Left the interview tab",
  no_face: "Face not visible",
  multiple_faces: "More than one person",
  looking_away: "Looking away",
  multiple_voices: "Second voice detected",
  face_check_unavailable: "Face check unavailable",
};
const SEVERE_EVENTS = new Set(["multiple_faces", "multiple_voices"]);
const MINOR_EVENTS = new Set(["left_interview", "no_face", "looking_away"]);

function formatT(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function IntegrityCard({ proctoring, malpractice }) {
  const events = proctoring?.events ?? [];
  const counts = {};
  let awayMs = 0;
  for (const e of events) {
    counts[e.event] = (counts[e.event] ?? 0) + 1;
    if (e.event === "left_interview") awayMs += e.duration_ms ?? 0;
  }
  const severe = events.filter((e) => SEVERE_EVENTS.has(e.event)).length;
  const minor = events.filter((e) => MINOR_EVENTS.has(e.event)).length;
  const level =
    severe > 0 || minor > 4
      ? { label: "Suspicious", cls: "bg-red-50 text-red-700", border: "border-red-200" }
      : minor > 0
        ? { label: "Minor concerns", cls: "bg-amber-50 text-amber-700", border: "border-amber-200" }
        : { label: "Clean", cls: "bg-emerald-50 text-emerald-700", border: "border-slate-200" };
  const flagged = events.filter((e) => e.event !== "face_check_unavailable");
  const snapshots = flagged.filter((e) => e.image);

  return (
    <Card className={`mt-6 p-6 ${level.border}`}>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold text-slate-900">Integrity report</h3>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${level.cls}`}>
          {level.label}
        </span>
        {counts.face_check_unavailable && (
          <span className="text-xs text-slate-400">face check was unavailable</span>
        )}
      </div>

      {flagged.length === 0 && malpractice.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">
          No violations detected — the candidate stayed on the tab, on camera,
          and no second voice was heard.
        </p>
      ) : (
        <>
          {malpractice.length > 0 && (
            <ul className="mt-3 space-y-2 text-sm leading-relaxed text-red-700">
              {malpractice.map((m) => (
                <li key={m} className="flex gap-2">
                  <span className="mt-0.5 shrink-0 font-semibold">!</span>
                  {m}
                </li>
              ))}
            </ul>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            {Object.entries(counts)
              .filter(([k]) => k !== "face_check_unavailable")
              .map(([k, n]) => (
                <span
                  key={k}
                  className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700"
                >
                  {PROCTOR_LABELS[k] ?? k} ×{n}
                  {k === "left_interview" && awayMs > 0 && ` (${Math.round(awayMs / 1000)}s total)`}
                </span>
              ))}
          </div>

          {snapshots.length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-semibold text-slate-700">Evidence</p>
              <div className="mt-2 flex flex-wrap gap-3">
                {snapshots.map((e, i) => (
                  <figure key={i} className="w-32">
                    <img
                      src={e.image}
                      alt={`${PROCTOR_LABELS[e.event]} at ${formatT(e.t)}`}
                      className="aspect-video w-32 rounded-lg border border-slate-200 object-cover"
                    />
                    <figcaption className="mt-1 text-[11px] leading-tight text-slate-500">
                      {PROCTOR_LABELS[e.event]} · {formatT(e.t)} · Q{(e.question_idx ?? 0) + 1}
                    </figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4">
            <p className="text-xs font-semibold text-slate-700">Timeline</p>
            <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
              {flagged.map((e, i) => (
                <li key={i} className="flex gap-2">
                  <span className="w-10 shrink-0 font-mono text-slate-400">{formatT(e.t)}</span>
                  <span>
                    {PROCTOR_LABELS[e.event] ?? e.event} — during Q{(e.question_idx ?? 0) + 1}
                    {e.duration_ms ? ` (${Math.round(e.duration_ms / 1000)}s)` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </Card>
  );
}

function scoreColor(score, max = 100) {
  const pct = (score / max) * 100;
  if (pct >= 70) return { text: "text-emerald-600", bar: "bg-emerald-500", label: "Strong" };
  if (pct >= 40) return { text: "text-amber-600", bar: "bg-amber-500", label: "Mixed" };
  return { text: "text-red-600", bar: "bg-red-500", label: "Needs work" };
}

export default function ResultScreen({ result, onRestart }) {
  const { questions, answers, evaluation, proctoring } = result;
  const answerByIdx = Object.fromEntries(answers.map((a) => [a.question_idx, a.transcript]));
  const evalByIdx = Object.fromEntries(
    evaluation.per_question.map((p) => [p.question_idx, p])
  );
  const overall = scoreColor(evaluation.overall_score);

  return (
    <div className="mx-auto max-w-4xl">
      <Card className="p-8">
        <div className="grid items-center gap-8 md:grid-cols-[200px_1fr]">
          <div className="text-center">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
              Overall score
            </p>
            <p className={`mt-1 text-6xl font-semibold tracking-tight ${overall.text}`}>
              {evaluation.overall_score}
            </p>
            <p className="text-sm text-slate-400">out of 100</p>
            <div className="mx-auto mt-3 h-1.5 w-32 overflow-hidden rounded-full bg-slate-200">
              <div
                className={`h-full rounded-full ${overall.bar}`}
                style={{ width: `${evaluation.overall_score}%` }}
              />
            </div>
            <p className={`mt-2 text-sm font-medium ${overall.text}`}>{overall.label}</p>
          </div>
          <div>
            <h2 className="text-xl font-semibold text-slate-900">Interview complete</h2>
            <p className="mt-3 leading-relaxed text-slate-600">{evaluation.summary}</p>
          </div>
        </div>
      </Card>

      {proctoring && (
        <IntegrityCard proctoring={proctoring} malpractice={evaluation.malpractice ?? []} />
      )}

      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <Card className="p-6">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-emerald-700">
            <CheckIcon /> Strengths
          </h3>
          <ul className="mt-3 space-y-2.5 text-sm leading-relaxed text-slate-600">
            {evaluation.strengths.map((s) => (
              <li key={s} className="flex gap-2">
                <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                {s}
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-6">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-700">
            <ArrowUpIcon /> Areas to improve
          </h3>
          <ul className="mt-3 space-y-2.5 text-sm leading-relaxed text-slate-600">
            {evaluation.improvements.map((s) => (
              <li key={s} className="flex gap-2">
                <ArrowUpIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                {s}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <h3 className="mt-10 text-lg font-semibold text-slate-900">Question review</h3>
      <div className="mt-4 space-y-4">
        {questions.map((q, i) => {
          const ev = evalByIdx[i];
          const tone = ev ? scoreColor(ev.score, 10) : null;
          return (
            <Card key={i} className="p-5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-slate-400">Q{i + 1}</span>
                <Badge tone="indigo">{q.topic}</Badge>
                <Badge tone={q.difficulty === "easy" ? "emerald" : "amber"}>{q.difficulty}</Badge>
                {ev && (
                  <span className={`ml-auto text-sm font-semibold ${tone.text}`}>
                    {ev.score}/10
                  </span>
                )}
              </div>
              <p className="mt-3 font-medium text-slate-900">{q.text}</p>
              {ev && <p className="mt-2 text-sm leading-relaxed text-slate-500">{ev.feedback}</p>}
              <details className="mt-3">
                <summary className="cursor-pointer text-xs font-medium text-indigo-600 hover:text-indigo-500">
                  Your answer
                </summary>
                <p className="mt-2 rounded-lg bg-slate-50 p-3 text-sm leading-relaxed text-slate-600">
                  {answerByIdx[i] || "(no answer)"}
                </p>
              </details>
            </Card>
          );
        })}
      </div>

      <div className="mt-10 flex justify-center">
        <Button onClick={onRestart} variant="secondary" className="px-8">
          Start a new interview
        </Button>
      </div>
    </div>
  );
}
