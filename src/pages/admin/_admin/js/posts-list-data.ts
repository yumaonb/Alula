// posts-list-data.ts — 文章列表的仓库读取与分类元数据加载
// 用法：由 ./posts-list-page.ts 引入，完整读取后一次性返回列表快照。

import { contentAdmin } from './content-admin.ts';
import { CONTENT_READ_CONCURRENCY, mapWithConcurrency, POSTS_PREFIX } from './content-pages-utils';
import { getFileTextOrNull, listCategoryMeta, listPostFiles } from './github';
import { createPostListEntry, type PostListEntry } from './posts-list-model.ts';

export interface PostListSnapshot {
  entries: Map<string, PostListEntry>;
  categories: Set<string>;
  names: Map<string, string>;
  totalCount: number;
  failedCount: number;
  categoryLoadFailed: boolean;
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
): Promise<PostListSnapshot | null> {
  const [filesResult, metadataResult] = await Promise.allSettled([
    listPostFiles(branch),
    listCategoryMeta(branch),
  ]);
  if (!isCurrent()) return null;
  if (filesResult.status === 'rejected') throw filesResult.reason;
  const metadataFiles = metadataResult.status === 'fulfilled' ? [...metadataResult.value] : [];
  const hasCategoryListFailed = metadataResult.status === 'rejected';
  if (hasCategoryListFailed) console.error('[admin-posts] 分类清单读取失败', metadataResult.reason);
  const files = filesResult.value;
  const categories = new Set(
    metadataFiles.map(([path]) => postCategoryMetaPath(path)).filter(Boolean),
  );

  const namesTask = (async (): Promise<Pick<
    PostListSnapshot,
    'names' | 'categoryLoadFailed'
  > | null> => {
    if (hasCategoryListFailed) return { names: new Map(), categoryLoadFailed: true };
    let nameFailures = 0;
    try {
      const loaded = await mapWithConcurrency(
        metadataFiles,
        CONTENT_READ_CONCURRENCY,
        async ([path, file]) => {
          if (!isCurrent()) return null;
          try {
            const remote = await getFileTextOrNull(path, branch, file.sha);
            return [postCategoryMetaPath(path), postCategoryName(remote?.text ?? null)] as const;
          } catch (error) {
            nameFailures += 1;
            if (isCurrent()) console.error('[admin-posts] 分类名称读取失败', path, error);
            return null;
          }
        },
      );
      if (!isCurrent()) return null;
      const names = new Map(
        loaded.filter(
          (entry): entry is readonly [string, string] => entry !== null && Boolean(entry[1]),
        ),
      );
      return { names, categoryLoadFailed: nameFailures > 0 };
    } catch (error) {
      if (!isCurrent()) return null;
      console.error('[admin-posts] 分类名称读取失败', error);
      return { names: new Map(), categoryLoadFailed: true };
    }
  })();

  const entriesTask = mapWithConcurrency(
    files,
    CONTENT_READ_CONCURRENCY,
    async (file): Promise<PostListEntry | null> => {
      if (!isCurrent()) return null;
      try {
        const remote = await getFileTextOrNull(file.path, branch, file.sha);
        return createPostListEntry(file.path, remote?.text ?? null, remote === null);
      } catch (error) {
        if (isCurrent()) console.error('[admin-posts] 文章读取失败', file.path, error);
        return createPostListEntry(file.path, null, true);
      }
    },
  );

  const [loadedEntries, namesSnapshot] = await Promise.all([entriesTask, namesTask]);
  if (!isCurrent() || !namesSnapshot) return null;
  const entries = new Map<string, PostListEntry>();
  let failedCount = 0;
  for (const entry of loadedEntries) {
    if (!entry) continue;
    entries.set(entry.path, entry);
    if (entry.isLoadFailed) failedCount += 1;
  }
  return {
    entries,
    categories,
    names: namesSnapshot.names,
    totalCount: files.length,
    failedCount,
    categoryLoadFailed: namesSnapshot.categoryLoadFailed,
  };
}
