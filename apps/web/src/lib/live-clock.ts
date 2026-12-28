import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";

/** Reactive `Date.now()` timestamp that ticks every second while `live()` is true. */
export function createLiveClock(live: Accessor<boolean>): Accessor<number> {
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!live()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    onCleanup(() => clearInterval(timer));
  });
  return now;
}
