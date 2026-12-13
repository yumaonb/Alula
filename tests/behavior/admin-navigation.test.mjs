// admin-navigation.test.mjs — 后台导航活动路径匹配
// 用法：pnpm test:behavior（node --test 自动发现本目录）

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { getAdminActivePath } from '../../src/pages/admin/_admin/js/admin-navigation.ts';

const paths = [
  '/admin/',
  '/admin/posts/list/',
  '/admin/posts/edit/',
  '/admin/profile/',
  '/admin/settings/',
];

test('后台首页只匹配首页入口，不被公共前缀捕获', () => {
  assert.equal(getAdminActivePath('/admin/', paths), '/admin/');
});

test('末尾斜杠不影响精确匹配并保留导航项原始地址', () => {
  assert.equal(getAdminActivePath('/admin/posts/list', paths), '/admin/posts/list/');
});

test('个人资料旧路由统一高亮个人资料入口', () => {
  assert.equal(getAdminActivePath('/admin/profile/techstack/', paths), '/admin/profile/');
});

test('兄弟路径不会互相误命中，较长路径优先', () => {
  assert.equal(
    getAdminActivePath('/admin/posts/editor/', ['/admin/posts/', '/admin/posts/editor/']),
    '/admin/posts/editor/',
  );
  assert.equal(getAdminActivePath('/admin/posts/listing/', ['/admin/posts/list/']), null);
});

test('未知后台路由不保留上一项高亮', () => {
  assert.equal(getAdminActivePath('/admin/not-found/', paths), null);
});

test('导航初始化前的展开菜单不会被三行高度截断', () => {
  const adminCss = readFileSync(
    new URL('../../src/pages/admin/_admin/css/admin.css', import.meta.url),
    'utf8',
  );

  assert.match(
    adminCss,
    /\.admin-nav-group\.is-open\s*>\s*\.admin-nav-sub\s*\{\s*max-height:\s*var\(--sub-h,\s*100vh\);/,
  );
});
