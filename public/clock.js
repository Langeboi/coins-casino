// The server's clock, shared by the live tables (crash, mega roulette, roulette). Loaded before the games.
// Each answer from the server gives one estimate of (server time - our time). Taking the newest estimate as
// it comes made the animations jump: an answer that was slow on the way back (a busy server, a long-poll
// that waited, a hiccup on the network) is off by up to half its round trip, so the rocket or the wheel
// skipped forwards or backwards by tens to hundreds of ms on every poll.
// Here the best estimate is the one with the shortest round trip in the last minute, and the clock we hand
// out moves towards it gently (at most 5% faster or slower than real time) and never goes backwards.
const serverClock = (() => {
  const local = () => performance.timeOrigin + performance.now(); // sub-ms and immune to system clock changes
  const samples = [];
  let target = null, applied = 0, lastLocal = 0, lastOut = -Infinity;
  return {
    mark: local,
    // t0 / t1: mark() before the request and after the answer. heldMs: how long a long-poll was held
    // open on the server before it answered (not network time).
    sample(serverTime, t0, t1, heldMs = 0) {
      if (!Number.isFinite(serverTime)) return;
      const net = Math.max(0, t1 - t0 - Math.min(Math.max(0, heldMs || 0), t1 - t0));
      samples.push({ off: serverTime + net / 2 - t1, err: net / 2, at: t1 });
      while (samples.length > 20 || (samples.length > 1 && samples[0].at < t1 - 60_000)) samples.shift();
      const best = samples.reduce((a, b) => (b.err <= a.err ? b : a));
      // First sample, or way off (the computer slept, the clock was changed): jump straight there.
      if (target === null || Math.abs(best.off - applied) > 1000) { applied = best.off; lastOut = -Infinity; }
      target = best.off;
    },
    now() {
      const t = local();
      if (target !== null && applied !== target) {
        const step = Math.max(0, t - lastLocal) * 0.05;
        applied += Math.max(-step, Math.min(step, target - applied));
      }
      lastLocal = t;
      const out = Math.max(t + applied, lastOut);
      lastOut = out;
      return out;
    },
  };
})();
