// category-admin.test.mjs — 后台分类工作台树、统计与删除保护测试
// 用法：node --test tests/behavior/category-admin.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCategoryRecords,
  buildCategoryTree,
  deleteBlockedReason,
  filterCategoryTree,
} from '../../src/pages/admin/_admin/js/category-model.ts';

const POSTS = 'src/content/posts/';

function change(path, content, original = null) {
  return { path, content, original, encoding: 'utf8' };
}

function records({ posts = [], metadata = [], sources = [], failures = [], changes = [] } = {}) {
  return buildCategoryRecords(
    new Set(posts),
    new Set(metadata),
    new Map(sources),
    new Set(failures),
    changes,
  );
}

test('工作台树：仅有深层元数据时补齐父分类并按显示名生成层级', () => {
  const rows = records({
    metadata: [`${POSTS}devnotes/css/index.json`],
    sources: [[`${POSTS}devnotes/css/index.json`, '{"name":"样式"}']],
  });
  const tree = buildCategoryTree(rows);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].path, 'devnotes');
  assert.equal(tree[0].children[0].name, '样式');
});

test('工作台统计：计入文章暂存新增与删除，并区分直接和子树数量', () => {
  const rows = records({
    posts: [`${POSTS}devnotes/a.md`, `${POSTS}devnotes/css/b.md`],
    metadata: [`${POSTS}devnotes/index.json`, `${POSTS}devnotes/css/index.json`],
    sources: [
      [`${POSTS}devnotes/index.json`, '{}'],
      [`${POSTS}devnotes/css/index.json`, '{}'],
    ],
    changes: [
      change(`${POSTS}devnotes/new.md`, '---\ntitle: new\n---'),
      change(`${POSTS}devnotes/css/b.md`, null, '原文'),
    ],
  });
  const parent = rows.find((item) => item.path === 'devnotes');
  const child = rows.find((item) => item.path === 'devnotes/css');
  assert.equal(parent.directCount, 2);
  assert.equal(parent.totalCount, 2);
  assert.equal(child.directCount, 0);
  assert.equal(child.totalCount, 0);
});

test('工作台树：搜索命中子分类时保留可展开的父级路径', () => {
  const tree = buildCategoryTree(
    records({
      metadata: [`${POSTS}devnotes/index.json`, `${POSTS}devnotes/css/index.json`],
      sources: [
        [`${POSTS}devnotes/index.json`, '{"name":"开发"}'],
        [`${POSTS}devnotes/css/index.json`, '{"name":"层叠样式"}'],
      ],
    }),
  );
  const filtered = filterCategoryTree(tree, '层叠');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].path, 'devnotes');
  assert.equal(filtered[0].children[0].path, 'devnotes/css');
});

test('删除保护：有本级文章、子分类文章、子分类或无效元数据都必须阻止', () => {
  const rows = records({
    posts: [`${POSTS}parent/post.md`, `${POSTS}parent/child/post.md`],
    metadata: [
      `${POSTS}parent/index.json`,
      `${POSTS}parent/child/index.json`,
      `${POSTS}invalid/index.json`,
      `${POSTS}empty-parent/index.json`,
      `${POSTS}empty-parent/child/index.json`,
    ],
    sources: [
      [`${POSTS}parent/index.json`, '{}'],
      [`${POSTS}parent/child/index.json`, '{}'],
      [`${POSTS}invalid/index.json`, '{'],
      [`${POSTS}empty-parent/index.json`, '{}'],
      [`${POSTS}empty-parent/child/index.json`, '{}'],
    ],
  });
  const get = (path) => rows.find((item) => item.path === path);
  assert.match(deleteBlockedReason(get('parent'), rows), /本级仍有文章/);
  assert.match(deleteBlockedReason(get('parent/child'), rows), /本级仍有文章/);
  assert.match(deleteBlockedReason(get('invalid'), rows), /无效/);
  assert.match(deleteBlockedReason(get('empty-parent'), rows), /子分类目录/);
});

test('删除保护：仅允许删除元数据有效、无文章且无子分类的空分类', () => {
  const path = `${POSTS}empty/index.json`;
  const rows = records({
    metadata: [path],
    sources: [[path, '{"name":"空分类"}']],
  });
  assert.equal(deleteBlockedReason(rows[0], rows), '');
});

test('暂存删除：有文章分类不能通过隐藏元数据绕过保护', () => {
  const metaPath = `${POSTS}notes/index.json`;
  const original = '{"name":"笔记"}';
  const rows = records({
    posts: [`${POSTS}notes/post.md`],
    metadata: [metaPath],
    sources: [[metaPath, original]],
    changes: [change(metaPath, null, original)],
  });
  const record = rows.find((item) => item.path === 'notes');
  assert.equal(record.isDeleted, true);
  assert.match(deleteBlockedReason(record, rows), /已经暂存删除/);
});
