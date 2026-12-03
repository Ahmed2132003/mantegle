// Node 25+ ships an experimental global `localStorage` that is undefined (and
// prints a warning) unless --localstorage-file is given. It shadows jsdom's
// own storage, so `window.localStorage` is undefined in the jsdom tests.
// Install a small in-memory Storage when the real one is missing.
class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  clear(): void {
    this.data.clear();
  }
  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }
  [name: string]: unknown;
}

function usable(s: unknown): boolean {
  return typeof s === 'object' && s !== null && typeof (s as Storage).clear === 'function';
}

if (typeof window !== 'undefined') {
  let ok = false;
  try {
    ok = usable(window.localStorage);
  } catch {
    ok = false;
  }
  if (!ok) {
    const storage = new MemoryStorage();
    Object.defineProperty(window, 'localStorage', { value: storage, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  }
}
