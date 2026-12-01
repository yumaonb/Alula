// pages.ts — 后台页面控制器（仪表盘 / 文章列表 / 文章编辑 / 分类管理 / 站点数据页）
// 用法：由 AdminLayout 引入：import "./js/pages"
// 模块只在首次加载求值一次；swup 换掉 #swup 里的内容后由 boot() 重新绑定当前页面。

import { initCategoriesPage } from './categories-page';
import { byId, whenConnected, type Cleanup } from './content-pages-utils';
import { initDataForm } from './data-form';
import { DATA_PAGE_SPECS } from './data-schemas';
import { initEditorPage } from './editor-page';
import { initPostsList } from './posts-list-page';
import { renderHead, setAccordion, setNavActive, setText } from './shell';
import { adminStore } from './store';

function pageName(): string {
  return document.querySelector('[data-admin-page]')?.getAttribute('data-admin-page') ?? '';
}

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

/* ---- 装配 ---- */
let activeCleanup: Cleanup | null = null;

/** 侧栏在 #swup 之外，切页时不会重渲染，高亮与展开态都得自己跟上 */
function syncNavActive(): void {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';

  // 取「匹配得最长」的那一项：/admin/posts/edit 既落了 /admin 的前缀、
  // 又精确匹配自己那一项，只按「能匹配就点亮」会让两项一起亮。
  // 分区首页（/admin）例外：它是所有后台页的前缀，只按完全相等算，否则每页都亮。
  // 这条判断与 AdminNav.astro 里的 isActive 是同一套，改一处要同步另一处。
  let best: HTMLAnchorElement | null = null;
  let bestLen = -1;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-nav-path]')) {
    const target = (link.dataset.navPath ?? '').replace(/\/+$/, '') || '/';
    const hit = target === path || (target !== '/admin' && path.startsWith(`${target}/`));
    if (hit && target.length > bestLen) {
      best = link;
      bestLen = target.length;
    }
  }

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
  activeCleanup?.();
  activeCleanup = null;

  syncNavActive();
  syncPageTitle();

  // 页面里的 data-conn-open 按钮（未连接遮罩与首页引导）：把点击转给顶栏的连接开关，
  // 弹窗逻辑全在 shell.ts，这里只做转发。swup 换页后旧节点被丢弃，监听随之失效。
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-conn-open]')) {
    btn.addEventListener('click', () => {
      document.getElementById('admin-conn-toggle')?.click();
    });
  }

  const name = pageName();
  if (name === 'dashboard') activeCleanup = initDashboard();
  else if (name === 'posts') activeCleanup = initPostsList();
  else if (name === 'categories') activeCleanup = initCategoriesPage();
  else if (name === 'editor') activeCleanup = initEditorPage();
  // 站点数据页（13 个）共用 data-form.ts 的结构化表单：
  // 页面名在 data-schemas.ts 的 DATA_PAGE_SPECS 里有一条就按表单页分发
  else if (name in DATA_PAGE_SPECS) activeCleanup = initDataForm(whenConnected);
}

document.addEventListener('astro:after-swap', boot);
boot();
