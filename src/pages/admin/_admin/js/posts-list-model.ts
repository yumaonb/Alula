// posts-list-model.ts — 文章列表的仓库快照、暂存合并与批量变更计划
// 用法：由 ./posts-list-page.ts 与 ./posts-list-data.ts 引入。

import { contentAdmin, type FilterablePost } from './content-admin.ts';
import type { StagedChange } from './store.ts';

export interface PostListEntry extends FilterablePost {
  date: string;
  source: string | null;
  original: string | null;
  isStaged: boolean;
  isDeleting: boolean;
  isLoadFailed: boolean;
  hidden: boolean;
  pinned: boolean;
}

export type PostFlagAction = 'pin' | 'unpin' | 'hide' | 'show';

export const postFlagActions = {
  pin: { field: 'pinned', value: true, label: '置顶' },
  unpin: { field: 'pinned', value: false, label: '取消置顶' },
  hide: { field: 'hidden', value: true, label: '隐藏' },
  show: { field: 'hidden', value: false, label: '取消隐藏' },
} as const;

export function createPostListEntry(
  path: string,
  source: string | null,
  isLoadFailed = false,
): PostListEntry {
  const parsed = contentAdmin.parseFrontmatter(source ?? '');
  return {
    path,
    title: parsed.title || contentAdmin.fileStem(path),
    date: parsed.date,
    description: parsed.description,
    category: contentAdmin.categoryPathOf(path),
    tags: parsed.tags,
    bodyText: contentAdmin.markdownToPlainText(parsed.body).toLocaleLowerCase(),
    source,
    original: source,
    isStaged: false,
    isDeleting: false,
    isLoadFailed,
    hidden: parsed.hidden,
    pinned: parsed.pinned,
  };
}

export function mergePostListChanges(
  baseEntries: ReadonlyMap<string, PostListEntry>,
  changes: readonly StagedChange[],
): PostListEntry[] {
  const effective = new Map(baseEntries);
  for (const change of changes) {
    if (!change.path.startsWith('src/content/posts/') || !change.path.endsWith('.md')) continue;
    const entry = createPostListEntry(change.path, change.content ?? change.original);
    effective.set(change.path, {
      ...entry,
      original: change.original,
      isStaged: true,
      isDeleting: change.content === null,
    });
  }
  return [...effective.values()];
}

export function postSelectionBlockedReason(entry: PostListEntry): string {
  if (entry.isLoadFailed) return '文章内容读取失败';
  if (entry.isDeleting) return '文章已暂存删除';
  if (entry.source === null) return '文章内容不可用';
  return '';
}

export function planPostFlagChanges(
  entries: readonly PostListEntry[],
  paths: ReadonlySet<string>,
  action: PostFlagAction,
): StagedChange[] {
  const config = postFlagActions[action];
  return entries.flatMap((entry) => {
    if (!paths.has(entry.path) || postSelectionBlockedReason(entry)) return [];
    const parsed = contentAdmin.parseFrontmatter(entry.source ?? '');
    if (parsed[config.field] === config.value) return [];
    return [
      {
        path: entry.path,
        original: entry.original,
        content: contentAdmin.serializePostMarkdown({ ...parsed, [config.field]: config.value }),
      },
    ];
  });
}

export function planPostDeletions(entries: readonly PostListEntry[], paths: ReadonlySet<string>) {
  const targets = entries.filter(
    (entry) => paths.has(entry.path) && !postSelectionBlockedReason(entry),
  );
  return {
    discardPaths: targets.filter((entry) => entry.original === null).map((entry) => entry.path),
    changes: targets
      .filter((entry) => entry.original !== null)
      .map((entry): StagedChange => ({
        path: entry.path,
        content: null,
        original: entry.original,
      })),
  };
}
