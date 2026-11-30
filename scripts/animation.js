// Animation frames may stop in background tabs. Timers bound every wait and
// release its scheduled frame so transitions cannot retain overlays forever.
export function waitForTransitionResource(promise, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Transition resource loading timed out.")), timeout);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

export function animateProgress(duration, update, isActive = () => true, { maxFrameStep = Infinity } = {}) {
  return new Promise((resolve, reject) => {
    let frame;
    let timer;
    let settled = false;
    let previousFrame;
    let elapsed = 0;
    const paced = Number.isFinite(maxFrameStep) && maxFrameStep > 0;
    const finish = (completed, error) => {
      if (settled) return;
      settled = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(completed);
    };
    const start = performance.now();
    const step = (timestamp, complete = false) => {
      if (settled) return;
      try {
        if (!isActive()) { finish(false); return; }
        if (paced) {
          if (previousFrame !== undefined) elapsed += Math.min(maxFrameStep, Math.max(0, timestamp - previousFrame));
          previousFrame = timestamp;
        } else elapsed = timestamp - start;
        const progress = complete || duration <= 0 ? 1 : Math.min(1, Math.max(0, elapsed / duration));
        update(progress);
        if (progress >= 1) finish(true);
        else frame = requestAnimationFrame(step);
      } catch (error) {
        finish(false, error);
      }
    };
    // Loading stalls must not use up a paced animation, while hidden/stalled
    // tabs still get a bounded cleanup deadline.
    const timeout = paced ? Math.max(5000, duration * 4 + 100) : Math.max(0, duration) + 100;
    timer = setTimeout(() => step(performance.now(), true), timeout);
    frame = requestAnimationFrame(step);
  });
}

export function waitForRenderFrames(count = 2) {
  return new Promise((resolve) => {
    let frame;
    let remaining = Math.max(1, count);
    const finish = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      resolve();
    };
    const step = () => {
      if (--remaining <= 0) finish();
      else frame = requestAnimationFrame(step);
    };
    const timer = setTimeout(finish, 100);
    frame = requestAnimationFrame(step);
  });
}
