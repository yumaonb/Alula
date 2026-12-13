// category-model.ts — 后台分类树、统计与安全删除规则
// 用法：分类页控制器引入：import { buildCategoryRecords } from './category-model'

import { contentAdmin } from './content-admin.ts';
import type { StagedChange } from './store';

const POSTS_PREFIX = 'src/content/posts/';

export interface CategoryRecord {
  path: string;
  source: string | null;
  original: string | null;
  metaExists: boolean;
  isDeleted: boolean;
  loadFailed: boolean;
  directCount: number;
  totalCount: number;
}

export interface CategoryTreeNode {
  path: string;
  name: string;
  record: CategoryRecord;
  children: CategoryTreeNode[];
}

export interface CategoryMetaValue {
  name: string;
  description: string;
  isValid: boolean;
}

export function categoryCountDisplay(record: CategoryRecord): {
  label: string;
  description: string;
} {
  return {
    label: `${record.directCount} 本级`,
    description: `本级 ${record.directCount} 篇文章，含子分类共 ${record.totalCount} 篇`,
  };
}

export function getCategorySelectionState(
  selectedPaths: ReadonlySet<string>,
  visibleSelectablePaths: readonly string[],
): {
  selectedCount: number;
  selectedVisibleCount: number;
  isAllVisibleSelected: boolean;
  isPartiallyVisibleSelected: boolean;
} {
  const selectedVisibleCount = visibleSelectablePaths.filter((path) =>
    selectedPaths.has(path),
  ).length;
  return {
    selectedCount: selectedPaths.size,
    selectedVisibleCount,
    isAllVisibleSelected:
      visibleSelectablePaths.length > 0 && selectedVisibleCount === visibleSelectablePaths.length,
    isPartiallyVisibleSelected:
      selectedVisibleCount > 0 && selectedVisibleCount < visibleSelectablePaths.length,
  };
}

export function metaPathOf(categoryPath: string): string {
  return `${POSTS_PREFIX}${categoryPath}/index.json`;
}

export function categoryPathFromMetaPath(metaPath: string): string {
  return metaPath.slice(POSTS_PREFIX.length, -'/index.json'.length);
}

export function categoryLabel(path: string): string {
  return path.split('/').pop() ?? path;
}

export function categoryMetaValue(record: CategoryRecord): CategoryMetaValue {
  const parsed = contentAdmin.parseCategoryMeta(record.source);
  return {
    name: typeof parsed.data.name === 'string' ? parsed.data.name : '',
    description: typeof parsed.data.description === 'string' ? parsed.data.description : '',
    isValid: parsed.isValid,
  };
}

export function buildCategoryRecords(
  remotePostPaths: ReadonlySet<string>,
  remoteMetaPaths: ReadonlySet<string>,
  remoteMetaSources: ReadonlyMap<string, string | null>,
  remoteMetaFailures: ReadonlySet<string>,
  changes: readonly StagedChange[],
): CategoryRecord[] {
  const changesByPath = new Map(changes.map((change) => [change.path, change] as const));
  const postPaths = new Set(remotePostPaths);
  for (const change of changes) {
    if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('.md')) continue;
    if (change.content === null) postPaths.delete(change.path);
    else postPaths.add(change.path);
  }

  const postDirectories = [...postPaths]
    .map((path) => contentAdmin.categoryPathOf(path))
    .filter(Boolean);
  const categoryPaths = new Set(contentAdmin.categoryPathsOf(postDirectories));

  for (const metaPath of remoteMetaPaths) {
    const change = changesByPath.get(metaPath);
    if (change?.content === null) continue;
    const categoryPath = categoryPathFromMetaPath(metaPath);
    if (categoryPath) categoryPaths.add(categoryPath);
  }
  for (const change of changes) {
    if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('/index.json')) continue;
    if (change.content === null) continue;
    const categoryPath = categoryPathFromMetaPath(change.path);
    if (categoryPath) categoryPaths.add(categoryPath);
  }

  return contentAdmin
    .categoryPathsOf([...categoryPaths])
    .sort((a, b) => a.localeCompare(b))
    .map((path) => {
      const metaPath = metaPathOf(path);
      const change = changesByPath.get(metaPath);
      const hasRemoteMeta = remoteMetaPaths.has(metaPath);
      const isDeleted = change?.content === null;
      const remoteSource = remoteMetaSources.get(metaPath) ?? null;
      const source = change ? (isDeleted ? change.original : change.content) : remoteSource;
      const original = change ? change.original : remoteSource;
      let directCount = 0;
      let totalCount = 0;
      for (const postPath of postPaths) {
        const postCategory = contentAdmin.categoryPathOf(postPath);
        if (postCategory !== path && !postCategory.startsWith(`${path}/`)) continue;
        totalCount++;
        if (postCategory === path) directCount++;
      }

      return {
        path,
        source,
        original,
        metaExists: isDeleted ? false : change ? change.content !== null : hasRemoteMeta,
        isDeleted,
        loadFailed: !change && hasRemoteMeta && remoteMetaFailures.has(metaPath),
        directCount,
        totalCount,
      };
    });
}

export function buildCategoryTree(records: readonly CategoryRecord[]): CategoryTreeNode[] {
  const byPath = new Map<string, CategoryTreeNode>();
  for (const record of records) {
    const meta = categoryMetaValue(record);
    byPath.set(record.path, {
      path: record.path,
      name: meta.name || categoryLabel(record.path),
      record,
      children: [],
    });
  }

  const roots: CategoryTreeNode[] = [];
  for (const node of byPath.values()) {
    const separator = node.path.lastIndexOf('/');
    const parentPath = separator < 0 ? '' : node.path.slice(0, separator);
    const parent = byPath.get(parentPath);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  const sortNodes = (nodes: CategoryTreeNode[]): void => {
    nodes.sort(
      (left, right) => left.name.localeCompare(right.name) || left.path.localeCompare(right.path),
    );
    for (const node of nodes) sortNodes(node.children);
  };
  sortNodes(roots);
  return roots;
}

export function filterCategoryTree(
  nodes: readonly CategoryTreeNode[],
  query: string,
): CategoryTreeNode[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized)
    return nodes.map((node) => ({ ...node, children: filterCategoryTree(node.children, '') }));

  return nodes.flatMap((node) => {
    const matches = categoryMatchesQuery(node.record, normalized);
    const children = filterCategoryTree(node.children, normalized);
    return matches || children.length > 0 ? [{ ...node, children }] : [];
  });
}

export function countCategoryMatches(categories: readonly CategoryRecord[], query: string): number {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return categories.length;
  return categories.filter((record) => categoryMatchesQuery(record, normalized)).length;
}

function categoryMatchesQuery(record: CategoryRecord, normalizedQuery: string): boolean {
  const meta = categoryMetaValue(record);
  return [record.path, meta.name, meta.description]
    .join('\n')
    .toLocaleLowerCase()
    .includes(normalizedQuery);
}

export function deleteBlockedReason(
  record: CategoryRecord,
  categories: readonly CategoryRecord[],
): string {
  const meta = categoryMetaValue(record);
  if (record.loadFailed) return 'index.json 读取失败，无法确认能否安全删除。';
  if (record.isDeleted) return '这个分类已经暂存删除。';
  if (!record.metaExists) return '这个分类还没有 index.json，没有可删除的元数据。';
  if (!meta.isValid) return 'index.json 内容无效，请先修正元数据后再删除。';
  if (record.directCount > 0) return '本级仍有文章，先移动或删除文章后才能删除分类。';
  const descendants = categories.filter((item) => item.path.startsWith(`${record.path}/`));
  if (descendants.some((item) => item.totalCount > 0)) {
    return '子分类里仍有文章，先处理这些文章后才能删除分类。';
  }
  if (descendants.length > 0) return '仍有子分类目录，先删除子分类元数据后才能删除这个分类。';
  return '';
}
