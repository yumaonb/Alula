// admin-page-lifecycle.test.mjs — 后台页面按需加载与切页竞态
// 用法：pnpm test:behavior（node --test 自动发现本目录）

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { createAdminPageLifecycle } from '../../src/pages/admin/_admin/js/admin-page-lifecycle.ts';

const sourceRoot = new URL('../../src/pages/admin/_admin/js/', import.meta.url);

function readSource(name) {
  return readFileSync(new URL(name, sourceRoot), 'utf8');
}

function staticImportGraph(entry) {
  const visited = new Set();
  const pending = [entry];

  while (pending.length > 0) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);

    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(
      /^\s*import\s+(?:type\s+)?(?:[\s\S]*?\sfrom\s+)?['"]([^'"]+)['"]/gm,
    )) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      const importPath = path.extname(specifier) ? specifier : `${specifier}.ts`;
      const target = path.resolve(path.dirname(file), importPath);
      if (existsSync(target)) pending.push(target);
    }
  }

  return [...visited];
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('后台公共入口动态加载页面控制器，静态依赖图不包含 MarkdownIt', () => {
  const pages = readSource('pages.ts');
  const sharedContent = readSource('content-admin.ts');
  const preview = readSource('markdown-preview.ts');

  assert.doesNotMatch(
    pages,
    /from ['"]\.\/(?:categories-page|data-form|editor-page|posts-list-page)['"]/,
  );
  assert.match(pages, /import\('\.\/editor-page'\)/);
  assert.doesNotMatch(sharedContent, /markdown-it/);
  assert.doesNotMatch(sharedContent, /renderMarkdownPreview/);
  assert.match(preview, /from ['"]markdown-it['"]/);

  const graph = staticImportGraph(fileURLToPath(new URL('pages.ts', sourceRoot)));
  const graphText = graph.map((file) => readFileSync(file, 'utf8')).join('\n');
  assert.doesNotMatch(graphText, /from ['"]markdown-it(?:-footnote|-task-lists)?['"]/);
  assert.ok(graph.every((file) => !file.endsWith(`${path.sep}markdown-preview.ts`)));
});

test('切页时先清理当前控制器，过期的异步加载不会初始化', async () => {
  const errors = [];
  const initialized = [];
  let firstCleanupCount = 0;
  let currentCleanupCount = 0;
  const lifecycle = createAdminPageLifecycle((error) => errors.push(error));

  await lifecycle.load(
    async () => () => {
      initialized.push('first');
      return () => firstCleanupCount++;
    },
    () => true,
  );

  const staleLoad = deferred();
  const staleTask = lifecycle.load(
    () => staleLoad.promise,
    () => true,
  );
  assert.equal(firstCleanupCount, 1);

  await lifecycle.load(
    async () => () => {
      initialized.push('current');
      return () => currentCleanupCount++;
    },
    () => true,
  );
  staleLoad.resolve(() => () => initialized.push('stale'));
  await staleTask;

  assert.deepEqual(initialized, ['first', 'current']);
  assert.deepEqual(errors, []);
  lifecycle.cancel();
  assert.equal(currentCleanupCount, 1);
});

test('页面根节点已被替换时不初始化旧控制器，当前加载失败会报告错误', async () => {
  const errors = [];
  let initialized = false;
  const lifecycle = createAdminPageLifecycle((error) => errors.push(error));

  await lifecycle.load(
    async () => () => {
      initialized = true;
      return () => {};
    },
    () => false,
  );
  assert.equal(initialized, false);

  const failure = new Error('controller import failed');
  await lifecycle.load(
    async () => {
      throw failure;
    },
    () => true,
  );
  assert.deepEqual(errors, [failure]);
});
