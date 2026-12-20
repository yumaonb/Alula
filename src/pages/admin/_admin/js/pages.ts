// pages.ts — 后台页面控制器按需分发
// 用法：由 AdminLayout 引入：import "./js/pages"
// 模块只在首次加载求值一次；swup 换页后按当前页面加载并绑定对应控制器。

import { getAdminActivePath } from './admin-navigation';
import { byId, whenConnected, type Cleanup } from './content-pages-utils';
import { DATA_PAGE_SPECS } from './data-schemas';
import { renderHead, setText } from './shell';
import { setAccordion, setNavActive } from './shell-navigation';
import { adminStore } from './store';
import { createAdminPageLifecycle } from './admin-page-lifecycle';

type PageController = () => Cleanup;

/**
 * 顶栏在 #swup 之外，swup 换页不会替换它，所以标题得自己更新。
 * 文案取自当前页面根元素上的 data-admin-title。
 */
function syncPageTitle(): void {
  const root = document.querySelector('[data-admin-page]');
  const title = root?.getAttribute('data-admin-title') ?? '';
  const target = byId('admin-topbar-title');
  if (target && title) target.textContent = title;
}

/* ---- 仪表盘 ---- */
/** 首页「仓库状态」卡从 adminStore 取数；未连接 / 已连接的显隐由外壳的 .is-connected 类负责，这里只填值 */
function initDashboard(): Cleanup {
  function render(): void {
    const { connected, config, changes } = adminStore.state;
    if (!connected) return;
    setText('admin-dash-repo', `${config.owner}/${config.repo}`);
    setText('admin-dash-branch', config.branch);
    renderHead('admin-dash-head-link', 'admin-dash-head');
    setText('admin-dash-staged', String(changes.length));
  }
  return adminStore.subscribe(render);
}

function loadPageController(name: string): (() => Promise<PageController>) | null {
  if (name === 'dashboard') return async () => initDashboard;
  if (name === 'posts') return async () => (await import('./posts-list-page')).initPostsList;
  if (name === 'categories')
    return async () => (await import('./categories-page')).initCategoriesPage;
  if (name === 'editor') return async () => (await import('./editor-page')).initEditorPage;
  if (Object.hasOwn(DATA_PAGE_SPECS, name)) {
    return async () => {
      const { initDataForm } = await import('./data-form');
      return () => initDataForm(whenConnected);
    };
  }
  return null;
}

/* ---- 装配 ---- */
const pageLifecycle = createAdminPageLifecycle((error: unknown) => {
  console.error('[admin-pages] 页面控制器加载失败', error);
});

/** 侧栏在 #swup 之外，切页时不会重渲染，高亮与展开态都得自己跟上 */
function syncNavActive(): void {
  const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-nav-path]')];
  const activePath = getAdminActivePath(
    window.location.pathname,
    links.map((link) => link.dataset.navPath ?? ''),
  );
  const best = links.find((link) => link.dataset.navPath === activePath) ?? null;

  // 一项都没匹配上（例如将来加了没登记进侧栏的页面）就全部清掉，
  // 别让上一页的高亮留在那儿
  setNavActive(best);

  // 命中的那一项如果藏在收起的二级菜单里，就是「亮着但看不见」，
  // 所以把它所在的父项展开。但只对「没被用户手动开合过」的组这么做：
  // 用户特意收起过的组，一切页又被弹开，会显得不听话。
  for (const group of document.querySelectorAll('[data-nav-accordion]')) {
    if (!best || !group.contains(best)) continue;
    if (group.hasAttribute('data-nav-user-touched')) continue;
    setAccordion(group, true);
  }
}

function boot(): void {
  document.getElementById('swup')?.scrollTo({ top: 0 });
  syncNavActive();
  syncPageTitle();

  const root = document.querySelector('[data-admin-page]');
  const name = root?.getAttribute('data-admin-page') ?? '';
  void pageLifecycle.load(
    loadPageController(name),
    () => root !== null && document.querySelector('[data-admin-page]') === root,
  );
}

document.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element) || !target.closest('[data-conn-open]')) return;
  document.getElementById('admin-conn-toggle')?.click();
});
document.addEventListener('swup:content:replace', boot);
boot();
