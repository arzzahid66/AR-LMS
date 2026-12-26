import { afterEach, describe, expect, it, vi } from "vitest";
import { endPhone, keyBytes, markSigningOut, needsHomeScreen, ownerOf, phoneState, sameKey, syncPhone, turnOn, workerUrl, type Worker } from "@/lib/parent/push";

const KEY = "BEl62iUYgUivxIkv69yViEuiBIa40HI80Y_X_4PLbXqDQ5Mxv9-hGGaBGgj3q5rN4FxYmk4cVd0wAq1y8oIOzCE";
const A: Worker = { owner: "al-noor:a", name: "Al Noor", body: "Open the app" };
const B: Worker = { ...A, owner: "al-noor:b" };

/** A browser with one service worker registration and a fake push manager: no push service is called. */
function browser({ owner, permission = "granted" as NotificationPermission, key = KEY, subscribed = true } = {} as { owner?: string; permission?: NotificationPermission; key?: string; subscribed?: boolean }) {
  const log: string[] = [];
  let scriptURL = owner ? `https://school.test${workerUrl({ ...A, owner })}` : "";
  let sub: ReturnType<typeof make> | null = null;
  const make = (serverKey: Uint8Array) => ({
    endpoint: "https://fcm.googleapis.com/fcm/send/one",
    options: { applicationServerKey: serverKey.buffer, userVisibleOnly: true },
    toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/one", keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: async () => {
      log.push("unsubscribe");
      sub = null;
      return true;
    },
  });
  if (owner && subscribed) sub = make(keyBytes(key));
  const registration = {
    get active() {
      return { scriptURL };
    },
    installing: null,
    waiting: null,
    unregister: async () => (log.push("unregister"), true),
    getNotifications: async () => [{ close: () => log.push("closeShown") }],
    pushManager: {
      getSubscription: async () => sub,
      subscribe: async (o: { applicationServerKey: Uint8Array }) => {
        log.push("subscribe");
        return (sub = make(o.applicationServerKey));
      },
    },
  };
  vi.stubGlobal("navigator", {
    userAgent: "Android",
    platform: "Linux",
    maxTouchPoints: 5,
    serviceWorker: {
      getRegistration: async () => (scriptURL ? registration : undefined),
      register: async (url: string) => {
        log.push("register");
        scriptURL = `https://school.test${url}`;
      },
      ready: Promise.resolve(registration),
    },
  });
  const notification = { permission, requestPermission: async () => (log.push("ask"), notification.permission) };
  vi.stubGlobal("Notification", notification);
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("window", { PushManager: {}, Notification: notification, matchMedia: () => ({ matches: false }) });
  return { log, registration, sub: () => sub };
}

afterEach(() => vi.unstubAllGlobals());

describe("keys and addresses", () => {
  it("compares the browser's key with the server's", () => {
    expect(keyBytes(KEY)).toHaveLength(65);
    expect(sameKey(keyBytes(KEY).buffer, KEY)).toBe(true);
    expect(sameKey(keyBytes("AAAA").buffer, KEY)).toBe(false);
    expect(sameKey(null, KEY)).toBe(false);
  });
  it("puts the login in the worker's address, never a school switch", () => {
    const url = new URL(workerUrl(A), "https://school.test");
    expect(url.pathname).toBe("/sw.js");
    expect(url.searchParams.get("o")).toBe("al-noor:a");
    expect(url.searchParams.has("school")).toBe(false);
    const { registration } = browser({ owner: "al-noor:a" });
    expect(ownerOf(registration as unknown as ServiceWorkerRegistration)).toBe("al-noor:a");
  });
  it("knows when an iPhone needs the Home Screen first", () => {
    const iphone = { userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 5 };
    expect(needsHomeScreen(iphone, false)).toBe(true);
    expect(needsHomeScreen(iphone, true)).toBe(false);
    expect(needsHomeScreen({ ...iphone, standalone: true }, false)).toBe(false);
    expect(needsHomeScreen({ userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 5 }, false)).toBe(true);
    expect(needsHomeScreen({ userAgent: "Android", platform: "Linux", maxTouchPoints: 5 }, false)).toBe(false);
  });
});

describe("state and turning on", () => {
  it("is on only for the login that turned it on", async () => {
    browser({ owner: "al-noor:a" });
    expect(await phoneState(A.owner)).toBe("on");
    expect(await phoneState(B.owner)).toBe("off");
  });
  it("says blocked, and never asks without a tap", async () => {
    const { log } = browser({ permission: "denied" });
    expect(await phoneState(A.owner)).toBe("blocked");
    expect(log).toEqual([]);
  });
  it("asks first, then registers and subscribes", async () => {
    const { log } = browser();
    expect(await turnOn(A, KEY)).toMatchObject({ kind: "ok", phone: { p256dh: "p", auth: "a" } });
    expect(log).toEqual(["ask", "register", "subscribe"]);
  });
  it("subscribes nothing when permission is refused", async () => {
    const { log } = browser({ permission: "default" });
    expect(await turnOn(A, KEY)).toEqual({ kind: "dismissed" });
    expect(log).toEqual(["ask"]);
  });
  it("drops another login's subscription before subscribing", async () => {
    const { log } = browser({ owner: "al-noor:a" });
    await turnOn(B, KEY);
    expect(log).toEqual(["ask", "unsubscribe", "register", "subscribe"]);
  });
});

describe("app load", () => {
  const save = () => vi.fn(async () => "ok");
  it("sends this phone again for the same login", async () => {
    browser({ owner: "al-noor:a" });
    const send = save();
    await syncPhone(A, KEY, send);
    expect(send).toHaveBeenCalledOnce();
  });
  it("does not send a phone that was turned off meanwhile", async () => {
    const { registration } = browser({ owner: "al-noor:a" });
    const send = save();
    const read = registration.pushManager.getSubscription;
    let reads = 0;
    registration.pushManager.getSubscription = async () => (reads++ ? null : read());
    await syncPhone(A, KEY, send);
    expect(send).not.toHaveBeenCalled();
  });
  it("does nothing once a sign-out has started, in any tab", async () => {
    const { log } = browser({ owner: "al-noor:a" });
    const send = save();
    markSigningOut();
    await syncPhone(A, KEY, send);
    expect(log).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
  it("never hands the former login's phone to the next one", async () => {
    const { sub } = browser({ owner: "al-noor:a" });
    const send = save();
    await syncPhone(B, KEY, send);
    expect(send).not.toHaveBeenCalled();
    expect(sub()).toBeNull();
  });
  it("subscribes again when the server key changed", async () => {
    const { log } = browser({ owner: "al-noor:a", key: "AAAA" });
    const send = save();
    await syncPhone(A, KEY, send);
    expect(log).toEqual(["unsubscribe", "register", "subscribe"]);
    expect(send).toHaveBeenCalledOnce();
  });
  it("never subscribes a phone that is off", async () => {
    const { log } = browser();
    const send = save();
    await syncPhone(A, KEY, send);
    expect(log).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("turning off", () => {
  it("returns the address and unsubscribes", async () => {
    const { sub } = browser({ owner: "al-noor:a" });
    expect(await endPhone()).toBe("https://fcm.googleapis.com/fcm/send/one");
    expect(sub()).toBeNull();
  });
  it("removes the worker when unsubscribing fails", async () => {
    const { sub, log } = browser({ owner: "al-noor:a" });
    sub()!.unsubscribe = async () => {
      throw new Error("no");
    };
    expect(await endPhone()).not.toBeNull();
    expect(log).toContain("unregister");
  });
});

describe("alerts already on the screen", () => {
  it("are closed at sign-out and when another login finds the phone", async () => {
    const out = browser({ owner: A.owner });
    await endPhone();
    expect(out.log).toContain("closeShown");
    const other = browser({ owner: A.owner });
    await syncPhone(B, KEY, async () => {});
    expect(other.log).toEqual(["closeShown", "unsubscribe"]);
  });
});
