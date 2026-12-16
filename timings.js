// No selected text, URLs, keys, error strings or document identifiers.
export const TIMINGS_KEY = "translationTimings";
export const TIMINGS_LIMIT = 30;

export function startTiming(start = performance.now()) {
  let sent, received, written;
  const elapsed = time => time == null ? null : Math.max(0, Math.round(time - start));
  return {
    request(time) { sent = time; },
    receive() { received ??= performance.now(); },
    write() { written ??= performance.now(); },
    finish(success, refresh) {
      // Missing credentials, invalid input and cancelled requests aren't API samples.
      if (!success && sent == null) return null;
      const first = elapsed(written);
      const prepare = elapsed(sent);
      const wait = received == null || sent == null ? null : elapsed(received) - prepare;
      return {
        kind: !success ? "error" : sent == null ? "cache" : refresh ? "retry" : "api",
        prepare, wait, first, total: elapsed(performance.now()),
      };
    },
  };
}

export function medianFirst(rows) {
  const samples = rows.filter(row => (row.kind === "api" || row.kind === "retry") &&
    Number.isFinite(row.first)).map(row => row.first).sort((a, b) => a - b);
  if (!samples.length) return null;
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 ? samples[mid] : Math.round((samples[mid - 1] + samples[mid]) / 2);
}

export async function saveTiming(row) {
  if (!row) return;
  try {
    if (chrome.extension.inIncognitoContext) return;
    // Serialise concurrent PDF tabs. Never wait for local storage on the render path.
    await navigator.locks.request(TIMINGS_KEY, async () => {
      const { [TIMINGS_KEY]: history = [] } = await chrome.storage.local.get(TIMINGS_KEY);
      await chrome.storage.local.set({ [TIMINGS_KEY]: [row, ...history].slice(0, TIMINGS_LIMIT) });
    });
  } catch {
    // The result remains usable if the tab closes or storage is unavailable.
  }
}
