import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// public/sw.js run against a fake worker scope.
const CODE = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
const CHILD = "/parent/attendance?child=0192f0a1-1111-7222-8333-444455556666";
const PAYLOAD = { v: 1, title: "Al Noor School", body: "Ali: present", icon: "/media/logo.png", url: CHILD, tag: "attendance-0192f0a1-2026-12-26", date: "2026-12-26" };

type Open = { url: string; focus: () => Promise<unknown>; navigate: (url: string) => Promise<unknown> };

function worker(windows: Open[] = []) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const showNotification = vi.fn(async () => {});
  const openWindow = vi.fn(async () => {});
  const self = {
    location: new URL("https://school.test/sw.js?o=al-noor%3Au1&n=Al%20Noor&b=Open%20the%20app"),
    skipWaiting: vi.fn(),
    registration: { showNotification },
    clients: { matchAll: async () => windows, openWindow },
    addEventListener: (type: string, run: (event: unknown) => void) => (listeners[type] = run),
  };
  runInNewContext(CODE, { self, URL });
  const fire = async (type: string, event: Record<string, unknown>) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners[type]!({ waitUntil: (p: Promise<unknown>) => (done = p), ...event });
    await done;
  };
  const push = async (payload: unknown) => {
    await fire("push", { data: { json: () => (typeof payload === "string" ? JSON.parse(payload) : payload) } });
    return showNotification.mock.lastCall as unknown as [string, Record<string, unknown>];
  };
  const click = async (url: unknown) => {
    await fire("notificationclick", { notification: { close: vi.fn(), data: { url } } });
    return openWindow.mock.lastCall as unknown as [string] | undefined;
  };
  return { listeners, push, click, openWindow };
}

describe("service worker", () => {
  it("listens for push only: no fetch handler and no cache", () => {
    expect(Object.keys(worker().listeners).sort()).toEqual(["notificationclick", "push", "pushsubscriptionchange"]);
    expect(CODE).not.toMatch(/caches\.|indexedDB|addEventListener\("fetch"/);
  });

  it("shows the school's alert, replacing the day's earlier one", async () => {
    const [title, options] = await worker().push(PAYLOAD);
    expect(title).toBe("Al Noor School");
    expect(options).toMatchObject({ body: "Ali: present", icon: "/media/logo.png", tag: PAYLOAD.tag, renotify: true, data: { url: CHILD } });
  });

  it.each([null, "//evil.example/a.png", "https://evil.example/a.png", "/\\evil.example/a.png", "/mock/logos/al-noor.svg"])(
    "uses the school's app icon instead of %s",
    async (icon) => {
      const [, options] = await worker().push({ ...PAYLOAD, icon });
      expect(options.icon).toBe("/manifest/al-noor/icon/192");
    },
  );

  it.each(["not json", { ...PAYLOAD, v: 2 }, { ...PAYLOAD, url: "https://evil.example/" }, { ...PAYLOAD, url: "/parent/fees" }, { ...PAYLOAD, title: "" }])(
    "shows only the plain school text for a payload it does not expect (%#)",
    async (bad) => {
      const [title, options] = await worker().push(bad);
      expect(title).toBe("Al Noor");
      expect(options).toMatchObject({ body: "Open the app", data: { url: "/parent" } });
    },
  );

  it("opens that child's attendance on this site, and nothing else", async () => {
    expect((await worker().click(CHILD))![0]).toBe(`https://school.test${CHILD}`);
    for (const url of ["https://evil.example/", "//evil.example", "/admin", undefined]) {
      expect((await worker().click(url))![0]).toBe("https://school.test/parent");
    }
  });

  it("carries the school's one-colour badge", async () => {
    const [, options] = await worker().push(PAYLOAD);
    expect(options.badge).toBe("/manifest/al-noor/icon/badge");
  });

  it("focuses a window already there and loads it again", async () => {
    const focus = vi.fn(async () => {});
    const navigate = vi.fn(async () => {});
    const w = worker([{ url: `https://school.test${CHILD}`, focus, navigate }]);
    await w.click(CHILD);
    expect(focus).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(`https://school.test${CHILD}`);
    expect(w.openWindow).not.toHaveBeenCalled();
  });

  it("opens a new window when the old one cannot be reloaded", async () => {
    const w = worker([{ url: `https://school.test${CHILD}`, focus: async () => {}, navigate: async () => Promise.reject(new TypeError()) }]);
    await w.click(CHILD);
    expect(w.openWindow).toHaveBeenCalledWith(`https://school.test${CHILD}`);
  });
});
