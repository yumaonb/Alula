// quality-common.test.mjs — 质检目录扫描的失败语义
// 用法：pnpm test:behavior

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { walk } from '../quality/lib/common.mjs';

const MISSING_DIRECTORY = 'src/__quality-common-test-missing__';

test('必需扫描目录不存在时明确报错', () => {
  assert.throws(
    () => walk(MISSING_DIRECTORY),
    new RegExp(`无法读取质检目录 "${MISSING_DIRECTORY}"`),
  );
});

test('明确标为可选的缺失目录返回空集合', () => {
  assert.deepEqual(walk(MISSING_DIRECTORY, undefined, { optional: true }), []);
});

test('可选目录参数不会吞掉非目录读取失败', () => {
  assert.throws(
    () => walk('package.json', undefined, { optional: true }),
    /无法读取质检目录 "package.json"/,
  );
});
