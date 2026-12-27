// Tiny stale-while-revalidate cache (memory + localStorage) for instant tab switches and app startup.
const PREFIX = 'swr_v1:';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days (stale-while-revalidate)
const memory = new Map();

export function readCache(key) {
  if (memory.has(key)) {
    return memory.get(key);
  }
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed.ts && Date.now() - parsed.ts > MAX_AGE_MS) {
      localStorage.removeItem(PREFIX + key);
      return null;
    }
    memory.set(key, parsed.data);
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeCache(key, data) {
  memory.set(key, data);
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ data, ts: Date.now() }));
  } catch {
    // Ignore quota / private-mode storage errors
  }
}

export function clearCache(prefix = '') {
  for (const key of Array.from(memory.keys())) {
    if (key.startsWith(prefix)) memory.delete(key);
  }
  try {
    const fullPrefix = PREFIX + prefix;
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(fullPrefix)) localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}
