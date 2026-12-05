// posts-list-page.ts — 后台文章列表的筛选、分类树、多选与批量暂存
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
import { toast } from './toast';

interface PostListEntry extends FilterablePost {
  date: string;
  source: string | null;
  original: string | null;
  isStaged: boolean;
  isDeleting: boolean;
  isLoadFailed: boolean;
  hidden: boolean;
  pinned: boolean;
}

type PostBulkAction = 'pin' | 'unpin' | 'hide' | 'show' | 'delete';

interface FlagAction {
  field: 'pinned' | 'hidden';
  value: boolean;
  label: string;
  unchanged: string;
}

const flagActions: Record<Exclude<PostBulkAction, 'delete'>, FlagAction> = {
  pin: { field: 'pinned', value: true, label: '置顶', unchanged: '所选文章都已置顶' },
  unpin: { field: 'pinned', value: false, label: '取消置顶', unchanged: '所选文章都没有置顶' },
  hide: { field: 'hidden', value: true, label: '隐藏', unchanged: '所选文章都已隐藏' },
  show: { field: 'hidden', value: false, label: '取消隐藏', unchanged: '所选文章都没有隐藏' },
};

function addBadge(parent: HTMLElement, text: string, className = 'badge'): HTMLSpanElement {
  const badge = document.createElement('span');
  badge.className = className;
  badge.textContent = text;
  parent.appendChild(badge);
  return badge;
}

function openDialog(dialog: HTMLDialogElement | null): void {
  if (dialog && !dialog.open) dialog.showModal();
}

function closeDialog(dialog: HTMLDialogElement | null): void {
  if (dialog?.open) dialog.close();
}

function makePostListEntry(
  path: string,
  source: string | null,
  original: string | null,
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
    source,
    original,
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

function categoryNameOf(source: string | null): string {
  const parsed = contentAdmin.parseCategoryMeta(source);
  return typeof parsed.data.name === 'string' ? parsed.data.name.trim() : '';
}

function categoryLabel(path: string): string {
  return path.split('/').pop() ?? path;
}

export function initPostsList(): Cleanup {
  const cleanups: Cleanup[] = [];
  const list = byId<HTMLUListElement>('admin-posts-list');
  const filter = byId<HTMLInputElement>('admin-posts-filter');
  const dialogSearch = byId<HTMLInputElement>('admin-posts-dialog-search');
  const count = byId<HTMLElement>('admin-posts-count');
  const filterButton = byId<HTMLButtonElement>('admin-posts-filter-open');
  const filterDialog = byId<HTMLDialogElement>('admin-posts-filter-dialog');
  const filterClose = byId<HTMLButtonElement>('admin-posts-filter-close');
  const filterCancel = byId<HTMLButtonElement>('admin-posts-filter-cancel');
  const filterApply = byId<HTMLButtonElement>('admin-posts-filter-apply');
  const filterClear = byId<HTMLButtonElement>('admin-posts-filter-clear');
  const categoryTree = byId<HTMLElement>('admin-posts-category-tree');
  const tagFilter = byId<HTMLElement>('admin-posts-tag-filter');
  const multiselect = byId<HTMLButtonElement>('admin-posts-multiselect');
  const multiselectLabel = byId<HTMLElement>('admin-posts-multiselect-label');
  const bulk = byId<HTMLElement>('admin-posts-bulk');
  const selectAll = byId<HTMLInputElement>('admin-posts-select-all');
  const selectedCount = byId<HTMLElement>('admin-posts-selected-count');
  const bulkActions = document.querySelectorAll<HTMLButtonElement>('[data-post-bulk]');
  const deleteDialog = byId<HTMLDialogElement>('admin-posts-delete-dialog');
  const deleteSummary = byId<HTMLElement>('admin-posts-delete-summary');
  const deleteList = byId<HTMLUListElement>('admin-posts-delete-list');
  const deleteCancel = byId<HTMLButtonElement>('admin-posts-delete-cancel');
  const deleteConfirm = byId<HTMLButtonElement>('admin-posts-delete-confirm');

  let baseEntries = new Map<string, PostListEntry>();
  let entries: PostListEntry[] = [];
  let metaCategoryPaths = new Set<string>();
  let remoteCategoryNames = new Map<string, string>();
  let selectedPaths = new Set<string>();
  let visibleSelectablePaths: string[] = [];
  let pendingDeletePaths: string[] = [];
  let isSelectionMode = false;
  let isBatchStaging = false;
  let isLoading = false;
  let loadFailed = false;
  let hasLoaded = false;
  let selectedCategories = new Set<string>();
  let selectedTags = new Set<string>();
  let draftCategories = new Set<string>();
  let draftTags = new Set<string>();
  const expandedCategoryPaths = new Set<string>();
  const initialCategoryPath = contentAdmin.categoryFilterFromSearch(window.location.search);
  let isInitialCategoryPending = Boolean(initialCategoryPath);

  function effectiveMetaCategoryPaths(): Set<string> {
    const paths = new Set(metaCategoryPaths);
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('/index.json')) {
        continue;
      }
      const path = categoryMetaPathFromDirectory(change.path);
      if (!path) continue;
      if (change.content === null) paths.delete(path);
      else paths.add(path);
    }
    return paths;
  }

  function effectiveCategoryNames(): Map<string, string> {
    const names = new Map(remoteCategoryNames);
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('/index.json')) {
        continue;
      }
      const path = categoryMetaPathFromDirectory(change.path);
      if (!path) continue;
      const name = categoryNameOf(change.content);
      if (name) names.set(path, name);
      else names.delete(path);
    }
    return names;
  }

  function availableCategoryPaths(): Set<string> {
    const paths = new Set<string>();
    for (const entry of entries) {
      for (const path of contentAdmin.categoryPathsOf([entry.category])) paths.add(path);
    }
    for (const path of effectiveMetaCategoryPaths()) paths.add(path);
    return paths;
  }

  function syncFilterClearState(): void {
    if (!filterClear) return;
    filterClear.disabled = !(
      filter?.value.trim() ||
      selectedCategories.size > 0 ||
      selectedTags.size > 0 ||
      draftCategories.size > 0 ||
      draftTags.size > 0
    );
    filterButton?.classList.toggle(
      'is-active',
      selectedCategories.size > 0 || selectedTags.size > 0,
    );
  }

  function renderCategoryTree(): void {
    if (!categoryTree) return;
    const paths = availableCategoryPaths();
    const names = effectiveCategoryNames();
    const activePaths = filterDialog?.open ? draftCategories : selectedCategories;
    categoryTree.textContent = '';

    const tree = contentAdmin.buildCategoryTree(paths, names);
    if (tree.length === 0) {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = '还没有可用分类。';
      categoryTree.appendChild(hint);
      return;
    }

    const checkboxByPath = new Map<string, HTMLInputElement>();
    const optionByPath = new Map<string, HTMLLabelElement>();

    const createOption = (node: (typeof tree)[number]): HTMLLabelElement => {
      const option = document.createElement('label');
      option.className = 'content-filter-tree-option';
      option.classList.toggle('is-parent', node.children.length > 0);
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'admin-posts-filter-category';
      checkbox.value = node.path;
      checkbox.checked = activePaths.has(node.path);
      checkbox.setAttribute('data-no-dirty', '');
      option.classList.toggle('is-selected', checkbox.checked);
      checkboxByPath.set(node.path, checkbox);
      optionByPath.set(node.path, option);
      checkbox.addEventListener('change', () => {
        const isSelecting = checkbox.checked;
        const applySubtreeSelection = (current: (typeof tree)[number]): void => {
          if (isSelecting) activePaths.add(current.path);
          else activePaths.delete(current.path);
          for (const child of current.children) applySubtreeSelection(child);
        };
        applySubtreeSelection(node);
        syncTreeSelection(tree);
        syncFilterClearState();
      });
      const label = document.createElement('span');
      label.textContent = node.name;
      option.append(checkbox, label);
      return option;
    };

    const syncTreeSelection = (
      nodes: typeof tree,
    ): Array<{ isChecked: boolean; hasSelection: boolean }> => {
      const states: Array<{ isChecked: boolean; hasSelection: boolean }> = [];
      for (const node of nodes) {
        const childStates = syncTreeSelection(node.children);
        const areAllChildrenChecked = childStates.every((state) => state.isChecked);
        if (node.children.length > 0) {
          if (areAllChildrenChecked) activePaths.add(node.path);
          else activePaths.delete(node.path);
        }

        const checkbox = checkboxByPath.get(node.path);
        const option = optionByPath.get(node.path);
        const hasSelectedChild = childStates.some((state) => state.hasSelection);
        const isChecked =
          activePaths.has(node.path) && (node.children.length === 0 || areAllChildrenChecked);
        const isIndeterminate = !isChecked && (activePaths.has(node.path) || hasSelectedChild);
        if (checkbox) {
          checkbox.checked = isChecked;
          checkbox.indeterminate = isIndeterminate;
        }
        option?.classList.toggle('is-selected', isChecked || isIndeterminate);
        states.push({ isChecked, hasSelection: isChecked || isIndeterminate });
      }
      return states;
    };

    const appendNodes = (
      nodes: typeof tree,
      parent: HTMLElement,
      isRoot = false,
    ): HTMLUListElement => {
      const branch = document.createElement('ul');
      branch.className = 'content-filter-tree-list';
      branch.classList.toggle('content-filter-tree-list--root', isRoot);
      for (const node of nodes) {
        const item = document.createElement('li');
        item.className = 'content-filter-tree-item';
        const row = document.createElement('div');
        row.className = 'content-filter-tree-row';

        if (node.children.length > 0) {
          const toggle = document.createElement('button');
          toggle.type = 'button';
          toggle.className = 'content-filter-tree-toggle';
          toggle.setAttribute('aria-label', `展开 ${node.name} 的子分类`);
          toggle.setAttribute('aria-expanded', 'false');
          row.appendChild(toggle);
          const children = appendNodes(node.children, item);
          children.hidden = true;
          toggle.addEventListener('click', () => {
            const isExpanding = children.hidden;
            children.hidden = !isExpanding;
            toggle.setAttribute('aria-expanded', String(isExpanding));
            toggle.setAttribute(
              'aria-label',
              `${isExpanding ? '收起' : '展开'} ${node.name} 的子分类`,
            );
            if (isExpanding) expandedCategoryPaths.add(node.path);
            else expandedCategoryPaths.delete(node.path);
          });
          if (expandedCategoryPaths.has(node.path)) {
            children.hidden = false;
            toggle.setAttribute('aria-expanded', 'true');
            toggle.setAttribute('aria-label', `收起 ${node.name} 的子分类`);
          }
        } else {
          const spacer = document.createElement('span');
          spacer.className = 'content-filter-tree-spacer';
          spacer.setAttribute('aria-hidden', 'true');
          row.appendChild(spacer);
        }

        row.appendChild(createOption(node));
        item.prepend(row);
        branch.appendChild(item);
      }
      parent.appendChild(branch);
      return branch;
    };
    appendNodes(tree, categoryTree, true);
    syncTreeSelection(tree);
  }

  function renderTagFilter(): void {
    if (!tagFilter) return;
    const availableTags = new Set<string>();
    for (const entry of entries) {
      for (const tag of entry.tags) availableTags.add(tag);
    }
    const activeTags = filterDialog?.open ? draftTags : selectedTags;
    tagFilter.textContent = '';

    const createTag = (tag: string, label: string): HTMLButtonElement => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'content-filter-tag';
      button.textContent = label;
      button.dataset.filterTagValue = tag;
      button.type = 'button';
      button.setAttribute('aria-pressed', String(activeTags.has(tag)));
      button.classList.toggle('is-active', activeTags.has(tag));
      button.addEventListener('click', () => {
        const isActive = !draftTags.has(tag);
        if (isActive) draftTags.add(tag);
        else draftTags.delete(tag);
        button.classList.toggle('is-active', isActive);
        button.setAttribute('aria-pressed', String(isActive));
        syncFilterClearState();
      });
      return button;
    };

    for (const tag of [...availableTags].sort((a, b) => a.localeCompare(b))) {
      tagFilter.appendChild(createTag(tag, tag));
    }
    if (availableTags.size === 0) {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = '还没有可用标签。';
      tagFilter.appendChild(hint);
    }
  }

  function syncFilterOptions(): void {
    if (isInitialCategoryPending && initialCategoryPath) {
      const initialPaths = availableCategoryPaths();
      if (initialPaths.has(initialCategoryPath)) {
        selectedCategories.add(initialCategoryPath);
        isInitialCategoryPending = false;
      }
    }

    const categoryPaths = availableCategoryPaths();
    for (const path of selectedCategories) {
      if (!categoryPaths.has(path)) selectedCategories.delete(path);
    }
    for (const path of draftCategories) {
      if (!categoryPaths.has(path)) draftCategories.delete(path);
    }

    const tags = new Set<string>();
    for (const entry of entries) {
      for (const tag of entry.tags) tags.add(tag);
    }
    for (const tag of selectedTags) {
      if (!tags.has(tag)) selectedTags.delete(tag);
    }
    for (const tag of draftTags) {
      if (!tags.has(tag)) draftTags.delete(tag);
    }

    renderCategoryTree();
    renderTagFilter();
    syncFilterClearState();
  }

  function rebuildEntries(): void {
    const effective = new Map(baseEntries);
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('.md')) continue;
      const base = baseEntries.get(change.path);
      if (change.content === null) {
        if (base) {
          effective.set(change.path, {
            ...base,
            source: base.source,
            original: base.original,
            isStaged: true,
            isDeleting: true,
          });
        }
        continue;
      }
      effective.set(
        change.path,
        makePostListEntry(change.path, change.content, change.original, true, false, false),
      );
    }

    entries = [...effective.values()].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.date || '').localeCompare(a.date || '') || a.path.localeCompare(b.path);
    });
  }

  function isSelectable(entry: PostListEntry): boolean {
    return (
      !entry.isLoadFailed &&
      !entry.isDeleting &&
      entry.source !== null &&
      !adminStore.state.committing
    );
  }

  function selectionBlockedReason(entry: PostListEntry): string {
    if (entry.isLoadFailed) return '文章内容读取失败';
    if (entry.isDeleting) return '文章已暂存删除';
    if (entry.source === null) return '文章内容不可用';
    if (adminStore.state.committing) return '正在提交';
    return '';
  }

  function syncSelectionUi(): void {
    const checkboxes = list?.querySelectorAll<HTMLInputElement>('[data-post-select]') ?? [];
    for (const checkbox of checkboxes) {
      const path = checkbox.dataset.postSelect;
      const entry = path ? entries.find((item) => item.path === path) : null;
      const blockedReason = entry ? selectionBlockedReason(entry) : '文章不存在';
      const canSelect = Boolean(path && entry && !blockedReason);
      checkbox.checked = path !== undefined && canSelect && selectedPaths.has(path);
      checkbox.disabled = !canSelect;
      checkbox.title = blockedReason || `选择文章 ${entry?.title ?? ''} 以便批量操作`;
      checkbox.setAttribute(
        'aria-label',
        `选择文章 ${entry?.title ?? '此文章'}${blockedReason ? `，${blockedReason}` : ''}`,
      );
      checkbox
        .closest<HTMLElement>('.content-post-row')
        ?.classList.toggle('is-selected', checkbox.checked);
    }

    if (selectAll) {
      selectAll.checked =
        visibleSelectablePaths.length > 0 && selectedPaths.size === visibleSelectablePaths.length;
      selectAll.indeterminate =
        selectedPaths.size > 0 && selectedPaths.size < visibleSelectablePaths.length;
      selectAll.disabled = visibleSelectablePaths.length === 0 || adminStore.state.committing;
    }
    if (selectedCount) selectedCount.textContent = `已选 ${selectedPaths.size} 篇`;
    for (const button of bulkActions) {
      button.disabled = selectedPaths.size === 0 || adminStore.state.committing;
    }
  }

  function syncSelectionModeUi(): void {
    if (bulk) bulk.hidden = !isSelectionMode;
    multiselect?.setAttribute('aria-pressed', String(isSelectionMode));
    multiselect?.classList.toggle('is-active', isSelectionMode);
    if (multiselectLabel) multiselectLabel.textContent = isSelectionMode ? '退出多选' : '多选';
  }

  function render(): void {
    if (!list || isLoading) return;
    syncSelectionModeUi();
    syncFilterClearState();
    const shown = contentAdmin.filterPosts(entries, {
      query: filter?.value ?? '',
      categories: [...selectedCategories],
      tags: [...selectedTags],
    });
    visibleSelectablePaths = isSelectionMode
      ? shown.filter((entry) => isSelectable(entry)).map((entry) => entry.path)
      : [];
    if (isSelectionMode) {
      for (const path of selectedPaths) {
        if (!visibleSelectablePaths.includes(path)) selectedPaths.delete(path);
      }
    }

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
      syncSelectionUi();
      return;
    }

    const categoryNames = effectiveCategoryNames();
    for (const entry of shown) {
      const row = document.createElement('li');
      row.className = 'content-post-row';
      row.classList.toggle('is-selection-mode', isSelectionMode);
      row.classList.toggle('is-selected', isSelectionMode && selectedPaths.has(entry.path));

      if (isSelectionMode) {
        const selection = document.createElement('label');
        selection.className = 'content-post-select';
        selection.title = selectionBlockedReason(entry) || `选择 ${entry.title} 以便批量操作`;
        const checkbox = document.createElement('input');
        checkbox.className = 'content-post-checkbox';
        checkbox.type = 'checkbox';
        checkbox.dataset.postSelect = entry.path;
        checkbox.checked = selectedPaths.has(entry.path) && isSelectable(entry);
        checkbox.disabled = !isSelectable(entry);
        checkbox.setAttribute('data-no-dirty', '');
        checkbox.setAttribute('aria-label', `选择文章 ${entry.title}`);
        selection.appendChild(checkbox);
        row.appendChild(selection);
      }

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

      if (entry.category) {
        const category = document.createElement('button');
        category.type = 'button';
        category.className = 'content-chip content-chip--category content-chip--action';
        category.textContent = categoryNames.get(entry.category) || categoryLabel(entry.category);
        category.dataset.filterCategory = entry.category;
        meta.appendChild(category);
      } else {
        const rootCategory = document.createElement('span');
        rootCategory.className = 'content-chip content-chip--category';
        rootCategory.textContent = '根目录';
        meta.appendChild(rootCategory);
      }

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

      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'btn btn--sm';
      pinBtn.dataset.postAction = entry.pinned ? 'unpin' : 'pin';
      pinBtn.dataset.postPath = entry.path;
      pinBtn.title = entry.pinned ? '取消置顶' : '置顶';
      pinBtn.textContent = entry.pinned ? '取消置顶' : '置顶';
      actions.appendChild(pinBtn);

      const hideBtn = document.createElement('button');
      hideBtn.type = 'button';
      hideBtn.className = 'btn btn--sm';
      hideBtn.dataset.postAction = entry.hidden ? 'show' : 'hide';
      hideBtn.dataset.postPath = entry.path;
      hideBtn.title = entry.hidden ? '取消隐藏' : '隐藏';
      hideBtn.textContent = entry.hidden ? '取消隐藏' : '隐藏';
      actions.appendChild(hideBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn--sm content-danger-button';
      delBtn.dataset.postAction = 'delete';
      delBtn.dataset.postPath = entry.path;
      delBtn.title = '删除';
      delBtn.textContent = '删除';
      actions.appendChild(delBtn);
      row.appendChild(actions);
      list.appendChild(row);
    }
    syncSelectionUi();
  }

  function rebindList(): void {
    rebuildEntries();
    syncFilterOptions();
    render();
  }

  function clearFilters(): void {
    if (filter) filter.value = '';
    if (dialogSearch) dialogSearch.value = '';
    selectedCategories.clear();
    selectedTags.clear();
    draftCategories.clear();
    draftTags.clear();
    syncFilterOptions();
    render();
    filter?.focus();
  }

  function openFilterDialog(): void {
    if (!filterDialog) return;
    draftCategories = new Set(selectedCategories);
    draftTags = new Set(selectedTags);
    if (dialogSearch) dialogSearch.value = filter?.value ?? '';
    openDialog(filterDialog);
    syncFilterOptions();
    dialogSearch?.focus();
  }

  function applyFilters(): void {
    selectedCategories = new Set(draftCategories);
    selectedTags = new Set(draftTags);
    closeDialog(filterDialog);
    syncFilterOptions();
    render();
    filter?.focus();
  }

  function resetFilterDialog(): void {
    draftCategories = new Set(selectedCategories);
    draftTags = new Set(selectedTags);
    syncFilterOptions();
  }

  function onFilterInput(): void {
    if (dialogSearch && filter && dialogSearch.value !== filter.value) {
      dialogSearch.value = filter.value;
    }
    render();
  }

  function onDialogSearchInput(): void {
    if (filter && dialogSearch) filter.value = dialogSearch.value;
    render();
  }

  function onFilterDialogClose(): void {
    if (filterDialog?.open) filterDialog.close();
  }

  function stageSingleFlagChange(action: Exclude<PostBulkAction, 'delete'>, path: string): void {
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存修改', 'error');
      return;
    }
    const entry = entries.find((item) => item.path === path);
    if (!entry || !isSelectable(entry)) return;
    const config = flagActions[action];
    const parsed = contentAdmin.parseFrontmatter(entry.source ?? '');
    const currentValue = config.field === 'pinned' ? parsed.pinned : parsed.hidden;
    if (currentValue === config.value) return;
    const draft =
      config.field === 'pinned'
        ? { ...parsed, pinned: config.value }
        : { ...parsed, hidden: config.value };
    adminStore.stage(path, contentAdmin.serializePostMarkdown(draft), entry.original);
    rebindList();
    toast(`${config.label}已暂存，记得提交`);
  }

  function onListClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const actionBtn = target.closest<HTMLElement>('[data-post-action]');
    if (actionBtn) {
      const action = actionBtn.dataset.postAction;
      const path = actionBtn.dataset.postPath ?? '';
      if (action === 'delete') {
        openDeleteDialog([path]);
        return;
      }
      stageSingleFlagChange(action as Exclude<PostBulkAction, 'delete'>, path);
      return;
    }

    const categoryChip = target.closest<HTMLElement>('[data-filter-category]');
    if (categoryChip) {
      const category = categoryChip.dataset.filterCategory ?? '';
      if (selectedCategories.has(category)) selectedCategories.delete(category);
      else selectedCategories.add(category);
      syncFilterOptions();
      render();
      return;
    }

    const tagChip = target.closest<HTMLElement>('[data-filter-tag]');
    if (tagChip) {
      const tag = tagChip.dataset.filterTag ?? '';
      if (selectedTags.has(tag)) selectedTags.delete(tag);
      else selectedTags.add(tag);
      syncFilterOptions();
      render();
    }
  }

  function onListChange(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.matches('[data-post-select]')) return;
    const path = target.dataset.postSelect;
    if (!path) return;
    if (target.checked) selectedPaths.add(path);
    else selectedPaths.delete(path);
    syncSelectionUi();
  }

  function onSelectAllChange(): void {
    if (!selectAll) return;
    for (const path of visibleSelectablePaths) {
      if (selectAll.checked) selectedPaths.add(path);
      else selectedPaths.delete(path);
    }
    syncSelectionUi();
  }

  function toggleSelectionMode(): void {
    isSelectionMode = !isSelectionMode;
    selectedPaths.clear();
    pendingDeletePaths = [];
    closeDialog(deleteDialog);
    render();
  }

  function resetSelectionMode(): void {
    isSelectionMode = false;
    selectedPaths.clear();
    visibleSelectablePaths = [];
    pendingDeletePaths = [];
    closeDialog(deleteDialog);
  }

  function openDeleteDialog(paths: string[]): void {
    const uniquePaths = [...new Set(paths)];
    const targets = entries.filter((entry) => uniquePaths.includes(entry.path));
    if (targets.length === 0 || !deleteDialog) {
      toast('没有可删除的文章', 'error');
      return;
    }

    pendingDeletePaths = targets.map((entry) => entry.path);
    if (deleteSummary) deleteSummary.textContent = `将暂存删除以下 ${targets.length} 篇文章：`;
    if (deleteList) {
      deleteList.textContent = '';
      for (const entry of targets) {
        const item = document.createElement('li');
        const title = document.createElement('strong');
        title.textContent = entry.title;
        const path = document.createElement('span');
        path.textContent = entry.path.slice(POSTS_PREFIX.length);
        item.append(title, path);
        deleteList.appendChild(item);
      }
    }
    openDialog(deleteDialog);
  }

  function confirmDelete(): void {
    if (pendingDeletePaths.length === 0) {
      toast('没有可删除的文章', 'error');
      return;
    }
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存删除', 'error');
      return;
    }

    let stagedDeleteCount = 0;
    let unstagedAddCount = 0;
    isBatchStaging = true;
    try {
      for (const path of pendingDeletePaths) {
        const entry = entries.find((item) => item.path === path);
        if (!entry) continue;
        const staged = adminStore.changeOf(path);
        if (entry.original === null) {
          if (staged) {
            adminStore.unstage(path);
            unstagedAddCount++;
          }
        } else {
          adminStore.stage(path, null, entry.original);
          stagedDeleteCount++;
        }
      }
    } finally {
      isBatchStaging = false;
    }

    selectedPaths.clear();
    pendingDeletePaths = [];
    closeDialog(deleteDialog);
    rebindList();

    const messages: string[] = [];
    if (stagedDeleteCount > 0) messages.push(`已暂存删除 ${stagedDeleteCount} 篇文章`);
    if (unstagedAddCount > 0) messages.push(`已取消 ${unstagedAddCount} 篇新增文章`);
    toast(
      messages.length > 0 ? messages.join('；') : '没有可删除的文章',
      messages.length > 0 ? 'ok' : 'error',
    );
  }

  function stageFlagChanges(action: Exclude<PostBulkAction, 'delete'>): void {
    if (selectedPaths.size === 0) return;
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存修改', 'error');
      return;
    }

    const config = flagActions[action];
    const pendingChanges: Array<{ path: string; content: string; original: string | null }> = [];
    for (const entry of entries) {
      if (!selectedPaths.has(entry.path) || !isSelectable(entry)) continue;
      const parsed = contentAdmin.parseFrontmatter(entry.source ?? '');
      const currentValue = config.field === 'pinned' ? parsed.pinned : parsed.hidden;
      if (currentValue === config.value) continue;
      const draft =
        config.field === 'pinned'
          ? { ...parsed, pinned: config.value }
          : { ...parsed, hidden: config.value };
      pendingChanges.push({
        path: entry.path,
        content: contentAdmin.serializePostMarkdown(draft),
        original: entry.original,
      });
    }

    if (pendingChanges.length === 0) {
      toast(config.unchanged);
      return;
    }

    isBatchStaging = true;
    try {
      for (const change of pendingChanges) {
        adminStore.stage(change.path, change.content, change.original);
      }
    } finally {
      isBatchStaging = false;
    }
    rebindList();
    toast(`${config.label}已暂存 ${pendingChanges.length} 篇，记得一次性提交`);
  }

  function onBulkClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const button = target.closest<HTMLButtonElement>('[data-post-bulk]');
    const action = button?.dataset.postBulk as PostBulkAction | undefined;
    if (!action) return;
    if (action === 'delete') {
      openDeleteDialog([...selectedPaths]);
      return;
    }
    stageFlagChanges(action);
  }

  function closeOnBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) {
      closeDialog(event.currentTarget as HTMLDialogElement);
    }
  }

  function onDeleteDialogClosed(): void {
    pendingDeletePaths = [];
  }

  function closeDeleteDialog(): void {
    closeDialog(deleteDialog);
  }

  filter?.addEventListener('input', onFilterInput);
  dialogSearch?.addEventListener('input', onDialogSearchInput);
  filterButton?.addEventListener('click', openFilterDialog);
  filterClose?.addEventListener('click', onFilterDialogClose);
  filterCancel?.addEventListener('click', onFilterDialogClose);
  filterApply?.addEventListener('click', applyFilters);
  filterClear?.addEventListener('click', clearFilters);
  filterDialog?.addEventListener('close', resetFilterDialog);
  filterDialog?.addEventListener('click', closeOnBackdrop);
  multiselect?.addEventListener('click', toggleSelectionMode);
  selectAll?.addEventListener('change', onSelectAllChange);
  list?.addEventListener('click', onListClick);
  list?.addEventListener('change', onListChange);
  bulk?.addEventListener('click', onBulkClick);
  deleteCancel?.addEventListener('click', closeDeleteDialog);
  deleteConfirm?.addEventListener('click', confirmDelete);
  deleteDialog?.addEventListener('close', onDeleteDialogClosed);
  deleteDialog?.addEventListener('click', closeOnBackdrop);
  cleanups.push(() => {
    filter?.removeEventListener('input', onFilterInput);
    dialogSearch?.removeEventListener('input', onDialogSearchInput);
    filterButton?.removeEventListener('click', openFilterDialog);
    filterClose?.removeEventListener('click', onFilterDialogClose);
    filterCancel?.removeEventListener('click', onFilterDialogClose);
    filterApply?.removeEventListener('click', applyFilters);
    filterClear?.removeEventListener('click', clearFilters);
    filterDialog?.removeEventListener('close', resetFilterDialog);
    filterDialog?.removeEventListener('click', closeOnBackdrop);
    multiselect?.removeEventListener('click', toggleSelectionMode);
    selectAll?.removeEventListener('change', onSelectAllChange);
    list?.removeEventListener('click', onListClick);
    list?.removeEventListener('change', onListChange);
    bulk?.removeEventListener('click', onBulkClick);
    deleteCancel?.removeEventListener('click', closeDeleteDialog);
    deleteConfirm?.removeEventListener('click', confirmDelete);
    deleteDialog?.removeEventListener('close', onDeleteDialogClosed);
    deleteDialog?.removeEventListener('click', closeOnBackdrop);
  });

  cleanups.push(
    adminStore.subscribe(() => {
      if (isBatchStaging) return;
      if (!hasLoaded) return;
      if (!adminStore.state.connected) {
        baseEntries = new Map();
        entries = [];
        metaCategoryPaths = new Set();
        remoteCategoryNames = new Map();
        selectedCategories = new Set();
        selectedTags = new Set();
        draftCategories = new Set();
        draftTags = new Set();
        hasLoaded = false;
        resetSelectionMode();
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

        remoteCategoryNames = new Map();
        if (metaResult.status === 'fulfilled') {
          const metaFiles = [...metaResult.value.entries()].flatMap(([path, entry]) => {
            const categoryPath = categoryMetaPathFromDirectory(path);
            return categoryPath ? [{ path, categoryPath, sha: entry.sha }] : [];
          });
          const loadedNames = await mapWithConcurrency(
            metaFiles,
            CONTENT_READ_CONCURRENCY,
            async (file): Promise<[string, string]> => {
              const staged = adminStore.changeOf(file.path);
              if (staged) return [file.categoryPath, categoryNameOf(staged.content)];
              try {
                const remote = await getFileTextOrNull(file.path, branch, file.sha);
                return [file.categoryPath, categoryNameOf(remote?.text ?? null)];
              } catch {
                return [file.categoryPath, ''];
              }
            },
          );
          remoteCategoryNames = new Map(
            loadedNames.filter(([, name]) => Boolean(name)) as Array<[string, string]>,
          );
        }

        const loadedEntries = await mapWithConcurrency(
          files,
          CONTENT_READ_CONCURRENCY,
          async (file): Promise<PostListEntry> => {
            const staged = adminStore.changeOf(file.path);
            if (staged) {
              return makePostListEntry(
                file.path,
                staged.content,
                staged.original,
                true,
                staged.content === null,
                false,
              );
            }

            try {
              const remote = await getFileTextOrNull(file.path, branch, file.sha);
              const source = remote?.text ?? null;
              return makePostListEntry(file.path, source, source, false, false, source === null);
            } catch {
              return makePostListEntry(file.path, null, null, false, false, true);
            }
          },
        );

        baseEntries = new Map(loadedEntries.map((entry) => [entry.path, entry]));
        hasLoaded = true;
        rebindList();
      } catch (err) {
        baseEntries = new Map();
        entries = [];
        metaCategoryPaths = new Set();
        remoteCategoryNames = new Map();
        loadFailed = true;
        throw err;
      } finally {
        isLoading = false;
        resetSelectionMode();
        syncFilterOptions();
        render();
      }
    }),
  );

  return () => cleanups.forEach((fn) => fn());
}
