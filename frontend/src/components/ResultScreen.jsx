import { ArrowUpIcon, Badge, Button, Card, CheckIcon } from "./ui";

function scoreColor(score, max = 100) {
  const pct = (score / max) * 100;
  if (pct >= 70) return { text: "text-emerald-600", bar: "bg-emerald-500", label: "Strong" };
  if (pct >= 40) return { text: "text-amber-600", bar: "bg-amber-500", label: "Mixed" };
  return { text: "text-red-600", bar: "bg-red-500", label: "Needs work" };
}

export default function ResultScreen({ result, onRestart }) {
  const { questions, answers, evaluation } = result;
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
