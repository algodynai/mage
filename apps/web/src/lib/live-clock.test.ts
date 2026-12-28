import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLiveClock } from "./live-clock";

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000 });
});

afterEach(() => {
  vi.useRealTimers();
});

it("keeps initial value while inactive, updates immediately on activation, ticks every 1 s, retains last value on pause, and cleans up on dispose", () => {
  let dispose!: () => void;
  const { now, setLive } = createRoot((cleanup) => {
    dispose = cleanup;
    const [live, setLive] = createSignal(false);
    const now = createLiveClock(live);
    return { now, setLive };
  });

  try {
    expect(now()).toBe(1_000);
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(4_500);
    expect(now()).toBe(1_000);

    setLive(true);
    expect(now()).toBe(5_500);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(999);
    expect(now()).toBe(5_500);

    vi.advanceTimersByTime(1);
    expect(now()).toBe(6_500);

    vi.advanceTimersByTime(2_000);
    expect(now()).toBe(8_500);

    vi.advanceTimersByTime(250);
    setLive(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(now()).toBe(8_500);

    vi.advanceTimersByTime(3_000);
    expect(now()).toBe(8_500);

    setLive(true);
    expect(now()).toBe(11_750);
    expect(vi.getTimerCount()).toBe(1);

    dispose();
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(2_000);
    expect(now()).toBe(11_750);
  } finally {
    dispose();
  }
});

it("starts ticking immediately when created with live initially true", () => {
  let dispose!: () => void;
  const now = createRoot((cleanup) => {
    dispose = cleanup;
    return createLiveClock(() => true);
  });

  try {
    expect(now()).toBe(1_000);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(1_000);
    expect(now()).toBe(2_000);
  } finally {
    dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});
