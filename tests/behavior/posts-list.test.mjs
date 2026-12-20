// posts-list.test.mjs — 后台文章表格的查询、分页与暂存操作行为测试
// 用法：node --test tests/behavior/posts-list.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { contentAdmin } from '../../src/pages/admin/_admin/js/content-admin.ts';
import {
  createPostListEntry,
  mergePostListChanges,
  planPostDeletions,
  planPostFlagChanges,
  postSelectionBlockedReason,
} from '../../src/pages/admin/_admin/js/posts-list-model.ts';
import { postsListQuery } from '../../src/pages/admin/_admin/js/posts-list-query.ts';
import { createPostsListSearchDebounce } from '../../src/pages/admin/_admin/js/posts-list-search.ts';

test('文章列表：搜索与筛选分组独立，编辑常显且批量操作按需出现', () => {
  const page = readFileSync(
    new URL('../../src/pages/admin/posts/list.astro', import.meta.url),
    'utf8',
  );
  const table = readFileSync(
    new URL('../../src/pages/admin/_admin/js/posts-list-table.ts', import.meta.url),
    'utf8',
  );
  const controller = readFileSync(
    new URL('../../src/pages/admin/_admin/js/posts-list-page.ts', import.meta.url),
    'utf8',
  );
  const editor = readFileSync(
    new URL('../../src/pages/admin/posts/edit.astro', import.meta.url),
    'utf8',
  );
  const styles = readFileSync(
    new URL('../../src/pages/admin/_admin/css/posts-admin.css', import.meta.url),
    'utf8',
  );
  const toolbarMainStart = page.indexOf('<div class="posts-admin-toolbar-main">');
  const toolbarFiltersStart = page.indexOf('<div class="posts-admin-toolbar-filters">');
  const toolbarBulkStart = page.indexOf('<div class="posts-admin-bulk"');

  assert.ok(toolbarMainStart >= 0);
  assert.ok(toolbarFiltersStart > toolbarMainStart);
  assert.ok(toolbarBulkStart > toolbarFiltersStart);
  const toolbarMain = page.slice(toolbarMainStart, toolbarFiltersStart);
  const toolbarFilters = page.slice(toolbarFiltersStart, toolbarBulkStart);
  for (const id of ['admin-posts-filter', 'admin-posts-range', 'admin-posts-reload'])
    assert.match(toolbarMain, new RegExp('id="' + id + '"'));
  assert.match(toolbarMain, /class="posts-admin-page-actions"/);
  assert.match(toolbarMain, /href="\/admin\/posts\/edit\/"/);
  for (const id of [
    'admin-posts-status',
    'admin-posts-filter-open',
    'admin-posts-sort',
    'admin-posts-reset',
  ])
    assert.match(toolbarFilters, new RegExp('id="' + id + '"'));
  assert.match(
    styles,
    /\.posts-admin-toolbar-main,\s*\.posts-admin-toolbar-filters,\s*\.posts-admin-page-actions\s*\{[^}]*display:\s*flex/s,
  );
  assert.match(styles, /\.posts-admin-toolbar-filters\s*\{[^}]*flex-wrap:\s*wrap/s);
  const mobileStyles = styles.slice(styles.lastIndexOf('@media (max-width: 768px)'));
  assert.match(
    mobileStyles,
    /\.posts-admin-toolbar-filters\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/s,
  );
  assert.match(
    page,
    /class="posts-admin-table-scroll" tabindex="0" role="region" aria-label="文章列表表格"/,
  );
  assert.match(styles, /\.posts-admin-table-scroll\s*\{[^}]*overflow-x:\s*auto/s);
  assert.match(styles, /\.posts-admin-table\s*\{[^}]*min-width:\s*720px/s);
  assert.doesNotMatch(page, /posts-admin-heading|posts-admin-list-options|admin-posts-count/);
  assert.match(table, /edit\.append\('编辑'\)/);
  assert.match(controller, /clearAdminGitHubSnapshotCache\(\)/);
  assert.doesNotMatch(editor, /mdi:arrow-left|content-editor-back/);
  assert.match(page, /class="posts-admin-bulk"[^>]*hidden/);
  assert.match(page, /data-post-bulk="delete"/);
});

test('后台滚动条绑定主内容区，且不使用透明悬停层遮挡右侧操作', () => {
  const scrollbar = readFileSync(
    new URL('../../src/pages/admin/_admin/components/CustomScrollbar.astro', import.meta.url),
    'utf8',
  );
  const script = readFileSync(
    new URL('../../src/pages/admin/_admin/js/scrollbar.ts', import.meta.url),
    'utf8',
  );
  const containerStyles = scrollbar.match(/\.custom-scrollbar-container\s*\{([^}]*)\}/)?.[1];
  const mainBinding = [
    ...script.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]+);/g),
  ].find(
    (match) =>
      /(?:querySelector|getElementById|byId)/.test(match[2]) &&
      /['"]#?swup['"]/.test(match[2]) &&
      /['"]\.admin-main['"]/.test(match[2]),
  );

  assert.ok(containerStyles);
  assert.match(containerStyles, /top:\s*var\(--admin-topbar-h\);/);
  assert.match(containerStyles, /height:\s*calc\(100(?:d)?vh - var\(--admin-topbar-h\)\);/);
  assert.doesNotMatch(scrollbar, /scrollbar-hover-zone/);
  assert.ok(mainBinding, '滚动条应绑定 #swup，并回退到 .admin-main');
  const main = mainBinding[1];
  assert.match(script, new RegExp(`\\b${main}(?:\\?\\.|\\.)scrollTop\\b`));
  assert.match(script, new RegExp(`\\b${main}(?:\\?\\.|\\.)scrollHeight\\b`));
  assert.match(script, new RegExp(`\\b${main}(?:\\?\\.|\\.)clientHeight\\b`));
  assert.match(script, new RegExp(`\\b${main}(?:\\?\\.|\\.)scrollTo\\(`));
  assert.match(script, new RegExp(`\\b${main}(?:\\?\\.|\\.)addEventListener\\(\\s*['"]scroll['"]`));
  assert.doesNotMatch(
    script,
    /\bdocument\s*\.\s*(?:documentElement|scrollingElement)\s*\.\s*(?:scrollHeight|scrollTop|clientHeight)\b/,
  );
  assert.doesNotMatch(script, /\b(?:window|globalThis)\s*\.\s*(?:scrollBy|scrollY|scrollTo)\b/);
  assert.doesNotMatch(script, /\bwindow\s*\.\s*addEventListener\(\s*['"]scroll['"]/);
  assert.match(script, /e\.clientX >= window\.innerWidth - hoverWidth/);
});

function post(name, overrides = {}) {
  const source = contentAdmin.serializePostMarkdown({
    title: name,
    date: '2026-12-12',
    description: '',
    image: '',
    tags: [],
    pinned: false,
    hidden: false,
    body: `正文 ${name}`,
    ...overrides,
  });
  return createPostListEntry(`src/content/posts/devnotes/${name}.md`, source);
}

test('列表地址：多分类、中文标签和旧分类链接均可还原，非法参数使用安全默认值', () => {
  const query = postsListQuery.read(
    '?category=/devnotes/css/&category=DevNotes&category=__root__&category=devnotes/css&tag=前端&tag=前端&q=CSS&status=hidden&sort=oldest&page=3&size=50',
  );
  assert.deepEqual(query, {
    query: 'CSS',
    categories: ['devnotes/css', '__root__'],
    tags: ['前端'],
    status: 'hidden',
    sort: 'oldest',
    page: 3,
    pageSize: 50,
  });
  assert.deepEqual(
    postsListQuery.read('?status=bad&sort=bad&page=-2&size=500'),
    postsListQuery.read(''),
  );
  assert.equal(postsListQuery.read('?page=2.5').page, 1);
  assert.equal(postsListQuery.read('?page=99999999999999999999').page, 1);
  assert.deepEqual(postsListQuery.read('?category=devnotes').categories, ['devnotes']);
});

test('列表地址：写回保持未知参数并可往返，默认值不产生多余参数', () => {
  const query = postsListQuery.read(
    '?q=测试&category=devnotes/css&tag=a%2Cb&sort=title-desc&status=staged&page=4&size=100',
  );
  const search = postsListQuery.search(query, '?keep=1&category=obsolete&q=old');
  assert.equal(new URLSearchParams(search).get('keep'), '1');
  assert.deepEqual(postsListQuery.read(search), query);
  assert.equal(postsListQuery.search(postsListQuery.read(''), '?q=old&page=8'), '');
});

test('列表排序：置顶优先是独立排序选项，日期和标题排序不被置顶干扰', () => {
  const old = post('old', { date: '2026-01-01', pinned: true });
  const recent = post('recent', { date: '2026-12-12' });
  const missing = post('missing', { date: '' });
  const entries = [recent, missing, old];
  const select = (sort) =>
    postsListQuery
      .select(entries, { ...postsListQuery.read(''), sort })
      .rows.map((entry) => entry.title);
  assert.deepEqual(select('pinned'), ['old', 'recent', 'missing']);
  assert.deepEqual(select('newest'), ['recent', 'old', 'missing']);
  assert.deepEqual(select('oldest'), ['old', 'recent', 'missing']);
  assert.deepEqual(select('title-asc'), ['missing', 'old', 'recent']);
  assert.deepEqual(select('title-desc'), ['recent', 'old', 'missing']);
  assert.deepEqual(entries, [recent, missing, old]);
});

test('分页：先筛选后切页，末页和越界页回落到正确范围，空结果仍保持一页', () => {
  const entries = Array.from({ length: 41 }, (_, index) => post(`post-${index}`));
  const state = { ...postsListQuery.read(''), page: 99 };
  const result = postsListQuery.select(entries, state);
  assert.equal(result.page, 3);
  assert.equal(result.pageCount, 3);
  assert.equal(result.rows.length, 1);
  assert.equal(result.start, 41);
  assert.equal(result.end, 41);
  assert.equal(state.page, 99);
  const noMatch = postsListQuery.select(entries, { ...state, query: '不存在的关键词' });
  assert.equal(noMatch.page, 1);
  assert.equal(noMatch.pageCount, 1);
  assert.equal(noMatch.start, 0);
  assert.equal(noMatch.end, 0);
  assert.deepEqual(noMatch.rows, []);
});

test('查询：保留正文搜索与分类、标签联合过滤，父目录不串到同名前缀目录', () => {
  const first = { ...post('grid', { tags: ['前端'], body: '容器查询' }), category: 'devnotes/css' };
  const sibling = {
    ...post('sibling', { tags: ['前端'], body: '容器查询' }),
    category: 'devnotes-css',
  };
  const state = {
    ...postsListQuery.read(''),
    categories: ['devnotes'],
    tags: ['前端'],
    query: '容器',
  };
  const result = postsListQuery.select([first, sibling], state);
  assert.deepEqual(result.rows, [first]);
});

test('状态：隐藏、待删除、读取失败不会被计作公开，待提交包含删除', () => {
  const visible = post('visible');
  const hidden = post('hidden', { hidden: true });
  const staged = { ...post('staged'), isStaged: true };
  const deleting = { ...post('deleting'), isStaged: true, isDeleting: true };
  const failed = createPostListEntry('src/content/posts/failed.md', null, true);
  const entries = [visible, hidden, staged, deleting, failed];
  const count = (status) =>
    postsListQuery.select(entries, { ...postsListQuery.read(''), status }).matched.length;
  assert.equal(count('all'), 5);
  assert.equal(count('visible'), 2);
  assert.equal(count('hidden'), 1);
  assert.equal(count('staged'), 2);
  assert.equal(count('deleting'), 1);
  assert.equal(count('failed'), 1);
});

test('暂存合并：远程快照始终保持原文，取消修改或删除后完整恢复', () => {
  const original = post('original');
  const base = new Map([[original.path, original]]);
  const replacement = post('replacement').source;
  const staged = mergePostListChanges(base, [
    { path: original.path, content: replacement, original: original.source },
  ]);
  assert.equal(staged[0].title, 'replacement');
  assert.equal(staged[0].original, original.source);
  assert.equal(staged[0].isStaged, true);
  const deletion = mergePostListChanges(base, [
    { path: original.path, content: null, original: original.source },
  ]);
  assert.equal(deletion[0].title, 'original');
  assert.equal(deletion[0].isDeleting, true);
  assert.ok(postSelectionBlockedReason(deletion[0]));
  assert.deepEqual(mergePostListChanges(base, []), [original]);
  assert.equal(original.isStaged, false);
});

test('批量标记：只更改选中且可写的条目，保留已暂存的正文与原始基线', () => {
  const original = post('original');
  const changedSource = post('changed', { body: '尚未提交的正文' }).source;
  const changed = mergePostListChanges(new Map([[original.path, original]]), [
    { path: original.path, content: changedSource, original: original.source },
  ])[0];
  const alreadyPinned = post('pinned', { pinned: true });
  const deleting = { ...post('deleting'), isDeleting: true };
  const failed = createPostListEntry('src/content/posts/failed.md', null, true);
  const unselected = post('unselected');
  const entries = [changed, alreadyPinned, deleting, failed, unselected];
  const paths = new Set(entries.slice(0, 4).map((entry) => entry.path));
  const changes = planPostFlagChanges(entries, paths, 'pin');
  assert.equal(changes.length, 1);
  assert.equal(changes[0].path, original.path);
  assert.equal(changes[0].original, original.source);
  const parsed = contentAdmin.parseFrontmatter(changes[0].content);
  assert.equal(parsed.pinned, true);
  assert.match(parsed.body, /尚未提交的正文/);
  assert.equal(
    planPostFlagChanges([alreadyPinned], new Set([alreadyPinned.path]), 'pin').length,
    0,
  );
});

test('删除计划：新增文章撤销暂存，已存在文章暂存删除，失败和已删除文章不重复处理', () => {
  const existing = post('existing');
  const fresh = { ...post('fresh'), original: null, isStaged: true };
  const deleting = { ...post('deleting'), isDeleting: true };
  const failed = createPostListEntry('src/content/posts/failed.md', null, true);
  const entries = [existing, fresh, deleting, failed];
  const plan = planPostDeletions(entries, new Set(entries.map((entry) => entry.path)));
  assert.deepEqual(plan.discardPaths, [fresh.path]);
  assert.deepEqual(plan.changes, [
    { path: existing.path, content: null, original: existing.source },
  ]);
});

test('文章列表读取期间只显示骨架，不出现可见加载文字', () => {
  const page = readFileSync(
    new URL('../../src/pages/admin/posts/list.astro', import.meta.url),
    'utf8',
  );
  const controller = readFileSync(
    new URL('../../src/pages/admin/_admin/js/posts-list-page.ts', import.meta.url),
    'utf8',
  );

  assert.doesNotMatch(page, /加载中|扫描中|正在读取|建立中/);
  assert.doesNotMatch(controller, /加载中|扫描中|正在读取|建立中/);
  assert.match(page, /data-admin-page="posts"[\s\S]*?aria-busy="true"/);
  const tableBodyStart = page.indexOf('<tbody id="admin-posts-list">');
  const tableBodyEnd = page.indexOf('</tbody>', tableBodyStart);
  assert.ok(tableBodyStart >= 0 && tableBodyEnd > tableBodyStart);
  const tableBody = page.slice(tableBodyStart, tableBodyEnd);
  const staticSkeletonRows =
    tableBody.match(/<tr\b[^>]*class=["'][^"']*\bposts-admin-skeleton-row\b[^"']*["'][^>]*>/g) ??
    [];
  assert.equal(staticSkeletonRows.length, 5);
  assert.match(page, /<template id="admin-posts-skeleton">/);
  assert.match(controller, /page\?\.setAttribute\('aria-busy', 'true'\)/);
  assert.match(controller, /page\?\.setAttribute\('aria-busy', 'false'\)/);
  assert.match(controller, /function renderLoadingSkeleton\(\)/);
  assert.match(controller, /skeletonTemplate\.content\.cloneNode\(true\)/);
  assert.match(controller, /function createSkeletonRow\(\): HTMLTableRowElement/);
  const skeletonStart = controller.indexOf('function renderLoadingSkeleton()');
  const loadStart = controller.indexOf('async function load()', skeletonStart);
  assert.ok(skeletonStart >= 0 && loadStart > skeletonStart);
  const skeletonRenderer = controller.slice(skeletonStart, loadStart);
  const jsSkeletonCounts = [
    ...skeletonRenderer.matchAll(/Array\.from\(\s*\{\s*length:\s*(\d+)\s*\}/g),
  ].map((match) => Number(match[1]));
  assert.ok(jsSkeletonCounts.length > 0, 'JS 加载骨架应声明行数');
  for (const count of jsSkeletonCounts) {
    assert.equal(count, staticSkeletonRows.length);
  }
});

test('文章列表等待完整快照后再展示，不保留分阶段索引状态', () => {
  const controller = readFileSync(
    new URL('../../src/pages/admin/_admin/js/posts-list-page.ts', import.meta.url),
    'utf8',
  );
  const loadStart = controller.indexOf('async function load(): Promise<void>');
  const loadEnd = controller.indexOf('function onClick(', loadStart);

  assert.ok(loadStart >= 0);
  assert.ok(loadEnd > loadStart);
  const loadBody = controller.slice(loadStart, loadEnd);
  assert.match(loadBody, /isLoading = true;/);
  assert.match(loadBody, /const snapshot = await loadPostListData\(branch, isCurrent\);/);
  assert.match(loadBody, /baseEntries = snapshot\.entries;/);
  assert.match(loadBody, /remoteCategories = snapshot\.categories;/);
  assert.match(loadBody, /remoteNames = snapshot\.names;/);
  assert.match(loadBody, /finally \{[\s\S]*?isLoading = false;/);
  assert.doesNotMatch(controller, /\bisIndexing\b|\bonEntries\b/);
});

test('文章图片库读取期间显示与图片卡片匹配的骨架', () => {
  const page = readFileSync(
    new URL('../../src/pages/admin/posts/edit.astro', import.meta.url),
    'utf8',
  );
  const styles = readFileSync(
    new URL('../../src/pages/admin/_admin/css/content-admin.css', import.meta.url),
    'utf8',
  );
  const controller = readFileSync(
    new URL('../../src/pages/admin/_admin/js/editor-media.ts', import.meta.url),
    'utf8',
  );
  const mobileStyles = styles.slice(styles.lastIndexOf('@media (max-width: 768px)'));

  assert.match(page, /id="admin-editor-image-loading"[\s\S]*?role="status"/);
  assert.match(page, /content-image-skeleton-card/);
  assert.match(page, /content-image-skeleton-preview/);
  assert.match(page, /content-image-skeleton-copy/);
  assert.match(page, /content-image-skeleton-action/);
  assert.match(
    styles,
    /\.content-image-skeleton-card\s*\{[^}]*grid-template-columns:\s*56px minmax\(0, 1fr\) auto/s,
  );
  assert.match(
    styles,
    /\.content-image-skeleton-preview\s*\{[^}]*width:\s*56px;[^}]*height:\s*56px;/s,
  );
  assert.match(
    mobileStyles,
    /\.content-image-skeleton-preview\s*\{[^}]*width:\s*48px;[^}]*height:\s*48px;/s,
  );
  assert.match(controller, /loading\?\.classList\.toggle\('is-hidden', !isLoading\)/);
});

test('搜索输入：合并连续输入，支持立即执行与取消过期搜索', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let renderCount = 0;
  const search = createPostsListSearchDebounce(() => renderCount++, 160);

  search.schedule();
  search.schedule();
  context.mock.timers.tick(159);
  assert.equal(renderCount, 0);
  context.mock.timers.tick(1);
  assert.equal(renderCount, 1);

  search.schedule();
  search.flush();
  assert.equal(renderCount, 2);
  context.mock.timers.tick(160);
  assert.equal(renderCount, 2);

  search.schedule();
  search.cancel();
  context.mock.timers.tick(160);
  assert.equal(renderCount, 2);
});

test('全文搜索：正文预处理为小写后仍支持大小写混合查询', () => {
  const entry = post('case-search', { body: 'Mixed Case Body' });
  assert.match(entry.bodyText, /mixed case body/);
  const result = postsListQuery.select([entry], {
    ...postsListQuery.read(''),
    query: 'cAsE bOdY',
  });
  assert.deepEqual(result.rows, [entry]);
});
