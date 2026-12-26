// Parent attendance alerts (M3). Only push, notificationclick and pushsubscriptionchange.
// No fetch handler and no caches: nothing about a child is ever kept on the phone.
// Registered as /sw.js?o=<school>:<user>&n=<school name>&b=<fallback text> (lib/parent/push.ts).

const params = new URL(self.location.href).searchParams;
const owner = params.get("o") || "";
const slug = owner.split(":")[0];
const schoolIcon = (name) => (/^[a-z0-9-]+$/.test(slug) ? `/manifest/${slug}/icon/${name}` : undefined);
const SCHOOL_ICON = schoolIcon("192");
const SCHOOL_BADGE = schoolIcon("badge"); // Android status bar: a one-colour shape on a clear background
const CHILD_URL = /^\/parent\/attendance\?child=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

self.skipWaiting(); // nothing is cached, so a new version can take over at once

const isText = (v) => typeof v === "string" && v.trim() !== "";

/** The API's payload, or null when anything about it is not what we expect. */
function read(data) {
  try {
    const d = data.json();
    return d && d.v === 1 && isText(d.title) && isText(d.body) && CHILD_URL.test(d.url) ? d : null;
  } catch {
    return null;
  }
}

/** Only a file of this site; SVG does not work as a notification icon. */
function iconFor(path) {
  const ok = typeof path === "string" && /^\/(?![/\\])[^\\\s]*$/.test(path) && !/\.svg(\?|$)/i.test(path);
  return ok ? path : SCHOOL_ICON;
}

self.addEventListener("push", (event) => {
  const d = read(event.data);
  // A push must always show something (userVisibleOnly), so a bad one shows the school's plain text.
  const title = d ? d.title.slice(0, 120) : params.get("n") || "";
  const options = { body: d ? d.body.slice(0, 300) : params.get("b") || "", icon: iconFor(d && d.icon), badge: SCHOOL_BADGE, data: { url: d ? d.url : "/parent" } };
  if (d && typeof d.tag === "string" && /^attendance-[0-9a-z-]{1,100}$/i.test(d.tag)) {
    options.tag = d.tag;
    options.renotify = true; // a correction replaces the earlier alert and still rings
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const wanted = event.notification.data && event.notification.data.url;
  const url = new URL(typeof wanted === "string" && CHILD_URL.test(wanted) ? wanted : "/parent", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then((open) => {
      const same = open.find((c) => c.url === url);
      if (!same) return self.clients.openWindow(url);
      // That window may have loaded before this mark was saved: load it again, never show the old day.
      return same
        .focus()
        .then(() => same.navigate(url))
        .catch(() => self.clients.openWindow(url));
    }),
  );
});

// The browser replaced the subscription: tell the server, which takes it only while the same login is
// still signed in on this phone.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      let sub = event.newSubscription || (await self.registration.pushManager.getSubscription());
      if (!sub && event.oldSubscription) sub = await self.registration.pushManager.subscribe(event.oldSubscription.options);
      if (!sub) return;
      const { endpoint, keys } = sub.toJSON();
      await fetch("/parent/alerts/phone", {
        method: "POST",
        credentials: "same-origin",
        redirect: "manual",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner, endpoint, p256dh: keys.p256dh, auth: keys.auth }),
      });
    })(),
  );
});
