// editor-performance.test.mjs — 后台编辑器刷新节流与图片按需读取
// 用法：pnpm test:behavior（node --test 自动发现本目录）

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript/lib/typescript.js';
import { test } from 'node:test';

const editorPage = readFileSync(
  new URL('../../src/pages/admin/_admin/js/editor-page.ts', import.meta.url),
  'utf8',
);
const editorMedia = readFileSync(
  new URL('../../src/pages/admin/_admin/js/editor-media.ts', import.meta.url),
  'utf8',
);

function getFunction(source, name) {
  const file = ts.createSourceFile('editor.ts', source, ts.ScriptTarget.Latest, true);
  let result = null;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) result = node.getText(file);
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(result, name + ' 函数应存在');
  return result;
}

function loadFunctions(source, names) {
  const file = ts.createSourceFile('editor.ts', source, ts.ScriptTarget.Latest, true);
  const declarations = file.statements
    .filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text))
    .map((node) => node.getText(file).replace(/^export\s+/, ''));
  assert.equal(declarations.length, names.length);
  const javascript = ts.transpileModule(declarations.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return runInNewContext(javascript + '\n({ ' + names.join(', ') + ' })');
}

test('连续输入合并为一次预览刷新，清理后待处理刷新可取消', () => {
  const { createEditorRefreshQueue } = loadFunctions(editorPage, ['createEditorRefreshQueue']);
  const pending = new Map();
  let nextId = 0;
  let refreshCount = 0;
  const queue = createEditorRefreshQueue(
    () => refreshCount++,
    120,
    (callback) => {
      const id = ++nextId;
      pending.set(id, callback);
      return id;
    },
    (id) => pending.delete(id),
  );

  queue.schedule();
  queue.schedule();
  assert.equal(pending.size, 1);
  const [timerId, callback] = [...pending.entries()][0];
  pending.delete(timerId);
  callback();
  assert.equal(refreshCount, 1);
  assert.equal(pending.size, 0);

  queue.schedule();
  queue.cancel();
  assert.equal(pending.size, 0);
});

test('输入回调只标脏并排队；首次载入不主动预读素材库', () => {
  const inputHandler = getFunction(editorPage, 'onEditorInput');
  const loadHandler = getFunction(editorPage, 'renderAfterLoad');
  assert.match(inputHandler, /editorRefreshQueue\.schedule\(\)/);
  assert.match(inputHandler, /syncActionState\(false\)/);
  assert.doesNotMatch(inputHandler, /renderPreview|media\?\.render|hasUnsavedChanges/);
  assert.doesNotMatch(loadHandler, /media\?\.load/);
});

test('图片库关闭时只读取预览引用的图片，展开后才读取完整列表', () => {
  const { shouldLoadRemoteImageBlobs, selectRemoteImageEntries } = loadFunctions(editorMedia, [
    'shouldLoadRemoteImageBlobs',
    'selectRemoteImageEntries',
    'imageFileNameOf',
  ]);
  assert.equal(shouldLoadRemoteImageBlobs(false, false, 3), false);
  assert.equal(shouldLoadRemoteImageBlobs(false, true, 0), false);
  assert.equal(shouldLoadRemoteImageBlobs(false, true, 1), true);
  assert.equal(shouldLoadRemoteImageBlobs(true, false, 0), true);

  const entries = [{ path: 'posts/images/used.webp' }, { path: 'posts/images/unused.png' }];
  const references = new Map([['used.webp', 1]]);
  const referenced = selectRemoteImageEntries(entries, references, false);
  const all = selectRemoteImageEntries(entries, references, true);
  assert.equal(Array.from(referenced, (entry) => entry.path).join(','), 'posts/images/used.webp');
  assert.equal(
    Array.from(all, (entry) => entry.path).join(','),
    entries.map((entry) => entry.path).join(','),
  );

  const loadHandler = getFunction(editorMedia, 'load');
  assert.match(loadHandler, /shouldLoadRemoteImageBlobs/);
  assert.match(loadHandler, /selectRemoteImageEntries/);
});
