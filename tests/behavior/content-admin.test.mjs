// tests/behavior/content-admin.test.mjs — 后台文章与分类解析、筛选的行为测试
// 用法：pnpm test:behavior（node --test 自动发现本目录）
//
// 这些逻辑只影响后台内存里的展示结果，页面不会因为解析偏差报错：
// 标签丢失、分类筛选串到兄弟目录、保存分类时冲掉未知字段，都会静默发生。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { contentAdmin } from '../../src/pages/admin/_admin/js/content-admin.ts';
import { renderMarkdownPreview } from '../../src/pages/admin/_admin/js/markdown-preview.ts';

test('frontmatter：块数组标签与常见元信息能正确拆出', () => {
  const source = `---
title: "Vite 配置"
date: 2026-09-06
description: 记录常用配置
tags:
  - 前端
  - "a, b"
pinned: true
hidden: true
---

## 正文

这是正文。
`;
  const parsed = contentAdmin.parseFrontmatter(source);
  assert.equal(parsed.title, 'Vite 配置');
  assert.equal(parsed.date, '2026-09-06');
  assert.equal(parsed.description, '记录常用配置');
  assert.deepEqual(parsed.tags, ['前端', 'a, b']);
  assert.equal(parsed.pinned, true);
  assert.equal(parsed.hidden, true);
  assert.match(parsed.body.trimStart(), /^## 正文/);
});

test('frontmatter：行内数组保留引号里的逗号，非法布尔值按 false', () => {
  const parsed = contentAdmin.parseFrontmatter(`---
title: 标题
tags: ["css", "a,b", '前端']
pinned: yes
---
`);
  assert.deepEqual(parsed.tags, ['css', 'a,b', '前端']);
  assert.equal(parsed.pinned, false);
  assert.equal(parsed.hidden, false);
});

test('分类元数据：保存名称与描述时保留 index.json 的未知字段', () => {
  const source = JSON.stringify(
    {
      name: '旧名',
      description: '旧描述',
      color: '#2563eb',
      order: 3,
    },
    null,
    2,
  );
  const next = contentAdmin.serializeCategoryMeta(source, '新名', '新描述');
  assert.ok(next);
  assert.deepEqual(JSON.parse(next), {
    name: '新名',
    description: '新描述',
    color: '#2563eb',
    order: 3,
  });
});

test('分类元数据：空显示名与描述只删除这两个字段，空内容仍写成合法 JSON', () => {
  const next = contentAdmin.serializeCategoryMeta('{"name":"旧名","description":"旧描述"}', '', '');
  assert.equal(next, '{}\n');
  assert.equal(contentAdmin.serializeCategoryMeta(null, '', ''), '{}\n');
});

test('分类路径：规范化层级，拒绝空路径、大写字母与空格', () => {
  assert.equal(contentAdmin.normalizeCategoryPath('/devnotes/css/'), 'devnotes/css');
  assert.equal(contentAdmin.normalizeCategoryPath('dev-notes/css-grid'), 'dev-notes/css-grid');
  assert.equal(contentAdmin.normalizeCategoryPath('DevNotes/css'), null);
  assert.equal(contentAdmin.normalizeCategoryPath('devnotes/css grid'), null);
  assert.equal(contentAdmin.normalizeCategoryPath('///'), null);
});

test('分类路径：在指定父分类下创建单级目录，根分类仍可直接创建', () => {
  assert.equal(contentAdmin.buildCategoryPath('devnotes', 'css-grid'), 'devnotes/css-grid');
  assert.equal(contentAdmin.buildCategoryPath('/devnotes/', 'css-grid'), 'devnotes/css-grid');
  assert.equal(contentAdmin.buildCategoryPath('', 'devnotes'), 'devnotes');
  assert.equal(contentAdmin.buildCategoryPath('devnotes', 'css/grid'), null);
  assert.equal(contentAdmin.buildCategoryPath('DevNotes', 'css-grid'), null);
  assert.equal(contentAdmin.buildCategoryPath('devnotes', ''), null);
});

test('标签输入：支持常见分隔符，自动去掉井号与空白并按大小写去重', () => {
  assert.deepEqual(contentAdmin.parseTagsInput('# 前端, CSS；css\n # Vue;  ##  Astro  '), [
    '前端',
    'CSS',
    'Vue',
    'Astro',
  ]);
  assert.equal(contentAdmin.formatTagsInput('前端， CSS;css；\n# Vue'), '前端, CSS, Vue');
  assert.deepEqual(contentAdmin.parseTagsInput(' ,；\n '), []);
});

test('文章分类筛选：从 URL 查询读取并规范化分类路径', () => {
  assert.equal(contentAdmin.categoryFilterFromSearch('?category=devnotes%2Fcss'), 'devnotes/css');
  assert.equal(contentAdmin.categoryFilterFromSearch('?category=/devnotes/css/'), 'devnotes/css');
  assert.equal(contentAdmin.categoryFilterFromSearch('?category=DevNotes'), null);
  assert.equal(contentAdmin.categoryFilterFromSearch(''), null);
});

test('分类树：元数据名称优先并回退末级目录，父子嵌套且不生成根目录节点', () => {
  const tree = contentAdmin.buildCategoryTree(
    ['devnotes', 'devnotes/css', 'notes'],
    new Map([
      ['devnotes', '开发笔记'],
      ['devnotes/css', 'CSS 技巧'],
      ['notes', '  '],
    ]),
  );

  assert.deepEqual(tree, [
    {
      path: 'devnotes',
      name: '开发笔记',
      children: [{ path: 'devnotes/css', name: 'CSS 技巧', children: [] }],
    },
    { path: 'notes', name: 'notes', children: [] },
  ]);
  assert.ok(tree.every((node) => node.path !== ''));
});

test('文章筛选：分类与标签可多选，父分类包含子分类，关键词搜到正文', () => {
  const posts = [
    {
      path: 'src/content/posts/devnotes/css/grid.md',
      title: 'Grid',
      description: '',
      category: 'devnotes/css',
      tags: ['css', '前端'],
      bodyText: '容器查询的用法',
    },
    {
      path: 'src/content/posts/devnotes/vite.md',
      title: 'Vite',
      description: '构建工具',
      category: 'devnotes',
      tags: ['配置'],
      bodyText: '代理设置',
    },
    {
      path: 'src/content/posts/devnotes-css/readme.md',
      title: '兄弟目录',
      description: '',
      category: 'devnotes-css',
      tags: ['css'],
      bodyText: '',
    },
  ];

  const childMatches = contentAdmin.filterPosts(posts, {
    query: '',
    categories: ['devnotes'],
    tags: [],
  });
  assert.deepEqual(
    childMatches.map((post) => post.path),
    ['src/content/posts/devnotes/css/grid.md', 'src/content/posts/devnotes/vite.md'],
  );

  const cssOnly = contentAdmin.filterPosts(posts, { query: '', categories: [], tags: ['css'] });
  assert.equal(cssOnly.length, 2);

  const multiMatches = contentAdmin.filterPosts(posts, {
    query: '',
    categories: ['devnotes', 'devnotes-css'],
    tags: ['css', '配置'],
  });
  assert.deepEqual(
    multiMatches.map((post) => post.path),
    [
      'src/content/posts/devnotes/css/grid.md',
      'src/content/posts/devnotes/vite.md',
      'src/content/posts/devnotes-css/readme.md',
    ],
  );

  const unfiltered = contentAdmin.filterPosts(posts, { query: '', categories: [], tags: [] });
  assert.equal(unfiltered.length, posts.length);

  const bodyMatch = contentAdmin.filterPosts(posts, {
    query: '容器查询',
    categories: [],
    tags: [],
  });
  assert.deepEqual(
    bodyMatch.map((post) => post.path),
    ['src/content/posts/devnotes/css/grid.md'],
  );
});

test('Markdown 纯文本：去掉标题、链接地址与图片标记，保留可读文字', () => {
  const text = contentAdmin.markdownToPlainText(`
## 小标题

- [文档](https://example.com)
- ![封面](/cover.webp)

\`inline\`
`);
  assert.equal(text, '小标题\n\n文档\n封面\n\ninline');
});

test('文章摘要：折叠空白并在超出长度时截断', () => {
  assert.equal(contentAdmin.excerpt('第一段\n\n  第二段'), '第一段 第二段');
  assert.equal(contentAdmin.excerpt('abcdef', 5), 'abcde…');
});

test('文章序列化：固定字段完整写回，引号、逗号、中文和布尔值可往返', () => {
  const source = contentAdmin.serializePostMarkdown({
    title: '用 "引号" 与逗号, 的标题',
    date: '2026-12-01',
    description: '摘要里有 \'单引号\' 与 "双引号"',
    image: '/images/cover.webp',
    tags: ['前端', 'a, b', 'a, b', '"quoted"'],
    pinned: true,
    hidden: false,
    body: '## 正文\n\n内容',
  });
  const parsed = contentAdmin.parseFrontmatter(source);
  assert.equal(parsed.title, '用 "引号" 与逗号, 的标题');
  assert.equal(parsed.date, '2026-12-01');
  assert.equal(parsed.description, '摘要里有 \'单引号\' 与 "双引号"');
  assert.equal(parsed.image, '/images/cover.webp');
  assert.deepEqual(parsed.tags, ['前端', 'a, b', '"quoted"']);
  assert.equal(parsed.pinned, true);
  assert.equal(parsed.hidden, false);
  assert.match(source, /^---\ntitle:/);
  assert.doesNotMatch(source, /categories?:/);
  assert.equal(parsed.body.trim(), '## 正文\n\n内容');
});

test('文章文件名与路径：支持根目录、自动去掉单个 .md 后缀并拒绝非法路径', () => {
  assert.equal(contentAdmin.normalizePostFileName('hello-world.md'), 'hello-world');
  assert.equal(contentAdmin.normalizePostFileName('Hello'), null);
  assert.equal(contentAdmin.normalizePostFileName('hello world'), null);
  assert.equal(contentAdmin.normalizePostFileName('hello.md.md'), null);
  assert.equal(contentAdmin.buildPostPath('', 'hello.md'), 'src/content/posts/hello.md');
  assert.equal(
    contentAdmin.buildPostPath('/devnotes/css/', 'grid-layout.md'),
    'src/content/posts/devnotes/css/grid-layout.md',
  );
  assert.equal(contentAdmin.buildPostPath('DevNotes', 'hello'), null);
});

test('图片上传：扩展名不区分大小写，中文与空格安全化并保留格式', () => {
  assert.equal(contentAdmin.imageFileNameFromUpload('中文 封面.PNG', 'abc123'), 'image-abc123.png');
  assert.equal(
    contentAdmin.imageFileNameFromUpload('my.cover.WEBP', 'Upload-42'),
    'my-cover-upload-42.webp',
  );
  assert.equal(contentAdmin.imageFileNameFromUpload('cover.jpeg', 'abc123'), 'cover-abc123.jpeg');
  assert.equal(contentAdmin.imageFileNameFromUpload('cover.bmp', 'abc123'), null);
  assert.equal(contentAdmin.imageFileNameFromUpload('cover', 'abc123'), null);
});

test('图片路径：始终跟随文章同级 images 目录并使用相对 Markdown', () => {
  assert.equal(
    contentAdmin.imageDirectoryOfPost('src/content/posts/hello.md'),
    'src/content/posts/images',
  );
  assert.equal(
    contentAdmin.imageDirectoryOfPost('src/content/posts/devnotes/css/grid.md'),
    'src/content/posts/devnotes/css/images',
  );
  assert.equal(contentAdmin.imageMarkdownPath('cover-abc123.webp'), './images/cover-abc123.webp');
});

test('图片引用：合并本文 images 路径写法并统计每张图片的正文引用次数', () => {
  const counts = contentAdmin.countPostImageReferences(`
![封面](./images/cover.webp)
![封面](/images/cover.webp "标题")
![缩略图](images/card.webp)
![重复](./images/card.webp)
![外部](https://example.com/images/external.webp)
![其他目录](./other/images/card.webp)
![子目录](./images/nested/card.webp)
`);
  assert.equal(counts.get('cover.webp'), 2);
  assert.equal(counts.get('card.webp'), 2);
  assert.equal(counts.get('external.webp'), undefined);
  assert.equal(counts.has('nested/card.webp'), false);
});

test('图片引用：封面路径归一化与正文统计使用同一文件名键', () => {
  assert.equal(contentAdmin.imageFileNameFromReference('./images/cover.webp'), 'cover.webp');
  assert.equal(contentAdmin.imageFileNameFromReference('/images/cover.webp'), 'cover.webp');
  assert.equal(contentAdmin.imageFileNameFromReference('images/cover.webp'), 'cover.webp');
  assert.equal(contentAdmin.imageFileNameFromReference('https://example.com/cover.webp'), null);
  assert.equal(contentAdmin.imageFileNameFromReference('./images/nested/cover.webp'), null);
});

test('图片排序：封面置顶，其余按引用次数降序并按文件名稳定兜底', () => {
  const ordered = contentAdmin.orderPostImageFileNames(
    ['zeta.webp', 'cover.webp', 'beta.webp', 'alpha.webp'],
    new Map([
      ['zeta.webp', 3],
      ['cover.webp', 0],
      ['beta.webp', 0],
      ['alpha.webp', 0],
    ]),
    'cover.webp',
  );
  assert.deepEqual(ordered, ['cover.webp', 'zeta.webp', 'alpha.webp', 'beta.webp']);
});

test('Markdown 安全预览：渲染常见结构并转义正文 HTML', () => {
  const html = renderMarkdownPreview(`# 标题

- 第一项
- **重点**

<script>alert("x")</script>

[安全链接](https://example.com?a=1&b=2)
`);
  assert.match(html, /<h1 data-source-start="0" data-source-end="1">标题<\/h1>/);
  assert.match(html, /<li[^>]*>第一项<\/li>/);
  assert.match(html, /<li[^>]*><strong>重点<\/strong><\/li>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(
    html,
    /<a href="https:\/\/example.com\?a=1&amp;b=2" target="_blank" rel="noreferrer">安全链接<\/a>/,
  );
  assert.doesNotMatch(html, /<script>/);
});

test('Markdown 预览：上传中的本文相对图片使用本地预览地址', () => {
  const html = renderMarkdownPreview(
    '![封面](./images/cover-abc123.webp)',
    new Map([['./images/cover-abc123.webp', 'blob:local-image']]),
  );
  assert.match(html, /<img src="blob:local-image" alt="封面" class="content-preview-local-image">/);
});

test('Markdown 预览：扩展语法与源码行范围均可渲染', () => {
  const html = renderMarkdownPreview(`| 名称 | 数量 |
| --- | --- |
| 文章 | 2 |

- [ ] 待完成
- [x] 已完成

~~旧内容~~

正文脚注[^1]

[^1]: 脚注说明

https://example.com
`);
  assert.match(html, /<table data-source-start="0" data-source-end="3">/);
  assert.match(html, /<tr data-source-start="0" data-source-end="1">/);
  assert.match(html, /<th>名称<\/th>/);
  assert.match(html, /<td>文章<\/td>/);
  assert.match(html, /class="contains-task-list"/);
  assert.match(html, /class="task-list-item"/);
  assert.match(html, /<input class="task-list-item-checkbox" disabled="" type="checkbox">/);
  assert.match(html, /<s>旧内容<\/s>/);
  assert.match(html, /<section class="footnotes">/);
  assert.match(
    html,
    /<a href="https:\/\/example.com" target="_blank" rel="noreferrer">https:\/\/example.com<\/a>/,
  );
});

test('Markdown 预览：外部链接新窗口打开，脚注与站内链接保持当前页', () => {
  const html = renderMarkdownPreview(`[外链](https://example.com)

[协议相对](//example.com/path)

[站内](#fn1)

[相对](./other/)
`);
  assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noreferrer">外链<\/a>/);
  assert.match(
    html,
    /<a href="\/\/example.com\/path" target="_blank" rel="noreferrer">协议相对<\/a>/,
  );
  assert.match(html, /<a href="#fn1">站内<\/a>/);
  assert.match(html, /<a href=".\/other\/">相对<\/a>/);
  assert.doesNotMatch(html, /href="#fn1"[^>]*target=/);
});

test('Markdown 预览：每次渲染使用独立图片来源，上次状态不会泄漏', () => {
  const source = '![封面](./images/cover.webp)';
  const first = renderMarkdownPreview(source, new Map([['./images/cover.webp', 'blob:first']]));
  const second = renderMarkdownPreview(source, new Map([['./images/cover.webp', 'blob:second']]));
  const third = renderMarkdownPreview(source);

  assert.match(first, /src="blob:first"/);
  assert.match(second, /src="blob:second"/);
  assert.match(third, /\[图片：封面\]/);
  assert.doesNotMatch(third, /blob:/);
});

test('文章序列化：标签在写回前统一去井号、折叠空白并去重', () => {
  const source = contentAdmin.serializePostMarkdown({
    title: '标签纠正',
    date: '2026-12-05',
    description: '',
    image: '',
    tags: ['#  前端 ', 'CSS', ' css ', 'Vue'],
    pinned: false,
    hidden: false,
    body: '',
  });
  assert.deepEqual(contentAdmin.parseFrontmatter(source).tags, ['前端', 'CSS', 'Vue']);
});
