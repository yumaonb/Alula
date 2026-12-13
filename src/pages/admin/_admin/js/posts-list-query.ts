// posts-list-query.ts — 文章列表的筛选地址、稳定排序与分页
// 用法：由 ./posts-list-page.ts 引入，业务测试可直接运行纯查询。

import { contentAdmin } from './content-admin.ts';
import type { PostListEntry } from './posts-list-model.ts';

const SORT_VALUES = ['pinned', 'newest', 'oldest', 'title-asc', 'title-desc'] as const;
const STATUS_VALUES = ['all', 'visible', 'hidden', 'staged', 'deleting', 'failed'] as const;
const PAGE_SIZES = [20, 50, 100];

export interface PostListQuery {
  query: string;
  categories: string[];
  tags: string[];
  status: (typeof STATUS_VALUES)[number];
  sort: (typeof SORT_VALUES)[number];
  page: number;
  pageSize: number;
}

function positiveInteger(value: string | null): number {
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value)
    : 1;
}

function read(search: string): PostListQuery {
  const params = new URLSearchParams(search);
  const status = params.get('status');
  const sort = params.get('sort');
  const pageSize = positiveInteger(params.get('size'));
  return {
    query: params.get('q') ?? '',
    categories: [
      ...new Set(
        params.getAll('category').flatMap((path) => {
          if (path === '__root__') return [path];
          const normalized = contentAdmin.normalizeCategoryPath(path);
          return normalized ? [normalized] : [];
        }),
      ),
    ],
    tags: [
      ...new Set(
        params
          .getAll('tag')
          .map((tag) => tag.trim())
          .filter(Boolean),
      ),
    ],
    status: STATUS_VALUES.find((value) => value === status) ?? 'all',
    sort: SORT_VALUES.find((value) => value === sort) ?? 'pinned',
    page: positiveInteger(params.get('page')),
    pageSize: PAGE_SIZES.includes(pageSize) ? pageSize : 20,
  };
}

function search(state: PostListQuery, previousSearch: string): string {
  const params = new URLSearchParams(previousSearch);
  for (const key of ['q', 'category', 'tag', 'status', 'sort', 'page', 'size']) params.delete(key);
  if (state.query.trim()) params.set('q', state.query.trim());
  for (const path of new Set(state.categories)) params.append('category', path);
  for (const tag of new Set(state.tags)) params.append('tag', tag);
  if (state.status !== 'all') params.set('status', state.status);
  if (state.sort !== 'pinned') params.set('sort', state.sort);
  if (state.page > 1) params.set('page', String(state.page));
  if (state.pageSize !== 20) params.set('size', String(state.pageSize));
  const value = params.toString();
  return value ? `?${value}` : '';
}

function matchesStatus(entry: PostListEntry, status: PostListQuery['status']): boolean {
  if (status === 'visible') return !entry.hidden && !entry.isDeleting && !entry.isLoadFailed;
  if (status === 'hidden') return entry.hidden && !entry.isDeleting && !entry.isLoadFailed;
  if (status === 'staged') return entry.isStaged;
  if (status === 'deleting') return entry.isDeleting;
  if (status === 'failed') return entry.isLoadFailed;
  return true;
}

function compare(a: PostListEntry, b: PostListEntry, sort: PostListQuery['sort']): number {
  if (sort === 'pinned' && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  const fallback = a.path.localeCompare(b.path, 'zh-CN');
  if (sort.startsWith('title-')) {
    const order = a.title.localeCompare(b.title, 'zh-CN', { numeric: true });
    return (sort === 'title-asc' ? order : -order) || fallback;
  }
  if (!a.date || !b.date) return (a.date ? -1 : b.date ? 1 : 0) || fallback;
  const order = a.date.localeCompare(b.date);
  return (sort === 'oldest' ? order : -order) || fallback;
}

function matchesQuery(entry: PostListEntry, query: string): boolean {
  if (!query) return true;
  return (
    [entry.title, entry.path, entry.description, ...entry.tags].some((value) =>
      value.toLocaleLowerCase().includes(query),
    ) || entry.bodyText.includes(query)
  );
}

function select(entries: PostListEntry[], state: PostListQuery) {
  const query = state.query.trim().toLocaleLowerCase();
  const matched = contentAdmin
    .filterPosts(entries, { ...state, query: '' })
    .filter((entry) => matchesQuery(entry, query))
    .filter((entry) => matchesStatus(entry, state.status))
    .sort((a, b) => compare(a, b, state.sort));
  const pageCount = Math.max(1, Math.ceil(matched.length / state.pageSize));
  const page = Math.max(1, Math.min(pageCount, state.page));
  const offset = (page - 1) * state.pageSize;
  return {
    matched,
    rows: matched.slice(offset, offset + state.pageSize),
    page,
    pageCount,
    start: matched.length ? offset + 1 : 0,
    end: Math.min(offset + state.pageSize, matched.length),
  };
}

export const postsListQuery = { read, search, select };
