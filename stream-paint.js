// The transport supplies cumulative text. Paint the first part immediately,
// coalesce later deltas and never leave final output behind a throttled frame.
export function streamPaint(paint) {
  let frame = 0, latest;
  function cancel() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }
  function update(value, final = false) {
    const first = latest === undefined;
    latest = value;
    if (first || final) {
      cancel();
      return paint(value, final);
    }
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      paint(latest, false);
    });
  }
  return { update, cancel, get latest() { return latest; } };
}
