// Page renders queue briefly for a free slot instead of failing at once while a long book is opened or saved.
export function createDocumentQueue({max = 4, waitMs = 20_000} = {}) {
  const waiters = [];
  let running = 0;
  return async function run(operation) {
    if (running >= max) {
      await new Promise((resolve, reject) => {
        const waiter = {resolve, timer: setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          reject(Object.assign(new Error('Document processing is busy. Please retry.'), {status: 503}));
        }, waitMs)};
        waiters.push(waiter);
      });
    } else running++;
    try {
      return await operation();
    } finally {
      const next = waiters.shift();
      if (next) {
        clearTimeout(next.timer);
        next.resolve();
      } else running--;
    }
  };
}

// Every page of a book is a separate request, so recently used files are kept instead of downloaded again each time.
export function createFileCache({entries = 2, maxBytes = 40 * 1024 * 1024} = {}) {
  const cache = new Map();
  const pending = new Map();
  return async function get(key, load) {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    if (pending.has(key)) return pending.get(key);
    const loading = Promise.resolve().then(load);
    pending.set(key, loading);
    try {
      const value = await loading;
      if (value.length <= maxBytes) {
        cache.set(key, value);
        while (cache.size > entries) cache.delete(cache.keys().next().value);
      }
      return value;
    } finally {
      pending.delete(key);
    }
  };
}
