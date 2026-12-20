// posts-list-page.ts — 文章管理表格的页面生命周期与操作协调
// 用法：由 ./pages.ts 按文章列表页面分发 initPostsList()。

import { contentAdmin } from './content-admin';
import { byId, POSTS_PREFIX, type Cleanup } from './content-pages-utils';
import { clearAdminGitHubSnapshotCache, formatError } from './github';
import { loadPostListData, postCategoryMetaPath, postCategoryName } from './posts-list-data';
import { createPostListFilters } from './posts-list-filters';
import { createPostsListSearchDebounce } from './posts-list-search';
import {
  mergePostListChanges,
  planPostDeletions,
  planPostFlagChanges,
  postFlagActions,
  postSelectionBlockedReason,
  type PostFlagAction,
  type PostListEntry,
} from './posts-list-model';
import { postsListQuery, type PostListQuery } from './posts-list-query';
import { renderPostTable, renderPostTableMessage } from './posts-list-table';
import { renderRateLimit } from './shell';
import { adminStore } from './store';
import { toast } from './toast';

export function initPostsList(): Cleanup {
  const page = document.querySelector<HTMLElement>('[data-admin-page="posts"]');
  const list = byId<HTMLTableSectionElement>('admin-posts-list');
  if (!page || !list) return () => {};
  const tableBody = list;
  const skeletonTemplate = byId<HTMLTemplateElement>('admin-posts-skeleton');
  const controller = new AbortController();
  const scrollContainer =
    document.getElementById('swup') ?? document.querySelector<HTMLElement>('.admin-main');
  const filter = byId<HTMLInputElement>('admin-posts-filter');
  const sort = byId<HTMLSelectElement>('admin-posts-sort');
  const status = byId<HTMLSelectElement>('admin-posts-status');
  const pageSize = byId<HTMLSelectElement>('admin-posts-page-size');
  const range = byId<HTMLElement>('admin-posts-range');
  const selectAll = byId<HTMLInputElement>('admin-posts-select-all');
  const deleteDialog = byId<HTMLDialogElement>('admin-posts-delete-dialog');
  const deleteSummary = byId<HTMLElement>('admin-posts-delete-summary');
  const deleteList = byId<HTMLElement>('admin-posts-delete-list');
  const deleteConfirm = byId<HTMLButtonElement>('admin-posts-delete-confirm');
  let query = postsListQuery.read(window.location.search);
  let baseEntries = new Map<string, PostListEntry>();
  let entries: PostListEntry[] = [];
  let remoteCategories = new Set<string>();
  let remoteNames = new Map<string, string>();
  let categoryNames = new Map<string, string>();
  const selectedPaths = new Set<string>();
  let currentRows: PostListEntry[] = [];
  let pendingDeletePaths = new Set<string>();
  let activeConnection = '';
  let activeHead: string | null = null;
  let loadRevision = 0;
  let isDisposed = false;
  let isLoading = false;
  let hasLoaded = false;
  let hasLoadFailed = false;
  let failedCount = 0;
  let hasCategoryLoadFailed = false;
  let isBatchStaging = false;

  const filters = createPostListFilters((categories, tags) => {
    query = { ...query, categories, tags, page: 1 };
    render();
  });
  const searchDebounce = createPostsListSearchDebounce(render);

  function syncControls(): void {
    if (filter) filter.value = query.query;
    if (sort) sort.value = query.sort;
    if (status) status.value = query.status;
    if (pageSize) pageSize.value = String(query.pageSize);
  }

  function syncSelection(): void {
    const selectable = currentRows.filter((entry) => !postSelectionBlockedReason(entry));
    const selectedOnPage = selectable.filter((entry) => selectedPaths.has(entry.path)).length;
    if (selectAll) {
      selectAll.checked = selectable.length > 0 && selectedOnPage === selectable.length;
      selectAll.indeterminate = selectedOnPage > 0 && selectedOnPage < selectable.length;
      selectAll.disabled = isLoading || adminStore.state.committing || selectable.length === 0;
    }
    const bulk = byId<HTMLElement>('admin-posts-bulk');
    if (bulk) bulk.hidden = selectedPaths.size === 0;
    const selectedCount = byId<HTMLElement>('admin-posts-selected-count');
    if (selectedCount)
      selectedCount.textContent = `已选 ${selectedPaths.size} 篇${selectedPaths.size > selectedOnPage ? `（本页 ${selectedOnPage} 篇）` : ''}`;
    for (const checkbox of tableBody.querySelectorAll<HTMLInputElement>('[data-post-select]')) {
      checkbox.checked = selectedPaths.has(checkbox.dataset.postSelect ?? '');
      checkbox.closest('tr')?.classList.toggle('is-selected', checkbox.checked);
    }
    for (const button of page?.querySelectorAll<HTMLButtonElement>('[data-post-bulk]') ?? [])
      button.disabled = adminStore.state.committing || isLoading;
    if (deleteConfirm) deleteConfirm.disabled = adminStore.state.committing || isLoading;
  }

  function syncUrl(): void {
    const search = postsListQuery.search(query, window.location.search);
    if (search === window.location.search) return;
    const url = `${window.location.pathname}${search}${window.location.hash}`;
    window.history.replaceState(window.history.state, '', url);
  }

  function render(): void {
    if (isDisposed || isLoading) return;
    const result = postsListQuery.select(entries, query);
    query.page = result.page;
    currentRows = result.rows;
    const selectable = new Set(
      result.matched
        .filter((entry) => !postSelectionBlockedReason(entry))
        .map((entry) => entry.path),
    );
    for (const path of selectedPaths) if (!selectable.has(path)) selectedPaths.delete(path);
    if (range) {
      const summary = `${result.start}-${result.end} / ${result.matched.length} 篇`;
      range.textContent = hasLoadFailed
        ? '加载失败'
        : failedCount
          ? `${summary} · ${failedCount} 篇正文读取失败，搜索结果可能不完整`
          : hasCategoryLoadFailed
            ? `${summary} · 分类名称读取失败`
            : summary;
    }
    const pageNumber = byId<HTMLElement>('admin-posts-page-number');
    if (pageNumber) pageNumber.textContent = `${result.page} / ${result.pageCount}`;
    const previous = byId<HTMLButtonElement>('admin-posts-previous');
    const next = byId<HTMLButtonElement>('admin-posts-next');
    if (previous) previous.disabled = result.page <= 1;
    if (next) next.disabled = result.page >= result.pageCount;
    const hasFilters = Boolean(
      query.query.trim() || query.categories.length || query.tags.length || query.status !== 'all',
    );
    const reset = byId<HTMLButtonElement>('admin-posts-reset');
    if (reset) reset.hidden = !hasFilters;
    const filterButton = byId<HTMLButtonElement>('admin-posts-filter-open');
    filterButton?.classList.toggle('is-active', query.categories.length + query.tags.length > 0);
    if (filterButton) filterButton.disabled = false;
    const filterCount = byId<HTMLElement>('admin-posts-filter-count');
    if (filterCount)
      filterCount.textContent =
        query.categories.length + query.tags.length
          ? ` ${query.categories.length + query.tags.length}`
          : '';
    if (result.rows.length)
      renderPostTable(
        tableBody,
        result.rows,
        categoryNames,
        selectedPaths,
        adminStore.state.committing,
      );
    else
      renderPostTableMessage(
        tableBody,
        hasLoadFailed
          ? '文章读取失败，请重试。'
          : entries.length
            ? '没有匹配的文章'
            : '仓库里还没有文章',
      );
    page?.setAttribute('aria-busy', 'false');
    syncSelection();
    if (hasLoaded) syncUrl();
  }

  function rebind(): void {
    entries = mergePostListChanges(baseEntries, adminStore.state.changes);
    categoryNames = new Map(remoteNames);
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('/index.json')) continue;
      const path = postCategoryMetaPath(change.path);
      const name = postCategoryName(change.content);
      if (name) categoryNames.set(path, name);
      else categoryNames.delete(path);
    }
    render();
  }

  function closeMenus(): void {
    for (const menu of tableBody.querySelectorAll<HTMLDetailsElement>('.posts-admin-menu[open]'))
      menu.open = false;
  }

  function clearSelection(): void {
    selectedPaths.clear();
    syncSelection();
  }

  function openFilters(): void {
    if (isLoading) return;
    const paths = new Set(remoteCategories);
    for (const entry of entries)
      for (const path of contentAdmin.categoryPathsOf([entry.category])) paths.add(path);
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('/index.json')) continue;
      const path = postCategoryMetaPath(change.path);
      if (change.content !== null) paths.add(path);
    }
    filters.open(query, paths, categoryNames, new Set(entries.flatMap((entry) => entry.tags)));
  }

  function stageFlags(action: PostFlagAction, paths: ReadonlySet<string>): void {
    if (adminStore.state.committing || isLoading) return;
    const changes = planPostFlagChanges(entries, paths, action);
    if (!changes.length) {
      toast(`所选文章无需${postFlagActions[action].label}`);
      return;
    }
    isBatchStaging = true;
    try {
      for (const change of changes) adminStore.stage(change.path, change.content, change.original);
    } finally {
      isBatchStaging = false;
    }
    rebind();
    toast(`${postFlagActions[action].label}已暂存 ${changes.length} 篇`);
  }

  function openDelete(paths: ReadonlySet<string>): void {
    if (adminStore.state.committing || isLoading) return;
    const targets = entries.filter(
      (entry) => paths.has(entry.path) && !postSelectionBlockedReason(entry),
    );
    if (!targets.length || !deleteDialog) return;
    pendingDeletePaths = new Set(targets.map((entry) => entry.path));
    if (deleteSummary)
      deleteSummary.textContent = `确定删除以下 ${targets.length} 篇文章？删除将进入待提交队列。`;
    deleteList?.replaceChildren(
      ...targets.map((entry) => {
        const item = document.createElement('li');
        const title = document.createElement('strong');
        title.textContent = entry.title;
        const path = document.createElement('span');
        path.textContent = entry.path.slice(POSTS_PREFIX.length);
        item.append(title, path);
        return item;
      }),
    );
    if (!deleteDialog.open) deleteDialog.showModal();
  }

  function confirmDelete(): void {
    if (adminStore.state.committing || isLoading) return;
    const plan = planPostDeletions(entries, pendingDeletePaths);
    isBatchStaging = true;
    try {
      for (const path of plan.discardPaths) adminStore.unstage(path);
      for (const change of plan.changes) adminStore.stage(change.path, null, change.original);
    } finally {
      isBatchStaging = false;
    }
    deleteDialog?.close();
    selectedPaths.clear();
    rebind();
    toast(`已处理 ${plan.discardPaths.length + plan.changes.length} 篇文章`);
  }

  function renderLoadingSkeleton(): void {
    function appendLine(parent: Element, className: string): void {
      const line = document.createElement('span');
      line.className = `admin-skeleton-line ${className}`;
      parent.append(line);
    }

    function createSkeletonRow(): HTMLTableRowElement {
      const row = document.createElement('tr');
      row.className = 'posts-admin-skeleton-row';
      row.setAttribute('aria-hidden', 'true');
      const selectCell = document.createElement('td');
      selectCell.className = 'posts-admin-select-cell';
      const check = document.createElement('span');
      check.className = 'posts-admin-skeleton-check';
      selectCell.append(check);
      const titleCell = document.createElement('th');
      titleCell.scope = 'row';
      titleCell.className = 'posts-admin-title-cell';
      appendLine(titleCell, 'posts-admin-skeleton-title');
      appendLine(titleCell, 'posts-admin-skeleton-path');
      const categoryCell = document.createElement('td');
      appendLine(categoryCell, 'posts-admin-skeleton-category');
      const statusCell = document.createElement('td');
      appendLine(statusCell, 'posts-admin-skeleton-status');
      const dateCell = document.createElement('td');
      dateCell.className = 'posts-admin-date-cell';
      appendLine(dateCell, 'posts-admin-skeleton-date');
      const actionCell = document.createElement('td');
      const action = document.createElement('span');
      action.className = 'posts-admin-skeleton-action';
      actionCell.append(action);
      row.append(selectCell, titleCell, categoryCell, statusCell, dateCell, actionCell);
      return row;
    }

    if (!skeletonTemplate) {
      tableBody.replaceChildren(...Array.from({ length: 5 }, createSkeletonRow));
      return;
    }
    tableBody.replaceChildren(
      ...Array.from({ length: 5 }, () => skeletonTemplate.content.cloneNode(true)),
    );
  }

  async function load(): Promise<void> {
    const revision = ++loadRevision;
    const connection = activeConnection;
    const branch = adminStore.state.config.branch;
    const isCurrent = () =>
      !isDisposed &&
      revision === loadRevision &&
      connection === activeConnection &&
      adminStore.state.connected;
    searchDebounce.cancel();
    isLoading = true;
    hasLoadFailed = false;
    failedCount = 0;
    hasCategoryLoadFailed = false;
    hasLoaded = false;
    baseEntries.clear();
    entries = [];
    remoteCategories.clear();
    remoteNames.clear();
    currentRows = [];
    selectedPaths.clear();
    deleteDialog?.close();
    closeMenus();
    if (range) range.textContent = '';
    const filterButton = byId<HTMLButtonElement>('admin-posts-filter-open');
    if (filterButton) filterButton.disabled = true;
    page?.setAttribute('aria-busy', 'true');
    renderLoadingSkeleton();
    syncSelection();
    try {
      const snapshot = await loadPostListData(branch, isCurrent);
      if (!isCurrent() || !snapshot) return;
      baseEntries = snapshot.entries;
      remoteCategories = snapshot.categories;
      remoteNames = snapshot.names;
      failedCount = snapshot.failedCount;
      hasCategoryLoadFailed = snapshot.categoryLoadFailed;
      hasLoaded = true;
    } catch (error) {
      if (!isCurrent()) return;
      baseEntries.clear();
      entries = [];
      hasLoadFailed = true;
      console.error('[admin-posts] 文章列表读取失败', error);
      toast(formatError(error), 'error');
    } finally {
      if (isCurrent()) {
        isLoading = false;
        rebind();
        renderRateLimit();
      }
    }
  }

  function onClick(event: MouseEvent): void {
    searchDebounce.flush();
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const actionButton = target.closest<HTMLButtonElement>('[data-post-action], [data-post-bulk]');
    if (actionButton) {
      const action = actionButton.dataset.postAction ?? actionButton.dataset.postBulk;
      const paths = actionButton.dataset.postPath
        ? new Set([actionButton.dataset.postPath])
        : selectedPaths;
      closeMenus();
      if (action === 'delete') openDelete(paths);
      else if (action === 'pin' || action === 'unpin' || action === 'hide' || action === 'show')
        stageFlags(action, paths);
      return;
    }
    const category = target.closest<HTMLElement>('[data-filter-category]')?.dataset.filterCategory;
    const tag = target.closest<HTMLElement>('[data-filter-tag]')?.dataset.filterTag;
    if (category || tag) {
      const key = category ? 'categories' : 'tags';
      const value = category || tag || '';
      query = {
        ...query,
        [key]: query[key].includes(value)
          ? query[key].filter((item) => item !== value)
          : [...query[key], value],
        page: 1,
      };
      render();
      return;
    }
    const id = target.closest('button')?.id;
    if (id === 'admin-posts-filter-open') openFilters();
    if (id === 'admin-posts-reload') {
      clearAdminGitHubSnapshotCache();
      void load();
    }
    if (id === 'admin-posts-clear-selection') clearSelection();
    if (id === 'admin-posts-delete-confirm') confirmDelete();
    if (id === 'admin-posts-delete-cancel' || event.target === deleteDialog) deleteDialog?.close();
    if (id === 'admin-posts-reset') {
      query = { ...query, query: '', categories: [], tags: [], status: 'all', page: 1 };
      syncControls();
      render();
    }
    if (id === 'admin-posts-previous' || id === 'admin-posts-next') {
      query.page += id === 'admin-posts-next' ? 1 : -1;
      render();
    }
  }

  function onInput(event: Event): void {
    if (event.target !== filter) return;
    query = { ...query, query: filter?.value ?? '', page: 1 };
    searchDebounce.schedule();
  }

  function onChange(event: Event): void {
    searchDebounce.flush();
    const target = event.target;
    if (target instanceof HTMLInputElement && target.dataset.postSelect) {
      if (adminStore.state.committing || isLoading) return;
      if (target.checked) selectedPaths.add(target.dataset.postSelect);
      else selectedPaths.delete(target.dataset.postSelect);
      syncSelection();
    }
    if (target === selectAll && selectAll) {
      for (const entry of currentRows) {
        if (postSelectionBlockedReason(entry)) continue;
        if (selectAll.checked) selectedPaths.add(entry.path);
        else selectedPaths.delete(entry.path);
      }
      syncSelection();
    }
    if (target === sort || target === status || target === pageSize) {
      query = {
        ...query,
        sort: sort?.value as PostListQuery['sort'],
        status: status?.value as PostListQuery['status'],
        pageSize: Number(pageSize?.value ?? 20),
        page: 1,
      };
      render();
    }
  }

  function onDocumentClick(event: MouseEvent): void {
    if (!(event.target instanceof Element)) return;
    for (const menu of tableBody.querySelectorAll<HTMLDetailsElement>('.posts-admin-menu[open]'))
      if (!menu.contains(event.target)) menu.open = false;
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    const menu =
      event.target instanceof Element
        ? event.target.closest<HTMLDetailsElement>('.posts-admin-menu[open]')
        : null;
    if (!menu) return;
    event.preventDefault();
    menu.open = false;
    menu.querySelector('summary')?.focus();
  }

  function onMenuToggle(event: Event): void {
    const menu = event.target;
    if (
      !(menu instanceof HTMLDetailsElement) ||
      !menu.open ||
      !menu.classList.contains('posts-admin-menu')
    )
      return;
    const trigger = menu.querySelector('summary');
    const panel = menu.querySelector<HTMLElement>('.posts-admin-menu-panel');
    if (!trigger || !panel) return;
    const rect = trigger.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    panel.style.left = `${Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))}px`;
    panel.style.top = `${rect.bottom + height + 8 > window.innerHeight ? Math.max(8, rect.top - height - 4) : rect.bottom + 4}px`;
  }

  function onPopstate(): void {
    if (!page?.isConnected) return;
    searchDebounce.cancel();
    query = postsListQuery.read(window.location.search);
    syncControls();
    render();
  }

  syncControls();
  page.addEventListener('click', onClick, { signal: controller.signal });
  page.addEventListener('input', onInput, { signal: controller.signal });
  page.addEventListener('change', onChange, { signal: controller.signal });
  page.addEventListener('keydown', onKeydown, { signal: controller.signal });
  tableBody.addEventListener('toggle', onMenuToggle, { signal: controller.signal, capture: true });
  document.addEventListener('click', onDocumentClick, { signal: controller.signal });
  window.addEventListener('resize', closeMenus, { signal: controller.signal });
  scrollContainer?.addEventListener('scroll', closeMenus, {
    signal: controller.signal,
    passive: true,
  });
  window.addEventListener('popstate', onPopstate, { signal: controller.signal });
  deleteDialog?.addEventListener(
    'close',
    () => {
      pendingDeletePaths.clear();
    },
    { signal: controller.signal },
  );
  const unsubscribe = adminStore.subscribe((state) => {
    if (isDisposed || isBatchStaging) return;
    const connection = state.connected
      ? JSON.stringify([
          state.config.owner,
          state.config.repo,
          state.config.branch,
          state.config.token,
        ])
      : '';
    if (connection !== activeConnection) {
      activeConnection = connection;
      activeHead = state.head;
      loadRevision++;
      hasLoaded = false;
      isLoading = false;
      baseEntries.clear();
      entries = [];
      remoteCategories.clear();
      remoteNames.clear();
      selectedPaths.clear();
      deleteDialog?.close();
      if (connection) void load();
      else render();
      return;
    }
    if (connection && activeHead !== state.head) {
      activeHead = state.head;
      void load();
      return;
    }
    if (hasLoaded && !isLoading) rebind();
  });

  return () => {
    isDisposed = true;
    loadRevision++;
    searchDebounce.cancel();
    unsubscribe();
    controller.abort();
    filters.dispose();
    if (deleteDialog?.open) deleteDialog.close();
  };
}
