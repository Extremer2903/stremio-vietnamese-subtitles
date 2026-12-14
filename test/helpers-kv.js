/** In-memory KV namespace with the subset of the API the Worker uses (no fixtures needed). */
export function memoryKV() {
  const m = new Map();
  return {
    store: m,
    async get(k, type) {
      if (!m.has(k)) return null;
      return type === 'json' ? JSON.parse(m.get(k)) : m.get(k);
    },
    async put(k, v) {
      m.set(k, v);
    },
  };
}
