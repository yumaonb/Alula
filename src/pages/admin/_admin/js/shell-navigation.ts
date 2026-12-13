// shell-navigation.ts — 后台导航状态与移动抽屉
// 用法：import { initNavigationShell, setAccordion, setNavActive } from './shell-navigation'

import { toggleGroup } from './expand-collapse';
import { preloadMotion } from './motion';

export function setNavActive(target: HTMLElement | null): void {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-nav-path]')) {
    const active = link === target;
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function isDrawerOpen(): boolean {
  return document.getElementById('admin-nav')?.classList.contains('is-open') ?? false;
}

function setDrawer(open: boolean): void {
  document.getElementById('admin-nav')?.classList.toggle('is-open', open);
  document.querySelector('.admin-drawer-backdrop')?.classList.toggle('is-open', open);
  document.getElementById('admin-drawer-toggle')?.setAttribute('aria-expanded', String(open));
}

function measureNavSub(group: Element): void {
  // 内层高度不受折叠窗口压缩，须在切换展开状态前测量。
  const clip = group.querySelector<HTMLElement>('.admin-nav-sub-clip');
  if (!clip) return;
  group
    .querySelector<HTMLElement>('.admin-nav-sub')
    ?.style.setProperty('--sub-h', `${clip.offsetHeight}px`);
}

function initNavSubHeights(): void {
  for (const group of document.querySelectorAll('[data-nav-accordion]')) measureNavSub(group);
}

export function setAccordion(group: Element, open: boolean, byUser = false): void {
  // 常驻侧栏保留手动开合标记，切页自动展开时尊重用户选择。
  if (byUser) group.setAttribute('data-nav-user-touched', '');
  if (open) {
    const scope = group.closest('.admin-nav-list') ?? document;
    for (const other of scope.querySelectorAll('[data-nav-accordion]')) {
      if (other !== group && other.classList.contains('is-open')) setAccordion(other, false);
    }
  }

  const wasOpen = group.classList.contains('is-open');
  measureNavSub(group);
  group.querySelector('[data-nav-toggle]')?.setAttribute('aria-expanded', String(open));
  if (open === wasOpen) return;

  const wrap = group.querySelector<HTMLElement>('.admin-nav-sub');
  const clip = group.querySelector<HTMLElement>('.admin-nav-sub-clip');
  if (!wrap || !clip) {
    group.classList.toggle('is-open', open);
    return;
  }
  toggleGroup({
    wrap,
    clip,
    height: clip.offsetHeight,
    open,
    onState: () => group.classList.toggle('is-open', open),
  });
}

export function initNavigationShell(): () => void {
  // 由外壳幂等初始化，须早于 pages.ts 首次同步高亮。
  initNavSubHeights();

  void preloadMotion();

  document.getElementById('admin-drawer-toggle')?.addEventListener('click', () => {
    setDrawer(!isDrawerOpen());
  });

  for (const el of document.querySelectorAll('[data-drawer-close]')) {
    el.addEventListener('click', () => setDrawer(false));
  }

  for (const toggle of document.querySelectorAll<HTMLButtonElement>('[data-nav-toggle]')) {
    toggle.addEventListener('click', async () => {
      const group = toggle.closest('[data-nav-accordion]');
      if (!group) return;
      await preloadMotion();
      setAccordion(group, !group.classList.contains('is-open'), true);
    });
  }

  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-nav-path]')) {
    link.addEventListener('click', () => {
      setDrawer(false);
      setNavActive(link);
      const group = link.closest('[data-nav-accordion]');
      if (group) setAccordion(group, true);
    });
  }

  window.matchMedia('(max-width: 768px)').addEventListener('change', (event) => {
    if (!event.matches) setDrawer(false);
  });

  // 由外壳在弹窗均关闭时调用，保留退出键的原有优先级。
  return () => {
    if (isDrawerOpen()) setDrawer(false);
  };
}
