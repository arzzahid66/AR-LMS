import { describe, expect, it, vi } from "vitest";
import { createRefresher } from "./single-flight";

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

describe("createRefresher (one refresh at a time per session)", () => {
  it("shares one in-flight call between concurrent callers with the same token", async () => {
    const refresh = createRefresher<string>(1000);
    const d = deferred<string>();
    const run = vi.fn(() => d.promise);
    const a = refresh("rt-1", run);
    const b = refresh("rt-1", run);
    d.resolve("pair-2");
    expect(await a).toBe("pair-2");
    expect(await b).toBe("pair-2");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("gives late callers with the old token the same result during the grace time, then calls again", async () => {
    let clock = 0;
    const refresh = createRefresher<string>(1000, () => clock);
    const run = vi.fn(async () => `pair-${run.mock.calls.length}`);
    expect(await refresh("rt-1", run)).toBe("pair-1");
    clock = 999;
    expect(await refresh("rt-1", run)).toBe("pair-1");
    expect(run).toHaveBeenCalledTimes(1);
    clock = 2001;
    expect(await refresh("rt-1", run)).toBe("pair-2");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("keeps different tokens (sessions, schools) apart", async () => {
    const refresh = createRefresher<string>(1000);
    const run = vi.fn(async () => "x");
    await Promise.all([refresh("al-noor:rt", run), refresh("city-grammar:rt", run)]);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not remember a thrown error", async () => {
    const refresh = createRefresher<string>(1000);
    await expect(refresh("rt", () => Promise.reject(new Error("down")))).rejects.toThrow("down");
    expect(await refresh("rt", async () => "ok")).toBe("ok");
  });
});
