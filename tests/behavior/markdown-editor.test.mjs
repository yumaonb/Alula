// tests/behavior/markdown-editor.test.mjs — 后台 Markdown 工具栏转换的行为测试
// 用法：pnpm test:behavior（node --test 自动发现本目录）

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { transformMarkdown } from '../../src/pages/admin/_admin/js/markdown-editor.ts';

function edit(source, start, end, command) {
  return transformMarkdown(source, start, end, command);
}

test('行内格式：选中文字、空选择和已有标记都能切换', () => {
  const cases = [
    ['bold', '**', '重点文字'],
    ['italic', '*', '强调文字'],
    ['strike', '~~', '删除文字'],
    ['inline-code', '`', '代码'],
  ];

  for (const [type, marker, placeholder] of cases) {
    const inserted = edit('', 0, 0, { type });
    assert.equal(inserted.value, `${marker}${placeholder}${marker}`);
    assert.equal(inserted.value.slice(inserted.selectionStart, inserted.selectionEnd), placeholder);

    const wrapped = edit('正文', 0, 2, { type });
    assert.equal(wrapped.value, `${marker}正文${marker}`);
    assert.equal(wrapped.value.slice(wrapped.selectionStart, wrapped.selectionEnd), '正文');

    const unwrapped = edit(wrapped.value, wrapped.selectionStart, wrapped.selectionEnd, { type });
    assert.equal(unwrapped.value, '正文');
  }
});

test('行内格式：完整选中带标记的文字时去掉标记而非重复包裹', () => {
  assert.deepEqual(edit('**重点**', 0, 6, { type: 'bold' }), {
    value: '重点',
    selectionStart: 0,
    selectionEnd: 2,
  });
  assert.equal(edit('~~删除~~', 0, 6, { type: 'strike' }).value, '删除');
});

test('标题：多行统一应用、同级再点移除，段落清除块前缀', () => {
  const heading = edit('# 旧标题\n- 列表项\n正文', 0, 14, {
    type: 'heading',
    level: 2,
  });
  assert.equal(heading.value, '## 旧标题\n## 列表项\n## 正文');

  const removed = edit('## 第一行\n## 第二行', 0, 12, {
    type: 'heading',
    level: 2,
  });
  assert.equal(removed.value, '第一行\n第二行');

  const paragraph = edit('### 标题\n> 引用\n1. 列表\n- [ ] 任务', 0, 29, {
    type: 'paragraph',
  });
  assert.equal(paragraph.value, '标题\n引用\n列表\n任务');
});

test('标题：空选择插入六级标题占位文字', () => {
  const result = edit('', 0, 0, { type: 'heading', level: 6 });
  assert.equal(result.value, '###### 标题');
  assert.equal(result.value.slice(result.selectionStart, result.selectionEnd), '标题');
});

test('列表与引用：空选择生成占位项，多行按行应用并可重复切换', () => {
  const quote = edit('第一行\n第二行', 0, 7, { type: 'quote' });
  assert.equal(quote.value, '> 第一行\n> 第二行');
  assert.equal(edit(quote.value, 0, quote.value.length, { type: 'quote' }).value, '第一行\n第二行');

  const unordered = edit('', 0, 0, { type: 'unordered-list' });
  assert.equal(unordered.value, '- 列表项');
  assert.equal(edit('- 项目', 0, 5, { type: 'unordered-list' }).value, '项目');

  const ordered = edit('甲\n乙', 0, 3, { type: 'ordered-list' });
  assert.equal(ordered.value, '1. 甲\n2. 乙');
  assert.equal(edit('1. 甲\n2. 乙', 0, 10, { type: 'ordered-list' }).value, '甲\n乙');

  const task = edit('', 0, 0, { type: 'task-list' });
  assert.equal(task.value, '- [ ] 待办事项');
  assert.equal(edit('- [x] 已完成', 0, 11, { type: 'task-list' }).value, '已完成');
});

test('代码块：保留选区语言并净化语言标记，空选择插入占位代码', () => {
  const selected = edit('const answer = 42;', 0, 18, {
    type: 'code-block',
    language: 'ts',
  });
  assert.equal(selected.value, '```ts\nconst answer = 42;\n```');
  assert.equal(
    selected.value.slice(selected.selectionStart, selected.selectionEnd),
    'const answer = 42;',
  );

  const empty = edit('', 0, 0, { type: 'code-block', language: 'c++' });
  assert.equal(empty.value, '```c\n代码\n```');
  assert.equal(empty.value.slice(empty.selectionStart, empty.selectionEnd), '代码');
});

test('链接与图片：使用选区文字并支持明确字段覆盖', () => {
  const selectedLink = edit('文档', 0, 2, { type: 'link', text: '', url: 'https://example.com' });
  assert.equal(selectedLink.value, '[文档](https://example.com)');
  assert.equal(
    selectedLink.value.slice(selectedLink.selectionStart, selectedLink.selectionEnd),
    '文档',
  );

  const explicitImage = edit('旧文字', 0, 3, {
    type: 'image',
    alt: '封面',
    url: './images/cover.webp',
  });
  assert.equal(explicitImage.value, '![封面](./images/cover.webp)');
  assert.equal(
    explicitImage.value.slice(explicitImage.selectionStart, explicitImage.selectionEnd),
    '封面',
  );
});

test('表格：列数限制在 1 到 8，空值退回两列且小数截断', () => {
  const one = edit('', 0, 0, { type: 'table', columns: 0 });
  assert.equal(one.value.split('\n')[0], '| 列 1 |');
  assert.equal(one.value.split('\n')[1], '| --- |');

  const eight = edit('', 0, 0, { type: 'table', columns: 20 });
  assert.equal(eight.value.split('\n')[0].match(/\|/g).length, 9);
  assert.equal(eight.value.split('\n')[1].match(/---/g).length, 8);

  const two = edit('', 0, 0, { type: 'table', columns: 2.9 });
  assert.equal(two.value.split('\n')[0], '| 列 1 | 列 2 |');
});

test('分隔线：空位置插入，单独一行再次触发时删除', () => {
  const inserted = edit('', 0, 0, { type: 'horizontal-rule' });
  assert.equal(inserted.value, '---');

  const removed = edit('---', 0, 3, { type: 'horizontal-rule' });
  assert.equal(removed.value, '');
  assert.equal(removed.selectionStart, 0);
});

test('脚注：编号递增，正文插入标记并在文末追加定义', () => {
  assert.equal(
    edit('', 0, 0, { type: 'footnote', text: '第一条说明' }).value,
    `[^1]

[^1]: 第一条说明`,
  );

  const next = edit('正文[^3]\n\n[^3]: 已有说明', 0, 0, {
    type: 'footnote',
    text: '新说明',
  });
  assert.equal(
    next.value,
    `[^4]正文[^3]

[^3]: 已有说明

[^4]: 新说明`,
  );
  assert.equal(next.value.slice(next.selectionStart, next.selectionEnd), '[^4]');
});

test('选区越界与反向输入：自动夹取到有效正文范围', () => {
  const result = edit('hello', -10, 99, { type: 'bold' });
  assert.equal(result.value, '**hello**');
  assert.equal(result.value.slice(result.selectionStart, result.selectionEnd), 'hello');

  const reversed = edit('hello', 4, 1, { type: 'strike' });
  assert.equal(reversed.value, 'hell~~删除文字~~o');
  assert.equal(reversed.value.slice(reversed.selectionStart, reversed.selectionEnd), '删除文字');
});
