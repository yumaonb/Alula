// home-widgets.test.mjs — 首页隐藏组件的启动、停止与水合契约
// 用法：pnpm test:behavior
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const readSource = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const [home, about, clock, counter] = await Promise.all([
  readSource('../../src/pages/index.astro'),
  readSource('../../src/features/about/AboutPage.astro'),
  readSource('../../src/components/widgets/Clock.svelte'),
  readSource('../../src/components/widgets/DaysCounter.svelte'),
]);

test('首页保留 client:load，只有首页统计卡启用桌面限定', () => {
  assert.match(home, /<Clock client:load\s*\/>/);
  assert.match(home, /<DaysCounter client:load desktopOnly=\{true\}\s*\/>/);
  assert.match(about, /<DaysCounter client:load\s*\/>/);
});

test('时钟只在首页右栏显示时运行，并清理定时器、动画帧和监听器', () => {
  assert.match(clock, /matchMedia\('\(min-width: 828px\)'\)/);
  assert.match(clock, /if \(desktopQuery\.matches\) startClock\(\);\s*else stopClock\(\);/);
  assert.match(clock, /if \(!isRunning \|\| document\.hidden \|\| timer !== null\) return;/);
  assert.match(clock, /cancelAnimationFrame\(raf\)/);
  assert.match(
    clock,
    /desktopQuery\.removeEventListener\('change', onDesktopChange\);\s*stopClock\(\);/,
  );
});

test('首页统计卡隐藏时不请求 GitHub，离开桌面会清理并取消本轮工作', () => {
  assert.match(counter, /let \{ desktopOnly = false \}: Props = \$props\(\);/);
  assert.match(counter, /matchMedia\('\(min-width: 828px\)'\)/);
  assert.match(counter, /if \(!desktopOnly\) \{\s*startCounter\(\);\s*return stopCounter;/);
  assert.match(
    counter,
    /if \(!projectsLoaded\) \{\s*const controller = new AbortController\(\);\s*projectsController = controller;\s*void loadProjects\(activeRun, controller\);/,
  );
  assert.match(counter, /fetchRepoCount\(controller\.signal\)/);
  assert.match(
    counter,
    /clearTimeout\(midnightTimer\);\s*midnightTimer = null;\s*projectsController\?\.abort\(\);/,
  );
  assert.match(
    counter,
    /desktopQuery\.removeEventListener\('change', onDesktopChange\);\s*stopCounter\(\);/,
  );
});
