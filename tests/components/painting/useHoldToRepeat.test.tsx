import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { useHoldToRepeat } from "@/components/painting/useHoldToRepeat";

function Pad({ onFire, intervalMs }: { onFire: () => void; intervalMs: number }): JSX.Element {
  const handlers = useHoldToRepeat(onFire, intervalMs);
  return <div data-testid="pad" {...handlers} />;
}

describe("useHoldToRepeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a plain click (press + release) fires exactly once", () => {
    const onFire = vi.fn();
    render(<Pad onFire={onFire} intervalMs={5000} />);
    const pad = screen.getByTestId("pad");
    fireEvent.mouseDown(pad, { button: 0 });
    fireEvent.mouseUp(pad, { button: 0 });
    fireEvent.click(pad, { button: 0 });
    act(() => vi.advanceTimersByTime(60_000));
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("fires on press, then once per interval while held", () => {
    const onFire = vi.fn();
    render(<Pad onFire={onFire} intervalMs={5000} />);
    fireEvent.mouseDown(screen.getByTestId("pad"), { button: 0 });
    expect(onFire).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(4999));
    expect(onFire).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1));
    expect(onFire).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(10_000));
    expect(onFire).toHaveBeenCalledTimes(4);
  });

  it("releasing the button stops the repeat", () => {
    const onFire = vi.fn();
    render(<Pad onFire={onFire} intervalMs={5000} />);
    const pad = screen.getByTestId("pad");
    fireEvent.mouseDown(pad, { button: 0 });
    act(() => vi.advanceTimersByTime(5000));
    fireEvent.mouseUp(pad, { button: 0 });
    act(() => vi.advanceTimersByTime(60_000));
    expect(onFire).toHaveBeenCalledTimes(2);
  });

  it("leaving the element stops the repeat", () => {
    const onFire = vi.fn();
    render(<Pad onFire={onFire} intervalMs={5000} />);
    const pad = screen.getByTestId("pad");
    fireEvent.mouseDown(pad, { button: 0 });
    fireEvent.mouseLeave(pad);
    act(() => vi.advanceTimersByTime(60_000));
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("the window losing focus stops the repeat (alt-tab while holding)", () => {
    const onFire = vi.fn();
    render(<Pad onFire={onFire} intervalMs={5000} />);
    fireEvent.mouseDown(screen.getByTestId("pad"), { button: 0 });
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    act(() => vi.advanceTimersByTime(60_000));
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("the tab becoming hidden stops the repeat", () => {
    const onFire = vi.fn();
    render(<Pad onFire={onFire} intervalMs={5000} />);
    fireEvent.mouseDown(screen.getByTestId("pad"), { button: 0 });
    const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => vi.advanceTimersByTime(60_000));
    spy.mockRestore();
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("a non-left button never fires", () => {
    const onFire = vi.fn();
    render(<Pad onFire={onFire} intervalMs={5000} />);
    const pad = screen.getByTestId("pad");
    fireEvent.mouseDown(pad, { button: 2 });
    fireEvent.mouseDown(pad, { button: 1 });
    act(() => vi.advanceTimersByTime(60_000));
    expect(onFire).not.toHaveBeenCalled();
  });

  it("unmounting while held stops the repeat", () => {
    const onFire = vi.fn();
    const { unmount } = render(<Pad onFire={onFire} intervalMs={5000} />);
    fireEvent.mouseDown(screen.getByTestId("pad"), { button: 0 });
    unmount();
    act(() => vi.advanceTimersByTime(60_000));
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("a second press while held does not stack a second timer", () => {
    const onFire = vi.fn();
    render(<Pad onFire={onFire} intervalMs={5000} />);
    const pad = screen.getByTestId("pad");
    fireEvent.mouseDown(pad, { button: 0 });
    fireEvent.mouseDown(pad, { button: 0 });
    expect(onFire).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(5000));
    expect(onFire).toHaveBeenCalledTimes(3);
  });

  it("the repeat calls the latest callback after a re-render", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Pad onFire={first} intervalMs={5000} />);
    fireEvent.mouseDown(screen.getByTestId("pad"), { button: 0 });
    rerender(<Pad onFire={second} intervalMs={5000} />);
    act(() => vi.advanceTimersByTime(5000));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
