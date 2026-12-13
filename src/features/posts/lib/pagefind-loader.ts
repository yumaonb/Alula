// pagefind-loader.ts — 并发去重并加载 Pagefind 脚本
// 用法：import { createPagefindLoader } from '../lib/pagefind-loader'

export interface PagefindResult {
  url: string;
  excerpt: string;
  meta?: { title?: string };
}

export interface PagefindModule {
  options?: (opts: { excerptLength: number }) => void;
  search: (query: string) => Promise<{ results: Array<{ data: () => Promise<PagefindResult> }> }>;
}

interface PagefindResponse {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}

interface PagefindLoaderDependencies {
  fetchScript: () => Promise<PagefindResponse>;
  importScript: (url: string) => Promise<PagefindModule>;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  wait: (ms: number) => Promise<void>;
  onLoadError: (error: unknown) => void;
}

const DEFAULT_DEPENDENCIES: PagefindLoaderDependencies = {
  fetchScript: () => fetch('/pagefind/pagefind.js'),
  importScript: async (url) => (await import(/* @vite-ignore */ url)) as PagefindModule,
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onLoadError: (error) => console.error('[PostSearch] Pagefind load failed', error),
};

export function createPagefindLoader(
  overrides: Partial<PagefindLoaderDependencies> = {},
): () => Promise<PagefindModule> {
  const dependencies = { ...DEFAULT_DEPENDENCIES, ...overrides };
  let pagefindModule: PagefindModule | null = null;
  let inFlight: Promise<PagefindModule> | null = null;

  async function loadWithRetry(): Promise<PagefindModule> {
    let lastError: unknown = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await dependencies.fetchScript();
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const blob = new Blob([await response.text()], { type: 'text/javascript' });
        const url = dependencies.createObjectURL(blob);
        try {
          return await dependencies.importScript(url);
        } finally {
          dependencies.revokeObjectURL(url);
        }
      } catch (error) {
        lastError = error;
        if (attempt < 2) await dependencies.wait(1500);
      }
    }

    dependencies.onLoadError(lastError);
    throw lastError ?? new Error('Pagefind load failed');
  }

  return function loadPagefind(): Promise<PagefindModule> {
    if (pagefindModule) return Promise.resolve(pagefindModule);
    if (inFlight) return inFlight;

    let loading: Promise<PagefindModule>;
    loading = loadWithRetry()
      .then((module) => {
        module.options?.({ excerptLength: 20 });
        pagefindModule = module;
        return module;
      })
      .finally(() => {
        if (inFlight === loading) inFlight = null;
      });
    inFlight = loading;
    return loading;
  };
}
