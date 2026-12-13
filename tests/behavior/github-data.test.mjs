// github-data.test.mjs — 前台 GitHub 数据读取的缓存与消费者取消行为
// 用法：pnpm test:behavior

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fetchRepoCount } from '../../src/assets/js/data/github.ts';

test('仓库数量：取消一个消费者不取消共享请求，预取消不发请求', async () => {
  const originalFetch = globalThis.fetch;
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  let calls = 0;
  let requestSignal;
  let finishRequest;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
  });
  globalThis.fetch = async (_input, options) => {
    calls += 1;
    requestSignal = options.signal;
    return new Promise((resolve) => {
      finishRequest = () =>
        resolve(new Response(JSON.stringify({ public_repos: 17 }), { status: 200 }));
    });
  };

  try {
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await assert.rejects(fetchRepoCount(alreadyAborted.signal), { name: 'AbortError' });
    assert.equal(calls, 0);

    const canceled = new AbortController();
    const retained = new AbortController();
    const canceledRequest = fetchRepoCount(canceled.signal);
    const retainedRequest = fetchRepoCount(retained.signal);
    assert.equal(calls, 1);

    canceled.abort();
    await assert.rejects(canceledRequest, { name: 'AbortError' });
    assert.equal(requestSignal.aborted, false);

    finishRequest();
    assert.equal(await retainedRequest, 17);
    assert.equal(await fetchRepoCount(), 17);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  }
});
