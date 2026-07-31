const BASE = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

async function request(path, options = {}) {
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
  } catch {
    throw new Error("Cannot reach the interview server. Is the backend running on port 8000?");
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body.detail) detail = body.detail;
    } catch {
      // non-JSON error body, keep the status text
    }
    throw new Error(detail);
  }
  return res.json();
}

export function createInterview(jd, resume) {
  return request("/interviews", { method: "POST", body: JSON.stringify({ jd, resume }) });
}

export function submitAnswer(sessionId, answer) {
  return request(`/interviews/${sessionId}/answer`, {
    method: "POST",
    body: JSON.stringify({ answer }),
  });
}

export function getResult(sessionId) {
  return request(`/interviews/${sessionId}/result`);
}
