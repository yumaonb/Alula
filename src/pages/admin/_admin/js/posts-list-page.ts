// posts-list-page.ts — 后台文章列表的筛选、排序与编辑入口
// 用法：由 pages.ts 按 data-admin-page="posts" 分发：initPostsList()

import { contentAdmin, type FilterablePost } from './content-admin';
import {
  byId,
  CONTENT_READ_CONCURRENCY,
  mapWithConcurrency,
  POSTS_PREFIX,
  renderListSkeleton,
  whenConnected,
  type Cleanup,
} from './content-pages-utils';
import { getFileTextOrNull, listCategoryMeta, listPostFiles } from './github';
import { adminStore } from './store';

interface PostListEntry extends FilterablePost {
  date: string;
  isStaged: boolean;
  isDeleting: boolean;
  isLoadFailed: boolean;
  hidden: boolean;
  pinned: boolean;
}

function addBadge(parent: HTMLElement, text: string, className = 'badge'): HTMLSpanElement {
  const badge = document.createElement('span');
  badge.className = className;
  badge.textContent = text;
  parent.appendChild(badge);
  return badge;
}

function makePostListEntry(
  path: string,
  source: string | null,
  isStaged: boolean,
  isDeleting: boolean,
  isLoadFailed: boolean,
): PostListEntry {
  const parsed = contentAdmin.parseFrontmatter(source ?? '');
  return {
    path,
    title: parsed.title || contentAdmin.fileStem(path),
    date: parsed.date,
    description: parsed.description,
    category: contentAdmin.categoryPathOf(path),
    tags: parsed.tags,
    bodyText: contentAdmin.markdownToPlainText(parsed.body),
    isStaged,
    isDeleting,
    isLoadFailed,
    hidden: parsed.hidden,
    pinned: parsed.pinned,
  };
}

function categoryMetaPathFromDirectory(path: string): string {
  return path.slice(POSTS_PREFIX.length, -'/index.json'.length);
}

export function initPostsList(): Cleanup {
  const cleanups: Cleanup[] = [];
  const list = byId<HTMLUListElement>('admin-posts-list');
  const filter = byId<HTMLInputElement>('admin-posts-filter');
  const filterClear = byId<HTMLButtonElement>('admin-posts-filter-clear');
  const categoryFilter = byId<HTMLSelectElement>('admin-posts-category-filter');
  const tagFilter = byId<HTMLSelectElement>('admin-posts-tag-filter');
  const count = byId<HTMLElement>('admin-posts-count');
  let baseEntries = new Map<string, PostListEntry>();
  let entries: PostListEntry[] = [];
  let metaCategoryPaths = new Set<string>();
  let isLoading = false;
  let loadFailed = false;
  let hasLoaded = false;

  function syncFilterClearState(): void {
    if (!filterClear) return;
    filterClear.disabled = !(filter?.value.trim() || categoryFilter?.value || tagFilter?.value);
  }

  function syncFilterOptions(): void {
    if (categoryFilter) {
      const categoryPaths = new Set<string>();
      for (const entry of entries) {
        for (const path of contentAdmin.categoryPathsOf([entry.category])) categoryPaths.add(path);
      }
      for (const path of metaCategoryPaths) categoryPaths.add(path);

      const current = categoryFilter.value;
      categoryFilter.textContent = '';
      const allOption = document.createElement('option');
      allOption.value = '';
      allOption.textContent = '全部分类';
      categoryFilter.appendChild(allOption);

      const rootOption = document.createElement('option');
      rootOption.value = contentAdmin.ROOT_CATEGORY_FILTER;
      rootOption.textContent = '根目录';
      categoryFilter.appendChild(rootOption);

      for (const path of [...categoryPaths].sort((a, b) => a.localeCompare(b))) {
        const option = document.createElement('option');
        option.value = path;
        option.textContent = path;
        categoryFilter.appendChild(option);
      }
      categoryFilter.value = current;
      if (categoryFilter.value !== current) categoryFilter.value = '';
    }

    if (tagFilter) {
      const current = tagFilter.value;
      const tags = new Set<string>();
      for (const entry of entries) {
        for (const tag of entry.tags) tags.add(tag);
      }

      tagFilter.textContent = '';
      const allOption = document.createElement('option');
      allOption.value = '';
      allOption.textContent = '全部标签';
      tagFilter.appendChild(allOption);

      for (const tag of [...tags].sort((a, b) => a.localeCompare(b))) {
        const option = document.createElement('option');
        option.value = tag;
        option.textContent = tag;
        tagFilter.appendChild(option);
      }
      tagFilter.value = current;
      if (tagFilter.value !== current) tagFilter.value = '';
    }

    syncFilterClearState();
  }

  function rebuildEntries(): void {
    const effective = new Map(baseEntries);
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('.md')) continue;
      const base = baseEntries.get(change.path);
      if (change.content === null) {
        if (base) effective.set(change.path, { ...base, isStaged: true, isDeleting: true });
        continue;
      }
      effective.set(
        change.path,
        makePostListEntry(change.path, change.content, true, false, false),
      );
    }

    entries = [...effective.values()].sort(
      (a, b) => (b.date || '').localeCompare(a.date || '') || a.path.localeCompare(b.path),
    );
  }

  function render(): void {
    if (!list || isLoading) return;
    syncFilterClearState();
    const shown = contentAdmin.filterPosts(entries, {
      query: filter?.value ?? '',
      category: categoryFilter?.value ?? '',
      tag: tagFilter?.value ?? '',
    });

    if (count) {
      count.textContent =
        shown.length === entries.length
          ? `${entries.length} 篇文章`
          : `筛选命中 ${shown.length} / ${entries.length} 篇`;
    }

    list.textContent = '';
    if (shown.length === 0) {
      const item = document.createElement('li');
      item.className = 'empty';
      item.textContent = loadFailed
        ? '文章列表加载失败'
        : entries.length === 0
          ? '仓库里还没有文章'
          : '没有匹配的文章';
      list.appendChild(item);
      return;
    }

    for (const entry of shown) {
      const row = document.createElement('li');
      row.className = 'content-post-row';

      const main = document.createElement('div');
      main.className = 'content-post-main';

      const titleLine = document.createElement('div');
      titleLine.className = 'content-post-title-line';
      const title = document.createElement('span');
      title.className = 'content-post-title';
      title.textContent = entry.title;
      titleLine.appendChild(title);

      if (entry.isLoadFailed) addBadge(titleLine, '加载失败', 'badge is-error');
      else if (entry.isDeleting) addBadge(titleLine, '已暂存删除', 'badge is-delete');
      else if (entry.isStaged) addBadge(titleLine, '已暂存', 'badge is-staged');
      if (entry.pinned) addBadge(titleLine, '置顶', 'badge');
      if (entry.hidden) addBadge(titleLine, '隐藏', 'badge');
      main.appendChild(titleLine);

      const path = document.createElement('span');
      path.className = 'content-post-path';
      path.textContent = entry.path.slice(POSTS_PREFIX.length);
      main.appendChild(path);

      const summary = document.createElement('p');
      summary.className = 'content-post-summary';
      summary.textContent = entry.isLoadFailed
        ? '文章内容读取失败，暂时只能查看路径。'
        : entry.isDeleting
          ? '这篇文章已暂存删除，提交前仍可进入编辑页恢复。'
          : entry.description || contentAdmin.excerpt(entry.bodyText) || '暂无摘要';
      main.appendChild(summary);

      const meta = document.createElement('div');
      meta.className = 'content-post-meta';
      if (entry.date) {
        const date = document.createElement('span');
        date.className = 'content-post-date';
        date.textContent = entry.date;
        meta.appendChild(date);
      }

      const category = document.createElement('button');
      category.type = 'button';
      category.className = 'content-chip content-chip--category content-chip--action';
      category.textContent = entry.category || '根目录';
      category.dataset.filterCategory = entry.category || contentAdmin.ROOT_CATEGORY_FILTER;
      meta.appendChild(category);

      for (const tag of entry.tags) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'content-chip content-chip--action';
        chip.textContent = tag;
        chip.dataset.filterTag = tag;
        meta.appendChild(chip);
      }
      main.appendChild(meta);
      row.appendChild(main);

      const actions = document.createElement('div');
      actions.className = 'content-post-actions';
      const editLink = document.createElement('a');
      editLink.className = 'btn btn--sm link-plain';
      editLink.href = `/admin/posts/edit/?path=${encodeURIComponent(entry.path)}`;
      editLink.textContent = '编辑';
      actions.appendChild(editLink);
      row.appendChild(actions);
      list.appendChild(row);
    }
  }

  function rebindList(): void {
    rebuildEntries();
    syncFilterOptions();
    render();
  }

  function onListClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const categoryChip = target.closest<HTMLElement>('[data-filter-category]');
    if (categoryChip && categoryFilter) {
      categoryFilter.value = categoryChip.dataset.filterCategory ?? '';
      render();
      return;
    }

    const tagChip = target.closest<HTMLElement>('[data-filter-tag]');
    if (tagChip && tagFilter) {
      tagFilter.value = tagChip.dataset.filterTag ?? '';
      render();
    }
  }

  function clearFilters(): void {
    if (filter) filter.value = '';
    if (categoryFilter) categoryFilter.value = '';
    if (tagFilter) tagFilter.value = '';
    render();
    filter?.focus();
  }

  filter?.addEventListener('input', render);
  categoryFilter?.addEventListener('change', render);
  tagFilter?.addEventListener('change', render);
  filterClear?.addEventListener('click', clearFilters);
  list?.addEventListener('click', onListClick);
  cleanups.push(() => {
    filter?.removeEventListener('input', render);
    categoryFilter?.removeEventListener('change', render);
    tagFilter?.removeEventListener('change', render);
    filterClear?.removeEventListener('click', clearFilters);
    list?.removeEventListener('click', onListClick);
  });

  cleanups.push(
    adminStore.subscribe(() => {
      if (!hasLoaded) return;
      if (!adminStore.state.connected) {
        baseEntries = new Map();
        metaCategoryPaths = new Set();
        entries = [];
        hasLoaded = false;
        syncFilterOptions();
        render();
        return;
      }
      rebindList();
    }),
  );

  cleanups.push(
    whenConnected(async () => {
      isLoading = true;
      loadFailed = false;
      if (list) renderListSkeleton(list);
      try {
        const branch = adminStore.state.config.branch;
        const [filesResult, metaResult] = await Promise.allSettled([
          listPostFiles(branch),
          listCategoryMeta(branch),
        ]);
        if (filesResult.status === 'rejected') throw filesResult.reason;

        const files = filesResult.value.sort((a, b) => a.path.localeCompare(b.path));
        metaCategoryPaths =
          metaResult.status === 'fulfilled'
            ? new Set(
                [...metaResult.value.keys()].map(categoryMetaPathFromDirectory).filter(Boolean),
              )
            : new Set();

        const loadedEntries = await mapWithConcurrency(
          files,
          CONTENT_READ_CONCURRENCY,
          async (file): Promise<PostListEntry> => {
            const staged = adminStore.changeOf(file.path);
            let remoteText: string | null = null;
            let isLoadFailed = false;
            try {
              remoteText = (await getFileTextOrNull(file.path, branch))?.text ?? null;
            } catch {
              isLoadFailed = !staged;
            }
            return makePostListEntry(
              file.path,
              staged ? staged.content : remoteText,
              Boolean(staged),
              staged?.content === null,
              isLoadFailed,
            );
          },
        );

        baseEntries = new Map(loadedEntries.map((entry) => [entry.path, entry]));
        hasLoaded = true;
        rebindList();
      } catch (err) {
        baseEntries = new Map();
        entries = [];
        metaCategoryPaths = new Set();
        loadFailed = true;
        throw err;
      } finally {
        isLoading = false;
        if (entries.length > 0 || !loadFailed) syncFilterOptions();
        render();
      }
    }),
  );

  return () => cleanups.forEach((fn) => fn());
}
