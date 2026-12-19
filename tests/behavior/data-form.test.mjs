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
import { resolveSortTarget } from '../../src/pages/admin/_admin/js/data-form-drag.ts';
import { extractExport } from '../../src/pages/admin/_admin/js/ts-literal.ts';

async function readRepositoryFile(path) {
  return readFile(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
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
