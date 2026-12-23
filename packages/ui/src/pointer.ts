/**
 * A list's rows follow the pointer only when it moves. A list that opens
 * under a resting pointer — the search window, a path's list — gets pointer
 * events for it (the browser updates the hover), and the row there must not
 * become the current one: `Enter` takes the first row (09 §3.2). The first
 * event only notes where the pointer is.
 */
export function pointerMoved(): (e: { clientX: number; clientY: number }) => boolean {
  let last: { x: number; y: number } | null = null;
  return (e) => {
    const was = last;
    last = { x: e.clientX, y: e.clientY };
    return was !== null && (was.x !== e.clientX || was.y !== e.clientY);
  };
}

/** A click belongs to a series while it comes this soon and this near (ms, CSS px): the usual double click. */
const SERIES = { ms: 500, px: 5 };

/** Before anyone else on the page. As an object: Node, for the tests, takes no boolean back. */
const FIRST = { capture: true };

/**
 * The rest of a series of clicks whose first one has made a choice and shut
 * the list it was made in: a double click out of habit would land on what was
 * under the list — on the canvas it lets the choice go (09 §3.2). The first
 * click's own events pass; one elsewhere, or later, or after the pointer has
 * been away, is a click of its own, as the browser counts them.
 */
export function dropSeries(first: { clientX: number; clientY: number }): void {
  const events = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'] as const;
  let again = false;
  let timer: ReturnType<typeof setTimeout>;
  const near = (e: MouseEvent) =>
    Math.hypot(e.clientX - first.clientX, e.clientY - first.clientY) <= SERIES.px;
  const stop = () => {
    clearTimeout(timer);
    for (const name of events) window.removeEventListener(name, drop, FIRST);
    window.removeEventListener('pointermove', left, FIRST);
  };
  const left = (e: MouseEvent) => {
    if (!near(e)) stop();
  };
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(stop, SERIES.ms);
  };
  const drop = (e: MouseEvent) => {
    if (e.type === 'pointerdown') {
      again = near(e);
      if (!again) return stop();
      wait();
    }
    if (!again) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const name of events) window.addEventListener(name, drop, FIRST);
  window.addEventListener('pointermove', left, FIRST);
  wait();
}
