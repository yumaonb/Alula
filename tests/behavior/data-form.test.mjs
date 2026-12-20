// data-form.test.mjs — 后台设置表单的解析、脏状态、排序与写回行为
// 用法：pnpm test:behavior

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { DATA_PAGE_SPECS } from '../../src/pages/admin/_admin/js/data-schemas.ts';
import {
  createDataItem,
  isDataFileDirty,
  moveDataIndex,
  moveDataItemTo,
  parseDataFile,
  readDataPath,
  serializeDataFile,
  writeDataPath,
} from '../../src/pages/admin/_admin/js/data-form-state.ts';
import {
  resolveAutoScroll,
  resolveDragRestoreOffset,
  resolveSortTarget,
} from '../../src/pages/admin/_admin/js/data-form-drag-geometry.ts';
import { bindSortableRows } from '../../src/pages/admin/_admin/js/data-form-drag.ts';
import { extractExport } from '../../src/pages/admin/_admin/js/ts-literal.ts';

async function readRepositoryFile(path) {
  return readFile(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
}

class FakeClassList {
  constructor() {
    this.values = new Set();
  }

  add(...names) {
    for (const name of names) this.values.add(name);
  }

  remove(...names) {
    for (const name of names) this.values.delete(name);
  }

  contains(name) {
    return this.values.has(name);
  }
}

class FakeStyle {
  constructor() {
    this.position = '';
    this.top = '';
    this.left = '';
    this.width = '';
    this.height = '';
    this.margin = '';
    this.zIndex = '';
    this.transform = '';
    this.flex = '';
  }

  setProperty(name, value) {
    const property = name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    this[property] = String(value);
  }

  removeProperty(name) {
    const property = name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    this[property] = '';
  }

  clear() {
    for (const property of Object.keys(this)) this[property] = '';
  }
}

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }

  addEventListener(type, listener, options) {
    if (typeof listener !== 'function') return;
    const signal = typeof options === 'object' ? options?.signal : null;
    if (signal?.aborted) return;
    const entries = this.listeners.get(type) ?? [];
    const entry = {
      listener,
      once: typeof options === 'object' && options?.once === true,
      signal,
      onAbort: null,
    };
    if (signal) {
      entry.onAbort = () => this.removeEventListener(type, listener);
      signal.addEventListener('abort', entry.onAbort, { once: true });
    }
    entries.push(entry);
    this.listeners.set(type, entries);
  }

  removeEventListener(type, listener) {
    const entries = this.listeners.get(type);
    if (!entries) return;
    const index = entries.findIndex((entry) => entry.listener === listener);
    if (index >= 0) {
      const [entry] = entries.splice(index, 1);
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener('abort', entry.onAbort);
      }
    }
    if (entries.length === 0) this.listeners.delete(type);
  }

  dispatchEvent(event) {
    event.target ??= this;
    event.currentTarget = this;
    for (const entry of [...(this.listeners.get(event.type) ?? [])]) {
      if (entry.signal?.aborted) continue;
      if (entry.once) this.removeEventListener(event.type, entry.listener);
      entry.listener.call(this, event);
    }
    event.currentTarget = null;
    return !event.defaultPrevented;
  }

  listenerCount(type) {
    return this.listeners.get(type)?.length ?? 0;
  }
}

class FakeElement extends FakeEventTarget {
  constructor(tagName = 'div') {
    super();
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map();
    this.children = [];
    this.classList = new FakeClassList();
    this.computedStyle = { overflowY: 'visible' };
    this.isConnected = true;
    this.parentElement = null;
    this.style = new FakeStyle();
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.scrollTop = 0;
    this.rect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
  }

  appendChild(child) {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  before(child) {
    const parent = this.parentElement;
    if (!parent) return;
    child.remove();
    const index = parent.children.indexOf(this);
    parent.children.splice(index, 0, child);
    child.parentElement = parent;
    child.isConnected = parent.isConnected;
  }

  remove() {
    if (!this.parentElement) return;
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) this.parentElement.children.splice(index, 1);
    this.parentElement = null;
    this.isConnected = false;
  }

  getBoundingClientRect() {
    return this.rect;
  }

  setRect({ top, left = 0, width = 0, height }) {
    this.rect = {
      top,
      left,
      width,
      height,
      bottom: top + height,
      right: left + width,
    };
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'style') this.style.clear();
  }

  querySelector(selector) {
    return selector === '[data-data-drag-handle]' ? (this.dragHandle ?? null) : null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.disabled = false;
    this.isFocused = false;
    this.capturePointerId = null;
    this.title = '';
  }

  focus() {
    this.isFocused = true;
  }

  setPointerCapture(pointerId) {
    this.capturePointerId = pointerId;
  }

  hasPointerCapture(pointerId) {
    return this.capturePointerId === pointerId;
  }

  releasePointerCapture(pointerId) {
    if (this.capturePointerId === pointerId) this.capturePointerId = null;
  }
}

class FakePointerEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.pointerId = init.pointerId ?? 1;
    this.button = init.button ?? 0;
    this.isPrimary = init.isPrimary ?? true;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.currentTarget = null;
    this.defaultPrevented = false;
  }

  preventDefault() {
    this.defaultPrevented = true;
  }
}

class FakeKeyboardEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.key = init.key ?? '';
    this.currentTarget = null;
    this.defaultPrevented = false;
  }

  preventDefault() {
    this.defaultPrevented = true;
  }
}

function installDragEnvironment() {
  const previousGlobals = new Map();
  const setGlobal = (name, value) => {
    if (!previousGlobals.has(name)) {
      previousGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    }
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
  };

  let nextFrameId = 1;
  let frameRequests = 0;
  const pendingFrames = new Map();
  const cancelledFrames = [];
  const requestAnimationFrame = (callback) => {
    const frameId = nextFrameId++;
    frameRequests++;
    pendingFrames.set(frameId, callback);
    return frameId;
  };
  const cancelAnimationFrame = (frameId) => {
    cancelledFrames.push(frameId);
    pendingFrames.delete(frameId);
  };
  const stepAnimationFrame = (timestamp) => {
    const callbacks = [...pendingFrames.values()];
    pendingFrames.clear();
    for (const callback of callbacks) callback(timestamp);
  };

  const windowTarget = new FakeEventTarget();
  windowTarget.matchMedia = () => ({ matches: false });
  windowTarget.PointerEvent = FakePointerEvent;
  windowTarget.requestAnimationFrame = requestAnimationFrame;
  windowTarget.cancelAnimationFrame = cancelAnimationFrame;

  const body = new FakeElement('body');
  const documentTarget = new FakeEventTarget();
  documentTarget.body = body;
  documentTarget.createElement = (tagName) => new FakeElement(tagName);

  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeButtonElement);
  setGlobal('SVGElement', class FakeSvgElement extends FakeElement {});
  setGlobal('PointerEvent', FakePointerEvent);
  setGlobal('window', windowTarget);
  setGlobal('document', documentTarget);
  setGlobal('requestAnimationFrame', requestAnimationFrame);
  setGlobal('cancelAnimationFrame', cancelAnimationFrame);
  setGlobal('getComputedStyle', (element) => ({
    overflowY: element.computedStyle.overflowY,
    transform: element.style.transform || 'none',
    getPropertyValue(property) {
      return element.style[property] ?? '';
    },
  }));

  return {
    window: windowTarget,
    document: documentTarget,
    body,
    stepAnimationFrame,
    get frameRequests() {
      return frameRequests;
    },
    get pendingFrameCount() {
      return pendingFrames.size;
    },
    get cancelledFrameCount() {
      return cancelledFrames.length;
    },
    restore() {
      for (const [name, descriptor] of previousGlobals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    },
  };
}

function createSortableFixture(documentTarget) {
  const outerScroll = new FakeElement('div');
  outerScroll.computedStyle.overflowY = 'auto';
  outerScroll.clientHeight = 500;
  outerScroll.scrollHeight = 1000;
  outerScroll.scrollTop = 80;

  const innerScroll = new FakeElement('div');
  innerScroll.computedStyle.overflowY = 'auto';
  innerScroll.clientHeight = 300;
  innerScroll.scrollHeight = 800;
  innerScroll.setRect({ top: 100, left: 20, width: 320, height: 300 });
  outerScroll.appendChild(innerScroll);

  const list = new FakeElement('div');
  innerScroll.appendChild(list);

  const rows = [120, 170, 220].map((top) => {
    const row = new FakeElement('div');
    row.setRect({ top, left: 20, width: 320, height: 40 });
    const handle = new FakeButtonElement();
    row.dragHandle = handle;
    row.appendChild(handle);
    list.appendChild(row);
    return row;
  });

  documentTarget.body.appendChild(outerScroll);
  return { outerScroll, innerScroll, list, rows, handles: rows.map((row) => row.dragHandle) };
}

async function flushPromises() {
  await new Promise((resolve) => setImmediate(resolve));
}

function assertDragListenersCleared(environment, scrollContainer, handle) {
  const listeners = [
    [environment.window, 'pointermove'],
    [environment.window, 'pointerup'],
    [environment.window, 'pointercancel'],
    [environment.window, 'blur'],
    [environment.document, 'keydown'],
    [scrollContainer, 'scroll'],
    [handle, 'lostpointercapture'],
  ];
  for (const [target, type] of listeners) {
    assert.equal(target.listenerCount(type), 0, `${type} 监听器未清理`);
  }
}

test('controller 用 text 控件向 dirty guard 同步集合等显式脏状态', async () => {
  const controller = await readRepositoryFile('src/pages/admin/_admin/js/data-form.ts');
  assert.match(controller, /control\.type = 'text'/);
  assert.match(controller, /control\.style\.display = 'none'/);
  assert.match(controller, /dirtyControl\.value = isDataFormDirty\(files\) \? 'dirty' : 'clean'/);
  assert.match(controller, /markDirty: syncDirtyState/);

  const renderStart = controller.indexOf('function render(): void {');
  const loadStart = controller.indexOf('async function loadFile', renderStart);
  assert.ok(renderStart >= 0 && loadStart > renderStart);
  assert.match(controller.slice(renderStart, loadStart), /syncDirtyState\(\);\s*\n\s*\}/);
});

test('切换数据文件时保留未暂存编辑', async () => {
  const controller = await readRepositoryFile('src/pages/admin/_admin/js/data-form.ts');
  const switchStart = controller.indexOf('function renderFileList');
  const renderStart = controller.indexOf('function render(): void', switchStart);
  const switchHandler = controller.slice(switchStart, renderStart);

  assert.match(switchHandler, /activeFileIndex = index;\s*render\(\);/);
  assert.doesNotMatch(switchHandler, /window\.confirm|working = structuredClone/);
});

test('所有声明的数据页都能按 schema 解析并通过原值序列化', async () => {
  const paths = new Set();
  for (const page of Object.values(DATA_PAGE_SPECS)) {
    for (const spec of page.files) paths.add(spec.path);
  }

  for (const path of paths) {
    const spec = Object.values(DATA_PAGE_SPECS)
      .flatMap((page) => page.files)
      .find((file) => file.path === path);
    assert.ok(spec, `${path} 缺少数据页 schema`);
    const source = await readRepositoryFile(path);
    const state = parseDataFile(spec, source);
    assert.equal(isDataFileDirty(state), false, `${path} 初始状态应为 clean`);
    const serialized = serializeDataFile(state);
    assert.deepEqual(serialized.working, state.original, `${path} 原值序列化不应改变数据`);
    assert.equal(isDataFileDirty(state), false, `${path} 序列化不应改动编辑状态`);
  }
});

test('结构化数据页骨架由 schema 驱动并覆盖字段与集合', async () => {
  const skeleton = await readRepositoryFile(
    'src/pages/admin/_admin/components/AdminDataSkeleton.astro',
  );

  assert.match(skeleton, /DATA_PAGE_SPECS\[page\]/);
  assert.match(skeleton, /field\.kind === 'list' \|\| field\.kind === 'record'/);
  assert.match(skeleton, /control === 'toggle'/);
  assert.match(skeleton, /admin-data-skeleton-row/);
});

test('赞助信息按业务分类分组，嵌套配置使用无卡片的小节', async () => {
  const sponsorSchema = DATA_PAGE_SPECS['info-sponsor'].files[0].schema;
  assert.deepEqual(
    sponsorSchema.map((field) => field.title),
    ['主赞助入口', '赞助名单入口', '其它支持方式'],
  );

  const styles = await readRepositoryFile('src/pages/admin/_admin/css/data-admin.css');
  assert.ok(styles.includes('background: var(--surface);'));
  assert.ok(styles.includes('.data-section .data-section'));
  assert.ok(styles.includes('background: transparent;'));
});

test('集合项分隔线位于条目顶部', async () => {
  const styles = await readRepositoryFile('src/pages/admin/_admin/css/data-admin.css');
  const rowStyles = styles.match(/\.data-row\s*\{([^}]*)\}/)?.[1];

  assert.ok(rowStyles);
  assert.match(rowStyles, /border-top:\s*1px solid var\(--border\);/);
  assert.doesNotMatch(rowStyles, /border-bottom:/);
});

test('集合添加与删除都进入 dirty 状态，恢复原值后回到 clean', async () => {
  const spec = DATA_PAGE_SPECS.friends.files[0];
  const source = await readRepositoryFile(spec.path);
  const state = parseDataFile(spec, source);
  const entry = createDataItem(spec.schema[0].fields);

  state.working.friends.push(entry);
  assert.equal(isDataFileDirty(state), true);
  const serialized = serializeDataFile(state);
  assert.equal(
    extractExport(serialized.source, 'friends').value.length,
    state.working.friends.length,
  );

  state.working.friends.pop();
  assert.equal(isDataFileDirty(state), false);
  state.working.friends.splice(0, 1);
  assert.equal(isDataFileDirty(state), true);
  state.working = structuredClone(state.original);
  assert.equal(isDataFileDirty(state), false);
});

test('数组排序与导航 record 键排序都被 dirty 比较识别', async () => {
  const timelineSpec = DATA_PAGE_SPECS['profile-timeline'].files[0];
  const timeline = parseDataFile(timelineSpec, await readRepositoryFile(timelineSpec.path));
  timeline.working.timeline = moveDataItemTo(timeline.working.timeline, 0, 1);
  assert.equal(isDataFileDirty(timeline), true);
  timeline.working.timeline = moveDataItemTo(timeline.working.timeline, 1, 0);
  assert.equal(isDataFileDirty(timeline), false);

  const navigationSpec = DATA_PAGE_SPECS['settings-nav'].files[0];
  const navigation = parseDataFile(navigationSpec, await readRepositoryFile(navigationSpec.path));
  navigation.working.navConfig = moveDataItemTo(navigation.working.navConfig, 0, 1);
  assert.equal(isDataFileDirty(navigation), true);
  const serialized = serializeDataFile(navigation);
  assert.deepEqual(
    Object.keys(extractExport(serialized.source, 'navConfig').value),
    Object.keys(navigation.working.navConfig),
  );
});

test('条目可直接移动到任意目标下标，展开状态随同移动', () => {
  const value = ['A', 'B', 'C', 'D'];
  assert.deepEqual(moveDataItemTo(value, 0, 3), ['B', 'C', 'D', 'A']);
  assert.deepEqual(moveDataItemTo(value, 3, 1), ['A', 'D', 'B', 'C']);
  assert.deepEqual(
    ['A', 'B', 'C', 'D'].map((entry) => ({
      entry,
      index: moveDataIndex(['A', 'B', 'C', 'D'].indexOf(entry), 0, 2),
    })),
    [
      { entry: 'A', index: 2 },
      { entry: 'B', index: 0 },
      { entry: 'C', index: 1 },
      { entry: 'D', index: 3 },
    ],
  );
});

test('拖拽目标只有跨过中心并超过滞回带后才切换，避免临界点反复抽动', () => {
  const centers = [0, 40, 80];
  assert.equal(resolveSortTarget(centers, 25, 0), 0);
  assert.equal(resolveSortTarget(centers, 27, 0), 1);
  assert.equal(resolveSortTarget(centers, 15, 1), 1);
  assert.equal(resolveSortTarget(centers, 13, 1), 0);
  assert.equal(resolveSortTarget(centers, 65, 1), 1);
  assert.equal(resolveSortTarget(centers, 67, 1), 2);
});

test('拖拽释放保留当前视觉位置，不先跳回列表原位再播放落位动画', () => {
  assert.equal(resolveDragRestoreOffset(330, 120, 80, 0), 130);
  assert.equal(resolveDragRestoreOffset(500, 200, 20, 140), 420);
});

test('展开的大行跨过相邻普通行时仍可连续切换目标，反向拖动保留滞回', () => {
  const centers = [0, 44, 88, 132];
  let target = 0;

  for (const pointerCenter of [35, 44, 79, 88, 123, 132]) {
    target = resolveSortTarget(centers, pointerCenter, target, 24);
  }
  assert.equal(target, 3);
  assert.equal(resolveSortTarget(centers, 10, 1, 24), 1);
  assert.equal(resolveSortTarget(centers, 9, 1, 24), 0);
  assert.equal(resolveSortTarget([0, 20], 20, 0, 24), 1);
});

test('拖拽自动滚动在视口上下边缘持续加速，并在滞回带内保持方向', () => {
  const topInset = 74;
  const bottomInset = 12;
  const top = resolveAutoScroll(110, 900, 0, topInset, bottomInset);
  const bottom = resolveAutoScroll(852, 900, 0, topInset, bottomInset);

  assert.equal(top.direction, -1);
  assert.equal(bottom.direction, 1);
  assert.equal(top.speed, bottom.speed);
  assert.ok(top.speed > 180 && top.speed < 720);
  assert.ok(
    resolveAutoScroll(60, 900, 0, topInset, bottomInset).speed >
      resolveAutoScroll(150, 900, 0, topInset, bottomInset).speed,
  );
  assert.deepEqual(resolveAutoScroll(400, 900, 0, topInset, bottomInset), {
    direction: 0,
    speed: 0,
  });
  assert.equal(resolveAutoScroll(-20, 900, 0, topInset, bottomInset).direction, -1);
  assert.equal(resolveAutoScroll(960, 900, 0, topInset, bottomInset).direction, 1);
  assert.equal(resolveAutoScroll(20, 900, 0, topInset, bottomInset).speed, 720);

  assert.equal(resolveAutoScroll(205, 900, -1, topInset, bottomInset).direction, -1);
  assert.equal(resolveAutoScroll(209, 900, -1, topInset, bottomInset).direction, 0);
  assert.equal(resolveAutoScroll(757, 900, 1, topInset, bottomInset).direction, 1);
  assert.equal(resolveAutoScroll(753, 900, 1, topInset, bottomInset).direction, 0);
  assert.equal(resolveAutoScroll(850, 900, -1, topInset, bottomInset).direction, 1);
});

test('拖拽自动滚动到达滚动边界后立即停止，不再推动列表', () => {
  const topInset = 74;
  const bottomInset = 12;

  assert.deepEqual(resolveAutoScroll(20, 900, 0, topInset, bottomInset, 0, 2400), {
    direction: 0,
    speed: 0,
  });
  assert.deepEqual(resolveAutoScroll(880, 900, 0, topInset, bottomInset, 2400, 2400), {
    direction: 0,
    speed: 0,
  });
  assert.equal(resolveAutoScroll(880, 900, 0, topInset, bottomInset, 2398, 2400).direction, 1);
});

test('拖拽按意图启动，在最近可滚动祖先内延迟自动滚动，并只维持一个 rAF', async () => {
  const environment = installDragEnvironment();
  const { window, document, body, stepAnimationFrame } = environment;
  const { outerScroll, innerScroll, list, rows, handles } =
    createSortableFixture(document);
  const abortController = new AbortController();
  const commits = [];
  const pointer = (type, init) => new FakePointerEvent(type, { pointerId: 7, ...init });

  try {
    bindSortableRows(rows, abortController.signal, (fromIndex, targetIndex) => {
      commits.push({ fromIndex, targetIndex });
    });

    handles[0].dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 150, button: 2 }));
    assert.equal(environment.pendingFrameCount, 0);
    assert.equal(body.classList.contains('is-dragging-data'), false);

    const startEvent = pointer('pointerdown', { clientX: 100, clientY: 150 });
    handles[0].dispatchEvent(startEvent);
    assert.equal(startEvent.defaultPrevented, true);
    assert.equal(handles[0].isFocused, true);
    assert.equal(handles[0].hasPointerCapture(7), true);

    window.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 157 }));
    assert.equal(body.classList.contains('is-dragging-data'), false);
    assert.equal(rows[0].style.position, '');
    assert.equal(list.children.length, 3);
    assert.equal(environment.pendingFrameCount, 0);

    window.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 158 }));
    assert.equal(body.classList.contains('is-dragging-data'), true);
    assert.equal(list.classList.contains('is-sorting'), true);
    assert.equal(rows[0].classList.contains('is-dragging'), true);
    assert.equal(handles[0].classList.contains('is-dragging'), true);
    assert.equal(rows[0].style.position, 'fixed');
    assert.equal(list.children.length, 4);
    assert.notEqual(list.children[0], rows[0]);
    assert.equal(list.children[1], rows[0]);
    assert.equal(innerScroll.listenerCount('scroll'), 1);
    assert.equal(outerScroll.listenerCount('scroll'), 0);
    assert.equal(handles[0].listenerCount('lostpointercapture'), 1);
    assert.equal(environment.pendingFrameCount, 1);
    assert.equal(environment.frameRequests, 1);

    window.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 200 }));
    window.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 202 }));
    innerScroll.dispatchEvent({ type: 'scroll', currentTarget: null, defaultPrevented: false });
    assert.equal(environment.pendingFrameCount, 1);
    assert.equal(environment.frameRequests, 1);

    stepAnimationFrame(1000);
    assert.equal(environment.pendingFrameCount, 0);
    assert.equal(innerScroll.scrollTop, 0);

    outerScroll.dispatchEvent({ type: 'scroll', currentTarget: null, defaultPrevented: false });
    assert.equal(environment.pendingFrameCount, 0);
    innerScroll.dispatchEvent({ type: 'scroll', currentTarget: null, defaultPrevented: false });
    assert.equal(environment.pendingFrameCount, 1);
    assert.equal(environment.frameRequests, 2);

    window.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 320 }));
    innerScroll.dispatchEvent({ type: 'scroll', currentTarget: null, defaultPrevented: false });
    window.dispatchEvent(pointer('pointermove', { clientX: 101, clientY: 321 }));
    assert.equal(environment.pendingFrameCount, 1);
    assert.equal(environment.frameRequests, 2);

    stepAnimationFrame(1001);
    assert.equal(innerScroll.scrollTop, 0);
    assert.equal(environment.pendingFrameCount, 1);

    stepAnimationFrame(1320);
    assert.equal(innerScroll.scrollTop, 0);
    assert.equal(environment.pendingFrameCount, 1);

    stepAnimationFrame(1321);
    assert.ok(innerScroll.scrollTop > 0);
    assert.equal(outerScroll.scrollTop, 80);
    assert.equal(environment.pendingFrameCount, 1);

    const frameRequestsBeforeRelease = environment.frameRequests;
    const cancellationsBeforeRelease = environment.cancelledFrameCount;
    window.dispatchEvent(pointer('pointerup', { clientX: 101, clientY: 321 }));
    assert.equal(environment.pendingFrameCount, 0);
    assert.ok(environment.cancelledFrameCount > cancellationsBeforeRelease);

    await flushPromises();

    assert.deepEqual(commits, [{ fromIndex: 0, targetIndex: 2 }]);
    assert.equal(body.classList.contains('is-dragging-data'), false);
    assert.equal(list.classList.contains('is-sorting'), false);
    assert.equal(rows[0].classList.contains('is-dragging'), false);
    assert.equal(handles[0].classList.contains('is-dragging'), false);
    assert.equal(rows[0].style.position, '');
    assert.equal(handles[0].hasPointerCapture(7), false);
    assert.equal(list.children.length, 3);
    assertDragListenersCleared(environment, innerScroll, handles[0]);

    window.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 320 }));
    innerScroll.dispatchEvent({ type: 'scroll', currentTarget: null, defaultPrevented: false });
    window.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 320 }));
    assert.equal(environment.frameRequests, frameRequestsBeforeRelease);
    assert.deepEqual(commits, [{ fromIndex: 0, targetIndex: 2 }]);
  } finally {
    abortController.abort();
    environment.restore();
  }
});

test('拖拽由 Esc 或 pointercancel 取消后释放监听、rAF 和视觉状态且不提交', async () => {
  const environment = installDragEnvironment();
  const { window, document, body } = environment;
  const { innerScroll, list, rows, handles } = createSortableFixture(document);
  const abortController = new AbortController();
  const commits = [];
  const pointer = (type, init) => new FakePointerEvent(type, { pointerId: 9, ...init });

  try {
    bindSortableRows(rows, abortController.signal, (fromIndex, targetIndex) => {
      commits.push({ fromIndex, targetIndex });
    });

    const beginDrag = () => {
      handles[0].dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 150 }));
      window.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 160 }));
    };

    beginDrag();
    assert.equal(environment.pendingFrameCount, 1);
    assert.equal(rows[0].style.position, 'fixed');

    const escapeEvent = new FakeKeyboardEvent('keydown', { key: 'Escape' });
    document.dispatchEvent(escapeEvent);
    assert.equal(escapeEvent.defaultPrevented, true);
    assert.equal(environment.pendingFrameCount, 0);
    assert.ok(environment.cancelledFrameCount > 0);

    await flushPromises();
    assert.deepEqual(commits, []);
    assert.equal(body.classList.contains('is-dragging-data'), false);
    assert.equal(list.classList.contains('is-sorting'), false);
    assert.equal(rows[0].classList.contains('is-dragging'), false);
    assert.equal(handles[0].classList.contains('is-dragging'), false);
    assert.equal(rows[0].style.position, '');
    assert.equal(handles[0].hasPointerCapture(9), false);
    assert.equal(list.children.length, 3);
    assertDragListenersCleared(environment, innerScroll, handles[0]);

    const requestsAfterEscape = environment.frameRequests;
    window.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 320 }));
    innerScroll.dispatchEvent({ type: 'scroll', currentTarget: null, defaultPrevented: false });
    assert.equal(environment.frameRequests, requestsAfterEscape);

    beginDrag();
    assert.equal(environment.pendingFrameCount, 1);
    window.dispatchEvent(pointer('pointercancel', { pointerId: 9 }));
    assert.equal(environment.pendingFrameCount, 0);

    await flushPromises();
    assert.deepEqual(commits, []);
    assert.equal(body.classList.contains('is-dragging-data'), false);
    assert.equal(rows[0].style.position, '');
    assert.equal(list.children.length, 3);
    assertDragListenersCleared(environment, innerScroll, handles[0]);

    const requestsAfterCancel = environment.frameRequests;
    window.dispatchEvent(pointer('pointermove', { clientX: 100, clientY: 320 }));
    window.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 320 }));
    innerScroll.dispatchEvent({ type: 'scroll', currentTarget: null, defaultPrevented: false });
    assert.equal(environment.frameRequests, requestsAfterCancel);
    assert.deepEqual(commits, []);
  } finally {
    abortController.abort();
    environment.restore();
  }
});

test('集合排序使用前置拖拽手柄并移除上下移动按钮', async () => {
  const collections = await readRepositoryFile(
    'src/pages/admin/_admin/js/data-form-collections.ts',
  );
  const layout = await readRepositoryFile('src/pages/admin/_admin/AdminLayout.astro');
  const styles = await readRepositoryFile('src/pages/admin/_admin/css/data-admin.css');

  assert.match(collections, /setAttribute\('data-data-drag-handle', ''\)/);
  assert.doesNotMatch(collections, /dataDataDragHandle/);
  assert.match(collections, /bindSortableRows\(sortableRows/);
  assert.doesNotMatch(collections, /appendMoveButtons/);
  assert.doesNotMatch(collections, /'上移'|'下移'/);
  assert.match(layout, /data-data-icon="drag"/);
  assert.match(layout, /mdi:drag-vertical/);
  assert.match(styles, /\.data-drag-handle\s*\{[\s\S]*touch-action:\s*none;/);
});

test('嵌套路径写入可创建对象和数组，排序结果可按路径重新读取', () => {
  const value = {};
  writeDataPath(value, ['categories', 0, 'tools'], [{ title: 'A' }, { title: 'B' }]);
  writeDataPath(value, ['categories', 0, 'tools'], moveDataItemTo(value.categories[0].tools, 0, 1));
  assert.equal(readDataPath(value, ['categories', 0, 'tools', 0, 'title']), 'B');
  assert.throws(() => writeDataPath(value, ['__proto__', 'polluted'], true), /保留名称/);
});

test('条件字段之外的值与未声明导出在写回时保留', () => {
  const source = `export const settings = {\n  type: 'image',\n  path: 'bj.jpg',\n  scrim: 0.2,\n  extra: 'keep',\n};\nexport const untouched = 'same';\n`;
  const spec = {
    path: 'src/data/settings.ts',
    title: '设置',
    schema: [
      {
        kind: 'object',
        key: 'settings',
        fields: [
          {
            kind: 'select',
            key: 'type',
            label: '类型',
            options: [
              { value: 'image', label: '图片' },
              { value: 'css', label: 'CSS' },
            ],
          },
          {
            kind: 'select',
            key: 'path',
            label: '图片',
            visibleWhen: { key: 'type', value: 'image' },
            options: [{ value: 'bj.jpg', label: 'bj.jpg' }],
          },
        ],
      },
    ],
  };
  const state = parseDataFile(spec, source);
  state.working.settings.type = 'css';
  const serialized = serializeDataFile(state);
  const settings = extractExport(serialized.source, 'settings').value;
  assert.equal(settings.path, 'bj.jpg');
  assert.equal(settings.extra, 'keep');
  assert.equal(extractExport(serialized.source, 'untouched').value, 'same');
});
