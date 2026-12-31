/** Abstractions over the Orca plugin host used by the ported core modules. */

export interface KeyValueStore {
  get<T>(key: string): Promise<T | null | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface SecretStore {
  get(key: string): Promise<string | null>;
  store(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export function fromSecrets(store: {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}): SecretStore {
  return {
    get: (key) => store.get(key),
    store: (key, value) => store.set(key, value),
    delete: (key) => store.delete(key)
  };
}

export type Disposable = { dispose(): void };

/**
 * Orca 宿主用严格 JSON schema 校验 storage.set / panels.post 的值：
 * 对象中的 undefined 属性、NaN、Infinity、函数等都会导致 `value: Invalid input` 并使 worker 崩溃。
 * 写入宿主前统一净化；非有限数归零，undefined/不可序列化值剔除，循环引用断开。
 */
export function strictJson<T>(value: T): T {
  const seen = new WeakSet<object>();
  const clean = (node: unknown): unknown => {
    if (node === null || typeof node === 'boolean' || typeof node === 'string') {
      return node;
    }
    if (typeof node === 'number') {
      return Number.isFinite(node) ? node : 0;
    }
    if (typeof node === 'bigint') {
      const n = Number(node);
      return Number.isFinite(n) ? n : 0;
    }
    if (typeof node !== 'object') {
      return undefined;
    }
    if (seen.has(node)) {
      return undefined;
    }
    seen.add(node);
    try {
      if (Array.isArray(node)) {
        return node.map((item) => clean(item) ?? null);
      }
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(node)) {
        const sanitized = clean(item);
        if (sanitized !== undefined) {
          out[key] = sanitized;
        }
      }
      return out;
    } finally {
      seen.delete(node);
    }
  };
  try {
    return JSON.parse(JSON.stringify(clean(value) ?? null)) as T;
  } catch {
    return null as T;
  }
}

export class Emitter<T> {
  private readonly listeners = new Set<(value: T) => void>();

  readonly event = (listener: (value: T) => void): Disposable => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };

  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}

export function fromStorage(store: {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}): KeyValueStore {
  return {
    async get<T>(key: string): Promise<T | null | undefined> {
      const value = await store.get(key);
      return (value ?? undefined) as T | undefined;
    },
    set: (key, value) => store.set(key, strictJson(value)),
    delete: (key) => store.delete(key)
  };
}
