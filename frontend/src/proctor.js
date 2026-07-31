// In-browser proctoring, kept deliberately simple:
// 1. Tab/window focus tracking (with an evidence frame captured at the moment
//    of leaving) — reported as violations.
// 2. A webcam frame every ~2.5s, shipped to the backend, where a vision model
//    checks presence / person count / eyes-on-screen.

const FRAME_EVERY_MS = 2500;
const MIN_AWAY_MS = 1500;

export function startProctoring({ stream, send, sendFrame, warn }) {
  let awayStart = null;
  let awayFrame = null;
  let timer = null;
  let videoEl = null;
  const canvas = document.createElement("canvas");

  if (stream?.getVideoTracks().length) {
    videoEl = document.createElement("video");
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.srcObject = stream;
    videoEl.play().catch(() => {});
  }

  function captureFrame() {
    if (!videoEl?.videoWidth) return undefined;
    canvas.width = 320;
    canvas.height = Math.round((320 * videoEl.videoHeight) / videoEl.videoWidth);
    canvas.getContext("2d").drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.6);
  }

  // --- tab / window focus tracking ---------------------------------------
  function beginAway() {
    if (awayStart !== null) return;
    awayStart = Date.now();
    // capture NOW — this frame shows the candidate at the moment of leaving
    awayFrame = captureFrame();
  }
  function endAway() {
    if (awayStart === null) return;
    const duration = Date.now() - awayStart;
    const image = awayFrame;
    awayStart = null;
    awayFrame = null;
    if (duration >= MIN_AWAY_MS) {
      send({ event: "left_interview", duration_ms: duration, image });
      warn("Please stay on the interview tab.");
    }
  }
  const onVisibility = () => (document.hidden ? beginAway() : endAway());
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("blur", beginAway);
  window.addEventListener("focus", endAway);

  // --- frame shipping -----------------------------------------------------
  timer = setInterval(() => {
    if (document.hidden) return; // tab-leave tracking covers this window
    const frame = captureFrame();
    if (frame) sendFrame(frame);
  }, FRAME_EVERY_MS);

  return function stop() {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("blur", beginAway);
    window.removeEventListener("focus", endAway);
    if (timer) clearInterval(timer);
    if (videoEl) {
      videoEl.srcObject = null;
      videoEl = null;
    }
  };
}
