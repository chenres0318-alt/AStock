type Entry = {
  value: unknown;
  expireAt: number;
  /** 占用的预算份额，默认 1。K 线这类大对象按根数折算。 */
  weight: number;
};

/**
 * 缓存预算，单位是「份额」而不是条目数。
 * 之前按条目数限 4000，选股一次写入 5000+ 只股票的 80 根日 K，
 * 写满就把刚写进去的条目挤掉，下一轮又全部重抓。改成按份额淘汰，并且命中的条目移到队尾。
 */
const MAX_UNITS = 4000;
export const CACHE_MAX_UNITS = MAX_UNITS;
const store = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();
let units = 0;

export function cacheStats() {
  return { entries: store.size, units };
}

function drop(key: string) {
  const entry = store.get(key);
  if (!entry) return;
  units -= entry.weight;
  store.delete(key);
}

function prune(now = Date.now()) {
  if (units <= MAX_UNITS) return;
  for (const [key, entry] of [...store]) {
    if (entry.expireAt <= now) drop(key);
    if (units <= MAX_UNITS) return;
  }
  // 还没降到预算内就从最久未用的开始丢。Map 的迭代顺序即最近使用顺序，
  // 命中的条目会被移到队尾，所以刚写入的那条不会被自己挤掉。
  while (units > MAX_UNITS && store.size > 1) {
    const oldest = store.keys().next().value;
    if (oldest == null) return;
    drop(oldest);
  }
}

export function peekCached<T>(key: string): T | undefined {
  return store.get(key)?.value as T | undefined;
}

export function cached<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  shouldStore: (value: T) => boolean = () => true,
  weight = 1,
): Promise<T> {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.expireAt > now) {
    // 命中即续用：移到队尾，避免被后面的写入淘汰
    store.delete(key);
    store.set(key, hit);
    return Promise.resolve(hit.value as T);
  }
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;
  const promise = loader()
    .then((value) => {
      if (shouldStore(value)) {
        drop(key);
        const share = Math.max(1, Math.round(weight));
        store.set(key, { value, expireAt: Date.now() + ttlMs, weight: share });
        units += share;
        prune();
      }
      inflight.delete(key);
      return value;
    })
    .catch((error) => {
      inflight.delete(key);
      if (hit) return hit.value as T;
      throw error;
    });
  inflight.set(key, promise);
  return promise;
}
