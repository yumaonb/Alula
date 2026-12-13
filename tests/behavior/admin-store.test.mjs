// tests/behavior/admin-store.test.mjs — 后台未提交暂存快照的行为测试
// 用法：pnpm test:behavior（node --test 自动发现本目录）

import assert from 'node:assert/strict';
import { test } from 'node:test';

class FakeRequest {
  result = undefined;
  error = null;
  #listeners = new Map();

  addEventListener(type, listener) {
    const listeners = this.#listeners.get(type) ?? [];
    listeners.push(listener);
    this.#listeners.set(type, listeners);
  }

  dispatch(type) {
    for (const listener of this.#listeners.get(type) ?? []) listener();
  }
}

class FakeTransaction {
  #records;
  #listeners = new Map();

  constructor(records) {
    this.#records = records;
  }

  get error() {
    return null;
  }

  objectStore() {
    return {
      get: (key) => {
        const request = new FakeRequest();
        queueMicrotask(() => {
          request.result = this.#records.get(key);
          request.dispatch('success');
        });
        return request;
      },
      put: (value, key) => {
        const request = new FakeRequest();
        this.#records.set(key, structuredClone(value));
        queueMicrotask(() => {
          request.dispatch('success');
          queueMicrotask(() => this.dispatch('complete'));
        });
        return request;
      },
      delete: (key) => {
        const request = new FakeRequest();
        this.#records.delete(key);
        queueMicrotask(() => {
          request.dispatch('success');
          queueMicrotask(() => this.dispatch('complete'));
        });
        return request;
      },
    };
  }

  addEventListener(type, listener) {
    const listeners = this.#listeners.get(type) ?? [];
    listeners.push(listener);
    this.#listeners.set(type, listeners);
  }

  dispatch(type) {
    for (const listener of this.#listeners.get(type) ?? []) listener();
  }
}

class FakeDatabase {
  stores = new Map();
  objectStoreNames = {
    contains: (name) => this.stores.has(name),
  };

  createObjectStore(name) {
    this.stores.set(name, new Map());
  }

  transaction(name) {
    return new FakeTransaction(this.stores.get(name));
  }
}

class FakeIndexedDB {
  databases = new Map();

  open(name) {
    const request = new FakeRequest();
    queueMicrotask(() => {
      let database = this.databases.get(name);
      if (!database) {
        database = new FakeDatabase();
        this.databases.set(name, database);
        request.result = database;
        request.dispatch('upgradeneeded');
      }
      request.result = database;
      request.dispatch('success');
    });
    return request;
  }
}

const indexedDB = new FakeIndexedDB();
Object.defineProperty(globalThis, 'indexedDB', {
  configurable: true,
  value: indexedDB,
});

const { adminStore, STAGED_CHANGES_STORAGE_KEY } =
  await import('../../src/pages/admin/_admin/js/store.ts');

const config = {
  owner: 'acme',
  repo: 'alula',
  branch: 'main',
  token: 'secret-token',
};

function records() {
  return indexedDB.databases.get('alula-admin')?.stores.get('staged-changes') ?? new Map();
}

async function connect() {
  await adminStore.disconnect();
  await adminStore.connect(config, null);
}

async function storedValue() {
  return adminStore.takeStoredChanges(config);
}

async function withoutErrorLog(action) {
  const original = console.error;
  const messages = [];
  console.error = (...args) => messages.push(args);
  try {
    return await action();
  } finally {
    console.error = original;
  }
}

test('暂存快照：只保留一个记录，路径重复覆盖，令牌不会写入', async () => {
  await connect();
  const path = 'src/content/posts/devnotes/first.md';
  adminStore.stage(path, 'v1', 'old');
  adminStore.stage(path, 'v2', 'old');

  const stored = await storedValue();
  assert.equal(records().size, 1);
  assert.equal(stored?.changes.length, 1);
  assert.equal(stored?.changes[0].content, 'v2');
  assert.doesNotMatch(JSON.stringify(stored), /secret-token/);
});

test('暂存快照：撤销唯一路径后立即删除，不留空记录', async () => {
  await connect();
  const path = 'src/content/posts/devnotes/first.md';
  adminStore.stage(path, 'next', 'old');
  await storedValue();
  adminStore.unstage(path);

  assert.equal(await storedValue(), null);
  assert.equal(records().size, 0);
});

test('提交结算：只删除已提交路径，全部提交后记录消失', async () => {
  await connect();
  adminStore.stage('src/content/posts/a.md', 'a', null);
  adminStore.stage('src/content/posts/b.md', 'b', null);
  await storedValue();

  adminStore.settle(['src/content/posts/a.md']);
  const remaining = await storedValue();
  assert.deepEqual(
    remaining?.changes.map((change) => change.path),
    ['src/content/posts/b.md'],
  );

  adminStore.settle(['src/content/posts/b.md']);
  assert.equal(await storedValue(), null);
  assert.equal(records().size, 0);
});

test('拒绝恢复、丢弃全部与断开连接都会直接删除记录', async () => {
  await connect();
  adminStore.stage('src/content/posts/a.md', 'a', null);
  await storedValue();
  await adminStore.discardStoredChanges();
  assert.equal(await storedValue(), null);
  assert.equal(records().size, 0);

  adminStore.stage('src/content/posts/a.md', 'a', null);
  await storedValue();
  adminStore.discardAll();
  assert.equal(await storedValue(), null);
  assert.equal(records().size, 0);

  adminStore.stage('src/content/posts/a.md', 'a', null);
  await storedValue();
  await adminStore.disconnect();
  assert.equal(await storedValue(), null);
  assert.equal(records().size, 0);
});

test('图片暂存：base64 编码可往返，超过 localStorage 常见容量的内容也能恢复', async () => {
  await connect();
  const path = 'src/content/posts/devnotes/images/cover.webp';
  const base64 = 'A'.repeat(6 * 1024 * 1024);
  adminStore.stage(path, base64, null, 'base64');

  const stored = await storedValue();
  assert.ok(stored);
  assert.equal(stored.changes[0].encoding, 'base64');
  assert.equal(stored.changes[0].content, base64);

  await adminStore.connect(config, null, stored.changes);
  assert.deepEqual(adminStore.state.changes, stored.changes);
});

test('恢复连接：快照立即进入内存队列，重新连接不会沿用旧仓库状态', async () => {
  await connect();
  adminStore.stage('src/content/posts/old.md', 'old draft', 'old');
  adminStore.setHead('old-head', 'https://github.com/acme/alula/commit/old-head');
  const restored = [{ path: 'src/content/posts/restored.md', content: 'draft', original: null }];

  await adminStore.connect(config, null, restored);
  assert.deepEqual(adminStore.state.changes, restored);
  assert.equal(adminStore.state.head, null);
  assert.equal(adminStore.state.headUrl, null);
  assert.deepEqual(
    (await storedValue())?.changes.map(({ path, content, original }) => ({
      path,
      content,
      original,
    })),
    restored,
  );

  await adminStore.connect({ ...config, repo: 'other' }, null);
  assert.deepEqual(adminStore.state.changes, []);
});

test('损坏、版本不符或仓库不一致的快照读取失败时直接删除', async () => {
  await connect();
  records().set(STAGED_CHANGES_STORAGE_KEY, { version: 999 });
  assert.equal(await storedValue(), null);
  assert.equal(records().size, 0);

  records().set(STAGED_CHANGES_STORAGE_KEY, {
    version: 1,
    owner: 'someone-else',
    repo: 'alula',
    branch: 'main',
    savedAt: new Date().toISOString(),
    changes: [{ path: 'src/content/posts/a.md', content: 'a', original: null }],
  });
  assert.equal(await storedValue(), null);
  assert.equal(records().size, 0);
});

test('暂存超过上限时停用刷新恢复，不留下不完整队列', async () => {
  await connect();
  await withoutErrorLog(async () => {
    for (let index = 0; index <= 200; index += 1) {
      adminStore.stage(`src/content/posts/${index}.md`, String(index), null);
    }
    assert.equal(await storedValue(), null);
  });
  assert.equal(records().size, 0);
});
