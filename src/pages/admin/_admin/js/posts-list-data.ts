// posts-list-data.ts — 文章列表的仓库读取与分类元数据加载
// 用法：由 ./posts-list-page.ts 引入，失效请求不再安排后续读取。

import { contentAdmin } from './content-admin.ts';
import { CONTENT_READ_CONCURRENCY, mapWithConcurrency, POSTS_PREFIX } from './content-pages-utils';
import { getFileTextOrNull, listCategoryMeta, listPostFiles } from './github';
import { createPostListEntry, type PostListEntry } from './posts-list-model.ts';

export interface PostListLoadProgress {
  loadedCount: number;
  totalCount: number;
  failedCount: number;
}

export interface PostListLoadHandlers {
  onTree(snapshot: {
    entries: Map<string, PostListEntry>;
    categories: Set<string>;
    totalCount: number;
    categoryLoadFailed: boolean;
  }): void;
  onEntries(entries: PostListEntry[], progress: PostListLoadProgress): void;
  onCategories(names: Map<string, string>, failedCount: number, hasFailed: boolean): void;
  onComplete(progress: PostListLoadProgress): void;
}

export function postCategoryMetaPath(path: string): string {
  return path.slice(POSTS_PREFIX.length, -'/index.json'.length);
}

export function postCategoryName(source: string | null): string {
  const parsed = contentAdmin.parseCategoryMeta(source);
  return typeof parsed.data.name === 'string' ? parsed.data.name.trim() : '';
}

export async function loadPostListData(
  branch: string,
  isCurrent: () => boolean,
  handlers: PostListLoadHandlers,
): Promise<void> {
  const [filesResult, metadataResult] = await Promise.allSettled([
    listPostFiles(branch),
    listCategoryMeta(branch),
  ]);
  if (!isCurrent()) return;
  if (filesResult.status === 'rejected') throw filesResult.reason;
  const metadataFiles = metadataResult.status === 'fulfilled' ? [...metadataResult.value] : [];
  const categoryLoadFailed = metadataResult.status === 'rejected';
  if (categoryLoadFailed) console.error('[admin-posts] 分类清单读取失败', metadataResult.reason);
  const files = filesResult.value;
  const categories = new Set(
    metadataFiles.map(([path]) => postCategoryMetaPath(path)).filter(Boolean),
  );
  handlers.onTree({
    entries: new Map(),
    categories,
    totalCount: files.length,
    categoryLoadFailed,
  });

  const namesTask = (async () => {
    if (categoryLoadFailed) {
      handlers.onCategories(new Map(), 0, true);
      return;
    }
    let failedCount = 0;
    const loaded = await mapWithConcurrency(
      metadataFiles,
      CONTENT_READ_CONCURRENCY,
      async ([path, file]) => {
        if (!isCurrent()) return null;
        try {
          const remote = await getFileTextOrNull(path, branch, file.sha);
          return [postCategoryMetaPath(path), postCategoryName(remote?.text ?? null)] as const;
        } catch (error) {
          failedCount += 1;
          if (isCurrent()) console.error('[admin-posts] 分类名称读取失败', path, error);
          return null;
        }
      },
    );
    if (!isCurrent()) return;
    handlers.onCategories(
      new Map(
        loaded.filter(
          (entry): entry is readonly [string, string] => entry !== null && Boolean(entry[1]),
        ),
      ),
      failedCount,
      false,
    );
  })().catch((error: unknown) => {
    if (!isCurrent()) return;
    console.error('[admin-posts] 分类名称读取失败', error);
    handlers.onCategories(new Map(), metadataFiles.length, true);
  });

  let loadedCount = 0;
  let failedCount = 0;
  for (let offset = 0; offset < files.length; offset += CONTENT_READ_CONCURRENCY) {
    if (!isCurrent()) return;
    const batch = files.slice(offset, offset + CONTENT_READ_CONCURRENCY);
    const loaded = await mapWithConcurrency(batch, CONTENT_READ_CONCURRENCY, async (file) => {
      if (!isCurrent()) return null;
      try {
        const remote = await getFileTextOrNull(file.path, branch, file.sha);
        return createPostListEntry(file.path, remote?.text ?? null, remote === null);
      } catch (error) {
        if (isCurrent()) console.error('[admin-posts] 文章读取失败', file.path, error);
        return createPostListEntry(file.path, null, true);
      }
    });
    if (!isCurrent()) return;
    const entries = loaded.filter((entry) => entry !== null);
    loadedCount += entries.length;
    failedCount += entries.filter((entry) => entry.isLoadFailed).length;
    handlers.onEntries(entries, { loadedCount, totalCount: files.length, failedCount });
  }

  if (!isCurrent()) return;
  handlers.onComplete({ loadedCount, totalCount: files.length, failedCount });
  await namesTask;
}
