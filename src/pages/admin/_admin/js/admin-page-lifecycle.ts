// admin-page-lifecycle.ts — 管理后台控制器的异步装配与清理
// 用法：由 pages.ts 引入：import { createAdminPageLifecycle } from './admin-page-lifecycle'

import type { Cleanup } from './content-pages-utils';

type PageControllerLoader = () => Promise<() => Cleanup>;

export function createAdminPageLifecycle(onError: (error: unknown) => void) {
  let revision = 0;
  let activeCleanup: Cleanup | null = null;

  function cancel(): void {
    revision++;
    const cleanup = activeCleanup;
    activeCleanup = null;
    cleanup?.();
  }

  async function load(
    loader: PageControllerLoader | null,
    isCurrent: () => boolean,
  ): Promise<void> {
    cancel();
    if (!loader) return;

    const requestRevision = revision;
    try {
      const initialize = await loader();
      if (requestRevision !== revision || !isCurrent()) return;
      activeCleanup = initialize();
    } catch (error) {
      if (requestRevision === revision && isCurrent()) onError(error);
    }
  }

  return { load, cancel };
}
