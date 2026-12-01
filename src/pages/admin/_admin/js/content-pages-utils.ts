// content-pages-utils.ts — 内容管理页共用的 DOM、并发与连接订阅工具
// 用法：由分类管理、文章列表与文章编辑页控制器引入：import { byId } from "./content-pages-utils"

import { formatError } from './github';
import { renderRateLimit } from './shell';
import { toast } from './toast';
import { adminStore } from './store';

export type Cleanup = () => void;

export const POSTS_PREFIX = 'src/content/posts/';
export const CONTENT_READ_CONCURRENCY = 4;

export function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function renderListSkeleton(list: HTMLUListElement, rows = 4): void {
  list.textContent = '';
  for (let index = 0; index < rows; index++) {
    const row = document.createElement('li');
    row.className = 'admin-skeleton-row';
    const line = document.createElement('span');
    line.className = 'admin-skeleton-line';
    row.appendChild(line);
    list.appendChild(row);
  }
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await mapper(items[index]);
    }
  }

  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

/** 连上之后跑一次；断开再连会重跑。 */
export function whenConnected(run: () => Promise<void>): Cleanup {
  let loaded = false;
  return adminStore.subscribe((state) => {
    if (!state.connected) {
      loaded = false;
      return;
    }
    if (loaded) return;
    loaded = true;
    void run()
      .catch((err: unknown) => {
        loaded = false;
        toast(formatError(err), 'error');
      })
      .finally(renderRateLimit);
  });
}
