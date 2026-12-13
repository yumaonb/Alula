// tests/behavior/admin-github.test.mjs — 后台 GitHub 读取缓存与请求去重的行为测试
// 用法：pnpm test:behavior（node --test 自动发现本目录）

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { adminStore } from '../../src/pages/admin/_admin/js/store.ts';
import {
  clearAdminGitHubSnapshotCache,
  getBlobBase64ForImage,
  getBranchHead,
  getFileText,
  listCategoryMeta,
  listPostFiles,
  listPostImageFiles,
} from '../../src/pages/admin/_admin/js/github.ts';

const config = {
  owner: 'acme',
  repo: 'alula',
  branch: 'main',
  token: 'token',
};

function connect() {
  adminStore.disconnect();
  adminStore.connect(config, null);
  clearAdminGitHubSnapshotCache();
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function commitResponse(treeSha = 'tree-sha') {
  return json({
    sha: 'head-sha',
    commit: { tree: { sha: treeSha } },
  });
}

const treeEntries = [
  {
    path: 'src/content/posts/devnotes/index.json',
    type: 'blob',
    sha: 'category-blob',
  },
  {
    path: 'src/content/posts/devnotes/css.md',
    type: 'blob',
    sha: 'post-blob',
  },
];

test('连接后读取分支头只请求 commit，不额外拉完整 tree', async () => {
  connect();
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    assert.match(url, /\/commits\/main$/);
    return commitResponse();
  };

  try {
    const head = await getBranchHead('main');
    assert.equal(head?.sha, 'head-sha');
    assert.equal(calls.length, 1);
    assert.ok(calls.every((url) => !url.includes('/git/trees/')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('文章与分类并发读取：共享分支头，tree 只请求一次', async () => {
  connect();
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/commits/main')) return commitResponse();
    if (url.includes('/git/trees/tree-sha?recursive=1')) {
      return json({ tree: treeEntries, truncated: false });
    }
    throw new Error(`未处理请求：${url}`);
  };

  try {
    await getBranchHead('main');
    const [posts, categories] = await Promise.all([
      listPostFiles('main'),
      listCategoryMeta('main'),
    ]);
    assert.equal(posts.length, 1);
    assert.equal(categories.size, 1);
    assert.equal(calls.filter((url) => url.endsWith('/commits/main')).length, 1);
    assert.equal(calls.filter((url) => url.includes('/git/trees/tree-sha?recursive=1')).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('清理分支快照后文章列表会重新读取远程树', async () => {
  connect();
  const calls = [];
  const originalFetch = globalThis.fetch;
  let revision = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/commits/main')) {
      revision += 1;
      return commitResponse(`tree-sha-${revision}`);
    }
    if (url.includes('/git/trees/tree-sha-')) return json({ tree: treeEntries, truncated: false });
    throw new Error(`未处理请求：${url}`);
  };

  try {
    await listPostFiles('main');
    clearAdminGitHubSnapshotCache();
    await listPostFiles('main');
    assert.equal(calls.filter((url) => url.endsWith('/commits/main')).length, 2);
    assert.equal(calls.filter((url) => url.includes('/git/trees/tree-sha-')).length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('同一 blob sha 的并发读取只请求一次，后续读取命中内存缓存', async () => {
  connect();
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    assert.match(url, /\/git\/blobs\/shared-blob$/);
    return json({
      content: Buffer.from('中文内容', 'utf8').toString('base64'),
      encoding: 'base64',
    });
  };

  try {
    const [first, second] = await Promise.all([
      getFileText('src/content/posts/a.md', 'main', 'shared-blob'),
      getFileText('src/content/posts/b.md', 'main', 'shared-blob'),
    ]);
    assert.equal(first.text, '中文内容');
    assert.equal(second.text, '中文内容');
    await getFileText('src/content/posts/c.md', 'main', 'shared-blob');
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GitHub 请求超时会转换为带状态码的中文错误', async () => {
  connect();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const error = new Error('request timed out');
    error.name = 'TimeoutError';
    throw error;
  };

  try {
    await assert.rejects(() => getBranchHead('main'), /请求超时/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('文章图片清单只返回指定 images 目录的直属图片，扩展名不区分大小写', async () => {
  connect();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/commits/main')) return commitResponse('image-tree');
    if (url.includes('/git/trees/image-tree?recursive=1')) {
      return json({
        tree: [
          {
            path: 'src/content/posts/devnotes/images/cover.webp',
            type: 'blob',
            sha: 'cover-blob',
          },
          {
            path: 'src/content/posts/devnotes/images/PHOTO.JPG',
            type: 'blob',
            sha: 'photo-blob',
          },
          {
            path: 'src/content/posts/devnotes/images/nested/deep.png',
            type: 'blob',
            sha: 'nested-blob',
          },
          {
            path: 'src/content/posts/devnotes/images/notes.txt',
            type: 'blob',
            sha: 'text-blob',
          },
          {
            path: 'src/content/posts/devnotes/other.png',
            type: 'blob',
            sha: 'sibling-blob',
          },
          {
            path: 'src/content/posts/other/images/wrong.png',
            type: 'blob',
            sha: 'wrong-directory-blob',
          },
          {
            path: 'src/content/posts/devnotes/images/no-extension',
            type: 'blob',
            sha: 'no-extension-blob',
          },
          {
            path: 'src/content/posts/devnotes/images',
            type: 'tree',
            sha: 'images-tree',
          },
        ],
        truncated: false,
      });
    }
    throw new Error(`未处理请求：${url}`);
  };

  try {
    const images = await listPostImageFiles('/src/content/posts/devnotes/images/', 'main');
    assert.deepEqual(
      images.map((entry) => entry.path),
      [
        'src/content/posts/devnotes/images/cover.webp',
        'src/content/posts/devnotes/images/PHOTO.JPG',
      ],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('图片 blob 保留原始 base64，并发与快照清理后都复用同一缓存', async () => {
  connect();
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    assert.match(url, /\/git\/blobs\/image-blob-cache-test$/);
    return json({
      content: 'AAEC/w==\n',
      encoding: 'base64',
    });
  };

  try {
    const [first, second] = await Promise.all([
      getBlobBase64ForImage('image-blob-cache-test'),
      getBlobBase64ForImage('image-blob-cache-test'),
    ]);
    assert.equal(first, 'AAEC/w==\n');
    assert.equal(second, 'AAEC/w==\n');

    clearAdminGitHubSnapshotCache();
    const third = await getBlobBase64ForImage('image-blob-cache-test');
    assert.equal(third, 'AAEC/w==\n');
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('图片 blob 缓存超过上限时淘汰最久未使用的记录', async () => {
  connect();
  const calls = new Map();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const sha = url.split('/').pop();
    calls.set(sha, (calls.get(sha) ?? 0) + 1);
    return json({
      content: Buffer.from(sha, 'utf8').toString('base64'),
      encoding: 'base64',
    });
  };

  try {
    for (let index = 0; index < 65; index += 1) {
      await getBlobBase64ForImage(`image-cache-${index}`);
    }
    await getBlobBase64ForImage('image-cache-0');
    assert.equal(calls.get('image-cache-0'), 2);
    assert.equal(calls.get('image-cache-64'), 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
