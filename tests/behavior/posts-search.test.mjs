// posts-search.test.mjs — Pagefind 加载并发、重试与 Blob URL 回收
// 用法：pnpm test:behavior

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createPagefindLoader } from '../../src/features/posts/lib/pagefind-loader.ts';

function createModule() {
  return {
    optionsCalls: 0,
    options() {
      this.optionsCalls++;
    },
    async search() {
      return { results: [] };
    },
  };
}

function response() {
  return { ok: true, status: 200, text: async () => 'pagefind source' };
}

test('并发调用共享一次脚本加载并只配置模块一次', async () => {
  let resolveResponse;
  let fetchCalls = 0;
  let importCalls = 0;
  const loadedModule = createModule();
  const fetchPromise = new Promise((resolve) => {
    resolveResponse = resolve;
  });
  const revokedUrls = [];
  const loadPagefind = createPagefindLoader({
    fetchScript: () => {
      fetchCalls++;
      return fetchPromise;
    },
    importScript: async () => {
      importCalls++;
      return loadedModule;
    },
    createObjectURL: () => 'blob:pagefind-1',
    revokeObjectURL: (url) => revokedUrls.push(url),
    wait: async () => {},
    onLoadError: () => {},
  });

  const first = loadPagefind();
  const second = loadPagefind();
  assert.equal(fetchCalls, 1);

  resolveResponse(response());
  const [firstModule, secondModule] = await Promise.all([first, second]);

  assert.equal(firstModule, loadedModule);
  assert.equal(secondModule, loadedModule);
  assert.equal(importCalls, 1);
  assert.equal(loadedModule.optionsCalls, 1);
  assert.deepEqual(revokedUrls, ['blob:pagefind-1']);
});

test('加载失败会回收 Blob URL，后续调用可以重新尝试', async () => {
  let importCalls = 0;
  let urlNumber = 0;
  const revokedUrls = [];
  const loadedModule = createModule();
  const loadPagefind = createPagefindLoader({
    fetchScript: async () => response(),
    importScript: async () => {
      importCalls++;
      if (importCalls <= 3) throw new Error('temporary import failure');
      return loadedModule;
    },
    createObjectURL: () => `blob:pagefind-${++urlNumber}`,
    revokeObjectURL: (url) => revokedUrls.push(url),
    wait: async () => {},
    onLoadError: () => {},
  });

  await assert.rejects(loadPagefind(), /temporary import failure/);
  assert.deepEqual(revokedUrls, ['blob:pagefind-1', 'blob:pagefind-2', 'blob:pagefind-3']);

  assert.equal(await loadPagefind(), loadedModule);
  assert.equal(importCalls, 4);
  assert.deepEqual(revokedUrls, [
    'blob:pagefind-1',
    'blob:pagefind-2',
    'blob:pagefind-3',
    'blob:pagefind-4',
  ]);
});

test('文章搜索等待结果时使用与结果项匹配的骨架，不显示加载文字', () => {
  const component = readFileSync(
    new URL('../../src/features/posts/components/PostSearch.svelte', import.meta.url),
    'utf8',
  );

  assert.doesNotMatch(component, /搜索中/);
  assert.match(component, /role="listbox"[\s\S]*?aria-busy=\{isLoading\}/);
  assert.match(
    component,
    /\{#if isLoading\}[\s\S]*?class="psd-loading" aria-hidden="true"[\s\S]*?#each Array\(3\)[\s\S]*?class="skeleton psd-skeleton-title"[\s\S]*?class="skeleton psd-skeleton-line"/,
  );
});
