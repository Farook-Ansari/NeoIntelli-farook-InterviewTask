import { Badge, Button, Card, CheckIcon } from "./ui";

export default function ReadyScreen({ topics, total, onStart }) {
  return (
    <Card className="mx-auto max-w-2xl p-8">
      <div className="text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
          <CheckIcon className="h-6 w-6" />
        </div>
        <h2 className="mt-4 text-2xl font-semibold text-slate-900">Your interview is ready</h2>
        <p className="mt-2 text-slate-500">
          {total} questions across {topics.length} topics — an easy opener
          first, then a follow-up built from your answer.
        </p>
      </div>

      <ol className="mt-8 space-y-3">
        {topics.map((topic, i) => (
          <li
            key={topic}
            className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-semibold text-white">
              {i + 1}
            </span>
            <span className="text-sm font-medium text-slate-800">{topic}</span>
            <span className="ml-auto flex shrink-0 gap-1.5">
              <Badge tone="emerald">easy</Badge>
              <Badge tone="amber">follow-up</Badge>
            </span>
          </li>
        ))}
      </ol>

      <div className="mt-8 flex flex-col items-center gap-3">
        <Button onClick={onStart} className="px-10">
          Start interview
        </Button>
        <p className="text-xs text-slate-400">
          Your camera and microphone turn on — the interviewer speaks each
          question out loud and listens to your answer.
        </p>
      </div>
    </Card>
  );
}
