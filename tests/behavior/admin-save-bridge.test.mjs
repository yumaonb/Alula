// admin-save-bridge.test.mjs — 后台保存桥的订阅、触发与清理行为
// 用法：pnpm test:behavior

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  registerAdminSave,
  requestAdminSave,
  subscribeAdminSave,
  updateAdminSaveState,
} from '../../src/pages/admin/_admin/js/admin-save-bridge.ts';

test('保存桥在晚订阅时补齐当前状态，并按身份安全清理处理器', () => {
  let latest = null;
  const unsubscribe = subscribeAdminSave((state) => {
    latest = state;
  });

  assert.deepEqual(latest, { available: false, disabled: true });

  let saveCount = 0;
  const unregisterOld = registerAdminSave(() => {
    saveCount++;
  });
  assert.deepEqual(latest, { available: true, disabled: true });
  requestAdminSave();
  assert.equal(saveCount, 0);

  updateAdminSaveState({ disabled: false });
  assert.deepEqual(latest, { available: true, disabled: false });

  requestAdminSave();
  assert.equal(saveCount, 1);

  const unregisterNew = registerAdminSave(() => {
    saveCount += 10;
  });
  assert.deepEqual(latest, { available: true, disabled: true });
  requestAdminSave();
  assert.equal(saveCount, 1);

  unregisterOld();
  requestAdminSave();
  assert.equal(saveCount, 1);
  updateAdminSaveState({ disabled: false });
  requestAdminSave();
  assert.equal(saveCount, 11);

  updateAdminSaveState({ disabled: true });
  requestAdminSave();
  assert.equal(saveCount, 11);
  updateAdminSaveState({ disabled: false });
  requestAdminSave();
  assert.equal(saveCount, 21);

  unregisterNew();
  assert.deepEqual(latest, { available: false, disabled: true });
  requestAdminSave();
  assert.equal(saveCount, 21);

  unsubscribe();
  updateAdminSaveState({ available: true, disabled: false });
  assert.deepEqual(latest, { available: false, disabled: true });
});
