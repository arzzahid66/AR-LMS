// Ask before leaving a page that holds something shown only once: Back, links, the section picker,
// refresh and close. Browser only.
//
// Back cannot be cancelled, so one extra history entry (same URL, same screen) is kept on top: Back lands
// on the page itself and we can ask. Next's router copies its own state into our pushState and restores
// the same screen on popstate, so nothing on it is lost. The extra entry is taken out again before we
// leave or when there is nothing left to protect.

let holders = 0;
let armed: string | null = null; // the URL of the extra entry while we guard
let pending: (() => void) | null = null; // what to do when our own history.back() has arrived
let ask: () => boolean = () => true;
let listening = false;

function push() {
  window.history.pushState({ fssGuard: true }, "");
  armed = window.location.href;
}

function start() {
  push();
  window.addEventListener("beforeunload", onUnload);
  document.addEventListener("click", onClick, true);
  document.addEventListener("submit", onSubmit, true);
}

function stop() {
  armed = null;
  window.removeEventListener("beforeunload", onUnload);
  document.removeEventListener("click", onClick, true);
  document.removeEventListener("submit", onSubmit, true);
}

/** Take the extra entry out (unless a navigation we did not see already moved on), then go on. */
function drop(then: () => void) {
  const onTop = armed === window.location.href;
  stop();
  if (!onTop) return then();
  pending = then;
  window.history.back();
}

function onPop() {
  if (pending) {
    const then = pending;
    pending = null;
    setTimeout(then); // after the router has handled the same event
    return;
  }
  if (armed === null) return;
  if (!ask()) return push();
  stop();
  window.history.back(); // the page itself; the extra entry is already behind us
}

function onUnload(e: BeforeUnloadEvent) {
  e.preventDefault();
}

function onClick(e: MouseEvent) {
  const link = (e.target as Element).closest?.<HTMLAnchorElement>("a[href]");
  if (!link || link.target === "_blank" || e.ctrlKey || e.metaKey || e.shiftKey || link.getAttribute("href")!.startsWith("tel:")) return;
  e.preventDefault();
  e.stopPropagation();
  if (ask()) drop(() => link.click());
}

// Only a GET form leaves the page (the section picker); the others save in place.
function onSubmit(e: SubmitEvent) {
  const form = e.target as HTMLFormElement;
  if (form.method !== "get") return;
  e.preventDefault();
  e.stopPropagation();
  if (ask()) drop(() => form.submit());
}

/** Guard until the returned function is called. Several holders share one guard and ask once. */
export function holdLeaveGuard(question: () => boolean): () => void {
  ask = question;
  if (!listening) {
    listening = true;
    window.addEventListener("popstate", onPop);
  }
  holders += 1;
  if (holders === 1 && armed === null && !pending) start();
  return () => {
    holders -= 1;
    // Later, so that letting go and holding again at once changes nothing.
    setTimeout(() => {
      if (holders === 0 && armed !== null) drop(() => holders > 0 && start());
    });
  };
}
