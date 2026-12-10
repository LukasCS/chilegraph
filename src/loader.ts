// The batching idea behind DataLoader, in one small class.
// Resolvers ask for one key each. All keys asked for in the same turn of the event loop are
// collected and fetched with a single call, so 15 cities cost one upstream request, not 15.
export class Loader<K, V> {
  private waiting: { key: K; resolve: (value: V) => void; reject: (error: unknown) => void }[] = [];
  private known = new Map<K, Promise<V>>();
  private readonly fetchMany: (keys: K[]) => Promise<Map<K, V>>;
  batches = 0;

  constructor(fetchMany: (keys: K[]) => Promise<Map<K, V>>) {
    this.fetchMany = fetchMany;
  }

  load(key: K): Promise<V> {
    const seen = this.known.get(key);
    if (seen) return seen;
    const promise = new Promise<V>((resolve, reject) => {
      if (this.waiting.length === 0) queueMicrotask(() => void this.flush());
      this.waiting.push({ key, resolve, reject });
    });
    this.known.set(key, promise);
    return promise;
  }

  private async flush(): Promise<void> {
    const batch = this.waiting;
    this.waiting = [];
    this.batches += 1;
    try {
      const found = await this.fetchMany(batch.map((item) => item.key));
      for (const item of batch) {
        const value = found.get(item.key);
        if (value === undefined) item.reject(new Error(`Nothing came back for ${String(item.key)}`));
        else item.resolve(value);
      }
    } catch (error) {
      for (const item of batch) item.reject(error);
    }
  }
}
