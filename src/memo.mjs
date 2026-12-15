// Small in-memory memo shared by every engine: a bounded LRU with a TTL, plus a
// shared in-flight table so identical short texts (buttons, labels, menu items
// repeated across a page) cost one upstream request instead of one per use.
//
// Nothing is persisted. Entries live only in this process / Worker isolate and
// expire after `ttlMs`. Each engine builds its own instance with its own limits
// (`src/hy/memo.mjs`, `src/doubao-memo.mjs`); keys never collide across engines.
//
// No side effects at import time and no imports, so it is safe for the Worker bundle.

const DEFAULTS = Object.freeze({ maxEntries: 1_000, ttlMs: 1_800_000 });

export function createMemo(initial = {}) {
  const base = { ...DEFAULTS, now: () => Date.now(), ...initial };
  let cfg = base;
  const store = new Map();
  const inflight = new Map();

  const get = (key) => {
    const entry = store.get(key);
    if (!entry) return undefined;
    if (cfg.now() >= entry.expiresAt) {
      store.delete(key);
      return undefined;
    }
    store.delete(key); // re-insert: Map order is the LRU order
    store.set(key, entry);
    return entry.value;
  };

  const set = (key, value) => {
    store.delete(key);
    store.set(key, { value, expiresAt: cfg.now() + cfg.ttlMs });
    while (store.size > cfg.maxEntries) store.delete(store.keys().next().value);
  };

  /**
   * Join the work already running for `key`, or start it with `start(signal)`.
   * Each caller waits under its own `signal`; the work itself is cancelled only
   * when every caller has left, so one cancelled request never fails another.
   */
  const shared = (key, start, signal) => {
    let entry = inflight.get(key);
    if (!entry) {
      const controller = new AbortController();
      const created = { controller, waiters: 0, promise: null };
      created.promise = Promise.resolve()
        .then(() => start(controller.signal))
        .finally(() => {
          if (inflight.get(key) === created) inflight.delete(key);
        });
      created.promise.catch(() => {}); // callers handle it; avoid an unhandled rejection
      inflight.set(key, created);
      entry = created;
    }
    const work = entry;
    work.waiters += 1;
    return new Promise((resolve, reject) => {
      let left = false;
      const leave = () => {
        if (left) return false;
        left = true;
        signal?.removeEventListener("abort", onAbort);
        work.waiters -= 1;
        return true;
      };
      function onAbort() {
        if (!leave()) return;
        if (work.waiters === 0) {
          if (inflight.get(key) === work) inflight.delete(key);
          work.controller.abort(signal.reason);
        }
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      }
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      work.promise.then(
        (value) => { if (leave()) resolve(value); },
        (error) => { if (leave()) reject(error); },
      );
    });
  };

  return {
    get,
    set,
    shared,
    clear() {
      store.clear();
      inflight.clear();
    },
    /** Test hook: override any setting (`maxEntries`, `ttlMs`, `now`). */
    configure(patch = {}) {
      cfg = { ...cfg, ...patch };
    },
    /** Test hook: drop all state and return to the settings it was created with. */
    reset() {
      store.clear();
      inflight.clear();
      cfg = base;
    },
    size: () => store.size,
  };
}
