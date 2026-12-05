// categories-page.ts — 后台分类列表与新增、编辑、单条 / 批量删除弹窗
// 用法：由 pages.ts 按 data-admin-page="categories" 分发：initCategoriesPage()

import { contentAdmin } from './content-admin';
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
import { retakeBaseline } from './dirty-guard';
import { adminStore } from './store';
import { toast } from './toast';

interface CategoryRecord {
  path: string;
  source: string | null;
  original: string | null;
  metaExists: boolean;
  loadFailed: boolean;
  directCount: number;
  totalCount: number;
}

type CategoryTreeNode = ReturnType<typeof contentAdmin.buildCategoryTree>[number];

function metaPathOf(categoryPath: string): string {
  return `${POSTS_PREFIX}${categoryPath}/index.json`;
}

function categoryPathFromMetaPath(metaPath: string): string {
  return metaPath.slice(POSTS_PREFIX.length, -'/index.json'.length);
}

function categoryLabel(path: string): string {
  return path.split('/').pop() ?? path;
}

function categoryMetaValue(record: CategoryRecord): {
  name: string;
  description: string;
  isValid: boolean;
} {
  const parsed = contentAdmin.parseCategoryMeta(record.source);
  return {
    name: typeof parsed.data.name === 'string' ? parsed.data.name : '',
    description: typeof parsed.data.description === 'string' ? parsed.data.description : '',
    isValid: parsed.isValid,
  };
}

function setFieldError(element: HTMLElement | null, message: string): void {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle('is-hidden', !message);
}

function openDialog(dialog: HTMLDialogElement | null): void {
  if (!dialog) return;
  dialog.showModal();
}

function closeDialog(dialog: HTMLDialogElement | null): void {
  if (dialog?.open) dialog.close();
}

export function initCategoriesPage(): Cleanup {
  const cleanups: Cleanup[] = [];
  const list = byId<HTMLUListElement>('admin-cats-list');
  const filter = byId<HTMLInputElement>('admin-cats-filter');
  const count = byId<HTMLElement>('admin-cats-count');
  const multiselect = byId<HTMLButtonElement>('admin-cats-multiselect');
  const multiselectLabel = byId<HTMLElement>('admin-cats-multiselect-label');
  const bulk = byId<HTMLElement>('admin-cats-bulk');
  const selectAll = byId<HTMLInputElement>('admin-cats-select-all');
  const selectedCount = byId<HTMLElement>('admin-cats-selected-count');
  const bulkDelete = byId<HTMLButtonElement>('admin-cats-bulk-delete');

  const addButton = byId<HTMLButtonElement>('admin-cat-add');
  const addDialog = byId<HTMLDialogElement>('admin-cat-add-dialog');
  const addForm = byId<HTMLFormElement>('admin-cat-add-form');
  const addParent = byId<HTMLSelectElement>('admin-cat-add-parent');
  const addSlug = byId<HTMLInputElement>('admin-cat-add-slug');
  const addSlugHint = byId<HTMLElement>('admin-cat-add-slug-hint');
  const addName = byId<HTMLInputElement>('admin-cat-add-name');
  const addDescription = byId<HTMLTextAreaElement>('admin-cat-add-description');
  const addCancel = byId<HTMLButtonElement>('admin-cat-add-cancel');
  const addClose = byId<HTMLButtonElement>('admin-cat-add-close');

  const editDialog = byId<HTMLDialogElement>('admin-cat-edit-dialog');
  const editForm = byId<HTMLFormElement>('admin-cat-edit-form');
  const editPath = byId<HTMLElement>('admin-cat-edit-path');
  const editName = byId<HTMLInputElement>('admin-cat-edit-name');
  const editDescription = byId<HTMLTextAreaElement>('admin-cat-edit-description');
  const editError = byId<HTMLElement>('admin-cat-edit-error');
  const editSave = byId<HTMLButtonElement>('admin-cat-edit-save');
  const editCancel = byId<HTMLButtonElement>('admin-cat-edit-cancel');
  const editClose = byId<HTMLButtonElement>('admin-cat-edit-close');

  const deleteDialog = byId<HTMLDialogElement>('admin-cat-delete-dialog');
  const deleteSummary = byId<HTMLElement>('admin-cat-delete-summary');
  const deleteList = byId<HTMLUListElement>('admin-cat-delete-list');
  const deleteHint = byId<HTMLElement>('admin-cat-delete-hint');
  const deleteConfirm = byId<HTMLButtonElement>('admin-cat-delete-confirm');
  const deleteCancel = byId<HTMLButtonElement>('admin-cat-delete-cancel');

  let postPaths = new Set<string>();
  let remoteMetaPaths = new Set<string>();
  let remoteMetaSources = new Map<string, string | null>();
  let remoteMetaFailures = new Set<string>();
  let categories: CategoryRecord[] = [];
  let expandedPaths = new Set<string>();
  let selectedPaths = new Set<string>();
  let pendingDeletePaths: string[] = [];
  let visibleSelectablePaths: string[] = [];
  let isSelectionMode = false;
  let editingPath = '';
  let isLoading = false;
  let loadFailed = false;
  let hasLoaded = false;

  function effectivePostPaths(): Set<string> {
    const paths = new Set(postPaths);
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('.md')) continue;
      if (change.content === null) paths.delete(change.path);
      else paths.add(change.path);
    }
    return paths;
  }

  function rebuildCategories(): void {
    const effectivePaths = effectivePostPaths();
    const postDirectories = [...effectivePaths]
      .map((path) => contentAdmin.categoryPathOf(path))
      .filter(Boolean);
    const categoryPaths = new Set(contentAdmin.categoryPathsOf(postDirectories));

    for (const metaPath of remoteMetaPaths) {
      const categoryPath = categoryPathFromMetaPath(metaPath);
      if (!categoryPath) continue;
      const staged = adminStore.changeOf(metaPath);
      if (!staged || staged.content !== null) categoryPaths.add(categoryPath);
    }
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('/index.json')) continue;
      const categoryPath = categoryPathFromMetaPath(change.path);
      if (change.content !== null && categoryPath) categoryPaths.add(categoryPath);
    }

    categories = [...categoryPaths]
      .sort((a, b) => a.localeCompare(b))
      .map((path) => {
        const metaPath = metaPathOf(path);
        const staged = adminStore.changeOf(metaPath);
        const isRemoteMeta = remoteMetaPaths.has(metaPath);
        const source = staged
          ? staged.content
          : isRemoteMeta
            ? (remoteMetaSources.get(metaPath) ?? null)
            : null;
        const original = staged
          ? staged.original
          : isRemoteMeta
            ? (remoteMetaSources.get(metaPath) ?? null)
            : null;
        let directCount = 0;
        let totalCount = 0;
        for (const postPath of effectivePaths) {
          const postCategory = contentAdmin.categoryPathOf(postPath);
          if (!contentAdmin.matchesCategory(postCategory, path)) continue;
          totalCount++;
          if (postCategory === path) directCount++;
        }
        return {
          path,
          source,
          original,
          metaExists: source !== null,
          loadFailed: !staged && isRemoteMeta && remoteMetaFailures.has(metaPath),
          directCount,
          totalCount,
        };
      });
  }

  function pruneSelectedPaths(visiblePaths: Set<string>): void {
    for (const path of selectedPaths) {
      if (!visiblePaths.has(path)) selectedPaths.delete(path);
    }
  }

  function syncSelectionUi(): void {
    for (const checkbox of list?.querySelectorAll<HTMLInputElement>('[data-category-select]') ??
      []) {
      const path = checkbox.dataset.categorySelect;
      const record = path ? categories.find((item) => item.path === path) : null;
      const blockedReason = record ? deleteBlockedReason(record) : '分类记录不存在。';
      const isBlocked = !path || !record || Boolean(blockedReason) || adminStore.state.committing;
      checkbox.checked = !isBlocked && selectedPaths.has(path);
      checkbox.disabled = isBlocked;
      checkbox.title = blockedReason || `选择 ${record ? record.path : '此分类'}`;
      checkbox.setAttribute(
        'aria-label',
        `选择分类 ${record ? `${categoryMetaValue(record).name || categoryLabel(record.path)}，路径 ${record.path}` : '此分类'}`,
      );
      checkbox
        .closest<HTMLElement>('.content-category-row')
        ?.classList.toggle('is-selected', checkbox.checked);
    }

    if (selectAll) {
      selectAll.checked =
        visibleSelectablePaths.length > 0 && selectedPaths.size === visibleSelectablePaths.length;
      selectAll.indeterminate =
        selectedPaths.size > 0 && selectedPaths.size < visibleSelectablePaths.length;
      selectAll.disabled = visibleSelectablePaths.length === 0 || adminStore.state.committing;
      selectAll.title =
        visibleSelectablePaths.length === 0
          ? '当前列表没有可安全删除的分类'
          : '选择当前列表中可安全删除的分类';
    }
    if (selectedCount) selectedCount.textContent = `已选 ${selectedPaths.size} 个`;
    if (bulkDelete) {
      bulkDelete.disabled = selectedPaths.size === 0 || adminStore.state.committing;
      bulkDelete.setAttribute(
        'aria-label',
        selectedPaths.size > 0
          ? `删除所选的 ${selectedPaths.size} 个分类`
          : '删除所选，尚未选择分类',
      );
    }
  }

  function syncSelectionModeUi(): void {
    if (bulk) bulk.hidden = !isSelectionMode;
    multiselect?.setAttribute('aria-pressed', String(isSelectionMode));
    multiselect?.classList.toggle('is-active', isSelectionMode);
    if (multiselectLabel) multiselectLabel.textContent = isSelectionMode ? '退出多选' : '多选';
  }

  function renderAddParentOptions(): void {
    if (!addParent) return;
    const previousValue = addParent.value;
    addParent.textContent = '';

    const rootOption = document.createElement('option');
    rootOption.value = '';
    rootOption.textContent = '根目录';
    addParent.appendChild(rootOption);

    const namesByPath = new Map(
      categories.map((record) => [record.path, categoryMetaValue(record).name] as const),
    );
    const tree = contentAdmin.buildCategoryTree(
      categories.map((record) => record.path),
      namesByPath,
    );
    const appendOptions = (
      nodes: ReturnType<typeof contentAdmin.buildCategoryTree>,
      depth: number,
    ): void => {
      for (const node of nodes) {
        const option = document.createElement('option');
        option.value = node.path;
        option.textContent = `${'\u00A0\u00A0'.repeat(depth)}${node.name}`;
        addParent.appendChild(option);
        appendOptions(node.children, depth + 1);
      }
    };
    appendOptions(tree, 0);

    addParent.value = categories.some((record) => record.path === previousValue)
      ? previousValue
      : '';
  }

  function addParentLabel(): string {
    const parentPath = addParent?.value ?? '';
    if (!parentPath) return '根目录';
    const record = categories.find((item) => item.path === parentPath);
    if (!record) return '根目录';
    return categoryMetaValue(record).name || categoryLabel(record.path);
  }

  function categoryMatchesQuery(record: CategoryRecord, query: string): boolean {
    const meta = categoryMetaValue(record);
    return [record.path, meta.name, meta.description]
      .join('\n')
      .toLocaleLowerCase()
      .includes(query);
  }

  function filterCategoryTree(
    nodes: CategoryTreeNode[],
    query: string,
    recordsByPath: ReadonlyMap<string, CategoryRecord>,
  ): CategoryTreeNode[] {
    return nodes.flatMap((node) => {
      const children = filterCategoryTree(node.children, query, recordsByPath);
      const record = recordsByPath.get(node.path);
      if (!record) return children;
      if (!query || categoryMatchesQuery(record, query) || children.length > 0) {
        return [{ ...node, children }];
      }
      return [];
    });
  }

  function appendCategoryRows(
    nodes: CategoryTreeNode[],
    depth: number,
    query: string,
    recordsByPath: ReadonlyMap<string, CategoryRecord>,
    rows: Array<{
      record: CategoryRecord;
      depth: number;
      hasChildren: boolean;
      isExpanded: boolean;
    }>,
  ): void {
    for (const node of nodes) {
      const record = recordsByPath.get(node.path);
      if (!record) continue;
      const hasChildren = node.children.length > 0;
      const isExpanded = Boolean(query) || expandedPaths.has(node.path);
      rows.push({ record, depth, hasChildren, isExpanded });
      if (hasChildren && isExpanded) {
        appendCategoryRows(node.children, depth + 1, query, recordsByPath, rows);
      }
    }
  }

  function normalizedAddPath(): string | null {
    return contentAdmin.buildCategoryPath(addParent?.value ?? '', addSlug?.value ?? '');
  }

  function syncAddPathState(): void {
    if (!addSlug || !addSlugHint) return;
    const value = addSlug.value.trim();
    if (!value) {
      addSlug.removeAttribute('aria-invalid');
      addSlugHint.classList.remove('is-invalid');
      addSlugHint.textContent = '仅填写当前层级的目录名，支持小写字母、数字与连字符。';
      return;
    }

    const normalized = normalizedAddPath();
    if (!normalized) {
      addSlug.setAttribute('aria-invalid', 'true');
      addSlugHint.classList.add('is-invalid');
      addSlugHint.textContent = '格式不正确：只能使用小写字母、数字和连字符。';
      return;
    }
    if (categories.some((record) => record.path === normalized)) {
      addSlug.setAttribute('aria-invalid', 'true');
      addSlugHint.classList.add('is-invalid');
      addSlugHint.textContent = `分类 ${normalized} 已存在，请直接编辑已有分类。`;
      return;
    }

    addSlug.removeAttribute('aria-invalid');
    addSlugHint.classList.remove('is-invalid');
    const name = addName?.value.trim() || categoryLabel(normalized);
    addSlugHint.textContent = `将在「${addParentLabel()}」下创建「${name}」：${metaPathOf(normalized)}。`;
  }

  function resetAddForm(): void {
    addForm?.reset();
    renderAddParentOptions();
    if (addSlug) addSlug.removeAttribute('aria-invalid');
    syncAddPathState();
    retakeBaseline();
  }

  function resetEditForm(): void {
    const record = categories.find((item) => item.path === editingPath);
    const meta = record ? categoryMetaValue(record) : null;
    if (editName) {
      editName.disabled = false;
      editName.value = meta?.name ?? '';
    }
    if (editDescription) {
      editDescription.disabled = false;
      editDescription.value = meta?.description ?? '';
    }
    setFieldError(editError, '');
    retakeBaseline();
  }

  function renderList(): void {
    if (!list || isLoading) return;
    const query = filter?.value.trim().toLocaleLowerCase() ?? '';
    const recordsByPath = new Map(categories.map((record) => [record.path, record] as const));
    const namesByPath = new Map(
      categories.map((record) => [record.path, categoryMetaValue(record).name] as const),
    );
    const tree = contentAdmin.buildCategoryTree(
      categories.map((record) => record.path),
      namesByPath,
    );
    const displayedTree = query ? filterCategoryTree(tree, query, recordsByPath) : tree;
    const matchedCount = query
      ? categories.filter((record) => categoryMatchesQuery(record, query)).length
      : categories.length;
    const rows: Array<{
      record: CategoryRecord;
      depth: number;
      hasChildren: boolean;
      isExpanded: boolean;
    }> = [];
    appendCategoryRows(displayedTree, 0, query, recordsByPath, rows);
    visibleSelectablePaths = isSelectionMode
      ? rows.filter(({ record }) => !deleteBlockedReason(record)).map(({ record }) => record.path)
      : [];
    if (isSelectionMode) pruneSelectedPaths(new Set(visibleSelectablePaths));

    list.textContent = '';
    syncSelectionModeUi();
    if (count) {
      count.textContent = query
        ? `筛选命中 ${matchedCount} / ${categories.length} 个`
        : `${categories.length} 个分类`;
    }
    if (matchedCount === 0) {
      const item = document.createElement('li');
      item.className = 'empty';
      item.textContent = loadFailed
        ? '分类列表加载失败'
        : categories.length === 0
          ? '还没有任何分类'
          : '没有匹配的分类';
      list.appendChild(item);
      syncSelectionUi();
      return;
    }

    for (const { record, depth, hasChildren, isExpanded } of rows) {
      const meta = categoryMetaValue(record);
      const blockedReason = deleteBlockedReason(record);
      const row = document.createElement('li');
      row.className = `content-category-row${depth > 0 ? ' is-child' : ''}`;
      row.classList.toggle('is-selection-mode', isSelectionMode);
      row.classList.toggle(
        'is-selected',
        isSelectionMode && !blockedReason && selectedPaths.has(record.path),
      );
      row.style.setProperty('--category-depth', String(depth));

      if (isSelectionMode) {
        const selection = document.createElement('label');
        selection.className = 'content-category-select';
        selection.title = blockedReason || `选择 ${record.path} 以便批量删除`;
        const checkbox = document.createElement('input');
        checkbox.className = 'content-post-checkbox';
        checkbox.type = 'checkbox';
        checkbox.dataset.categorySelect = record.path;
        checkbox.checked = !blockedReason && selectedPaths.has(record.path);
        checkbox.disabled = Boolean(blockedReason) || adminStore.state.committing;
        checkbox.setAttribute('data-no-dirty', '');
        checkbox.setAttribute('aria-label', `选择分类 ${meta.name || categoryLabel(record.path)}`);
        selection.appendChild(checkbox);
        row.appendChild(selection);
      }

      const main = document.createElement('div');
      main.className = 'content-category-main';
      const titleLine = document.createElement('div');
      titleLine.className = 'content-category-title-line';

      if (hasChildren) {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = `content-category-toggle${isExpanded ? ' is-expanded' : ''}`;
        toggle.dataset.categoryToggle = record.path;
        toggle.title = `${isExpanded ? '收起' : '展开'}分类 ${meta.name || categoryLabel(record.path)}`;
        toggle.setAttribute('aria-expanded', String(isExpanded));
        toggle.setAttribute(
          'aria-label',
          `${isExpanded ? '收起' : '展开'}分类 ${meta.name || categoryLabel(record.path)} 的子分类`,
        );
        titleLine.appendChild(toggle);
      } else {
        const placeholder = document.createElement('span');
        placeholder.className = 'content-category-toggle-placeholder';
        placeholder.setAttribute('aria-hidden', 'true');
        titleLine.appendChild(placeholder);
      }

      const name = document.createElement('strong');
      name.className = 'content-category-name';
      name.textContent = meta.name || categoryLabel(record.path);
      titleLine.appendChild(name);

      const path = document.createElement('span');
      path.className = 'content-category-path';
      path.textContent = record.path;
      titleLine.appendChild(path);

      const addChildButton = document.createElement('button');
      addChildButton.type = 'button';
      addChildButton.className = 'content-category-add-child';
      addChildButton.dataset.categoryAdd = record.path;
      addChildButton.title = `在分类 ${meta.name || categoryLabel(record.path)} 下添加子分类`;
      addChildButton.setAttribute(
        'aria-label',
        `在分类 ${meta.name || categoryLabel(record.path)} 下添加子分类`,
      );
      addChildButton.disabled = adminStore.state.committing;
      addChildButton.textContent = '新建子分类';
      titleLine.appendChild(addChildButton);
      main.appendChild(titleLine);

      const actions = document.createElement('div');
      actions.className = 'content-category-actions';
      const viewPostsLink = document.createElement('a');
      viewPostsLink.className = 'btn btn--sm link-plain';
      viewPostsLink.href = `/admin/posts/list/?category=${encodeURIComponent(record.path)}`;
      viewPostsLink.textContent = '查看文章';
      viewPostsLink.title = `查看文章管理里分类 ${meta.name || categoryLabel(record.path)} 的文章`;
      viewPostsLink.setAttribute(
        'aria-label',
        `查看文章管理里分类 ${meta.name || categoryLabel(record.path)} 的文章`,
      );
      actions.appendChild(viewPostsLink);

      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.className = 'btn btn--sm';
      editButton.dataset.categoryEdit = record.path;
      editButton.disabled = record.loadFailed || adminStore.state.committing;
      editButton.textContent = '编辑';
      editButton.setAttribute(
        'aria-label',
        `编辑分类 ${meta.name || categoryLabel(record.path)}，路径 ${record.path}`,
      );
      actions.appendChild(editButton);

      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'btn btn--sm btn--ghost content-danger-text';
      deleteButton.dataset.categoryDelete = record.path;
      deleteButton.disabled =
        record.loadFailed ||
        adminStore.changeOf(metaPathOf(record.path))?.content === null ||
        adminStore.state.committing;
      deleteButton.textContent = '删除';
      deleteButton.setAttribute(
        'aria-label',
        `删除分类 ${meta.name || categoryLabel(record.path)}，路径 ${record.path}`,
      );
      actions.appendChild(deleteButton);

      row.appendChild(main);
      row.appendChild(actions);
      list.appendChild(row);
    }
    syncSelectionUi();
  }

  function refreshCategories(): void {
    rebuildCategories();
    renderList();
    renderAddParentOptions();
    syncAddPathState();
  }

  function openAddDialog(parentPath = ''): void {
    if (!addDialog) return;
    addForm?.reset();
    renderAddParentOptions();
    if (parentPath && categories.some((record) => record.path === parentPath) && addParent) {
      addParent.value = parentPath;
    }
    syncAddPathState();
    retakeBaseline();
    openDialog(addDialog);
    if (parentPath) addSlug?.focus();
    else addParent?.focus();
  }

  function openEditDialog(path: string): void {
    const record = categories.find((item) => item.path === path);
    if (!record || !editDialog) return;

    editingPath = path;
    const meta = categoryMetaValue(record);
    if (editPath) editPath.textContent = metaPathOf(path);
    if (editName) editName.value = meta.name;
    if (editDescription) editDescription.value = meta.description;

    const blockedMessage = record.loadFailed
      ? '这个分类的 index.json 加载失败，暂时不能覆盖原文件。'
      : !meta.isValid
        ? 'index.json 不是有效 JSON，请先直接修正原文件。'
        : '';
    setFieldError(editError, blockedMessage);
    if (editName) editName.disabled = Boolean(blockedMessage);
    if (editDescription) editDescription.disabled = Boolean(blockedMessage);
    if (editSave) editSave.disabled = Boolean(blockedMessage) || adminStore.state.committing;
    retakeBaseline();
    openDialog(editDialog);
    if (!blockedMessage) editName?.focus();
  }

  function deleteBlockedReason(record: CategoryRecord): string {
    const staged = adminStore.changeOf(metaPathOf(record.path));
    if (record.loadFailed) return 'index.json 读取失败，无法确认能否安全删除。';
    if (staged?.content === null) return '这个分类已经暂存删除。';
    if (!record.metaExists) return '这个分类还没有 index.json，没有可删除的元数据。';
    if (record.directCount > 0) return '本级仍有文章，先移动或删除文章后才能删除分类。';
    if (categories.some((item) => item.path.startsWith(`${record.path}/`) && item.totalCount > 0)) {
      return '子分类里仍有文章，先处理这些文章后才能删除分类。';
    }
    if (categories.some((item) => item.path.startsWith(`${record.path}/`))) {
      return '仍有子分类目录，先删除子分类元数据后才能删除这个分类。';
    }
    return '';
  }

  function collectDeleteBlockedReasons(paths: string[]): string[] {
    const reasons: string[] = [];
    for (const path of paths) {
      const record = categories.find((item) => item.path === path);
      if (!record) {
        reasons.push(`分类 ${path} 已不存在，请刷新后重试。`);
        continue;
      }
      const blockedReason = deleteBlockedReason(record);
      if (blockedReason) reasons.push(`分类 ${path}：${blockedReason}`);
    }
    return reasons;
  }

  function renderDeleteList(records: CategoryRecord[]): void {
    if (!deleteList) return;
    deleteList.textContent = '';
    for (const record of records) {
      const meta = categoryMetaValue(record);
      const item = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = meta.name || categoryLabel(record.path);
      const path = document.createElement('span');
      path.textContent = metaPathOf(record.path);
      item.appendChild(name);
      item.appendChild(path);
      deleteList.appendChild(item);
    }
  }

  function openDeleteDialog(paths: string[]): void {
    if (!deleteDialog) return;
    const uniquePaths = [...new Set(paths.filter(Boolean))];
    if (uniquePaths.length === 0) {
      toast('没有可删除的分类记录', 'error');
      return;
    }
    pendingDeletePaths = uniquePaths;
    const records = categories.filter((record) => uniquePaths.includes(record.path));
    renderDeleteList(records);
    if (deleteSummary) {
      deleteSummary.textContent =
        uniquePaths.length > 1
          ? `将删除以下 ${uniquePaths.length} 个分类的元数据文件：`
          : '将删除以下分类的元数据文件：';
    }

    const blockedReasons = collectDeleteBlockedReasons(uniquePaths);
    if (deleteHint) {
      deleteHint.textContent =
        blockedReasons.join(' ') ||
        '确认后会暂存删除 index.json；分类目录会在提交且没有文章、子分类时随之消失。';
      deleteHint.classList.toggle('is-invalid', blockedReasons.length > 0);
    }
    if (deleteConfirm) {
      deleteConfirm.disabled = blockedReasons.length > 0 || adminStore.state.committing;
      deleteConfirm.textContent =
        uniquePaths.length > 1 ? `暂存删除（${uniquePaths.length}）` : '暂存删除';
    }
    openDialog(deleteDialog);
  }

  function stageAdd(): void {
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存新改动', 'error');
      return;
    }
    const parentPath = addParent?.value ?? '';
    if (parentPath && !categories.some((record) => record.path === parentPath)) {
      toast('上级分类已不存在，请重新选择', 'error');
      renderAddParentOptions();
      syncAddPathState();
      return;
    }

    const normalized = normalizedAddPath();
    if (!normalized) {
      syncAddPathState();
      toast('分类目录名格式不正确', 'error');
      return;
    }
    if (categories.some((record) => record.path === normalized)) {
      syncAddPathState();
      toast('这个分类已经存在，请直接编辑', 'error');
      return;
    }

    const metaPath = metaPathOf(normalized);
    const existingChange = adminStore.changeOf(metaPath);
    const original = existingChange?.original ?? remoteMetaSources.get(metaPath) ?? null;
    const content = contentAdmin.serializeCategoryMeta(
      original,
      addName?.value ?? '',
      addDescription?.value ?? '',
    );
    if (content === null) {
      toast('分类信息无法序列化', 'error');
      return;
    }

    adminStore.stage(metaPath, content, original);
    if (parentPath) expandedPaths.add(parentPath);
    closeDialog(addDialog);
    refreshCategories();
    retakeBaseline();
    toast('分类已暂存，记得一次性提交');
  }

  function stageEdit(): void {
    const record = categories.find((item) => item.path === editingPath);
    if (!record) {
      toast('分类记录不存在，请刷新后重试', 'error');
      return;
    }
    if (record.loadFailed) {
      setFieldError(editError, 'index.json 读取失败，暂时不能覆盖原文件。');
      return;
    }
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存新改动', 'error');
      return;
    }

    const meta = categoryMetaValue(record);
    if (!meta.isValid && record.metaExists) {
      setFieldError(editError, 'index.json 不是有效 JSON，请先直接修正原文件。');
      return;
    }

    const metaPath = metaPathOf(record.path);
    const content = contentAdmin.serializeCategoryMeta(
      record.original,
      editName?.value ?? '',
      editDescription?.value ?? '',
    );
    if (content === null) {
      setFieldError(editError, '分类信息无法序列化，请检查原文件。');
      return;
    }
    if (content === record.source) {
      toast('没有检测到改动，不用暂存');
      return;
    }

    adminStore.stage(metaPath, content, record.original);
    closeDialog(editDialog);
    refreshCategories();
    retakeBaseline();
    toast('分类信息已暂存，记得一次性提交');
  }

  function confirmDelete(): void {
    if (pendingDeletePaths.length === 0) {
      toast('分类记录不存在，请刷新后重试', 'error');
      return;
    }
    const blockedReasons = collectDeleteBlockedReasons(pendingDeletePaths);
    if (blockedReasons.length > 0) {
      toast(blockedReasons[0], 'error');
      if (deleteHint) {
        deleteHint.textContent = blockedReasons.join(' ');
        deleteHint.classList.add('is-invalid');
      }
      if (deleteConfirm) deleteConfirm.disabled = true;
      return;
    }
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存删除', 'error');
      return;
    }

    const records = categories.filter((record) => pendingDeletePaths.includes(record.path));
    let stagedDeleteCount = 0;
    let unstagedAddCount = 0;
    for (const record of records) {
      const metaPath = metaPathOf(record.path);
      const staged = adminStore.changeOf(metaPath);
      if (record.original === null && staged?.content !== null) {
        adminStore.unstage(metaPath);
        unstagedAddCount++;
      } else {
        adminStore.stage(metaPath, null, record.original);
        stagedDeleteCount++;
      }
    }

    selectedPaths.clear();
    closeDialog(deleteDialog);
    pendingDeletePaths = [];
    refreshCategories();
    retakeBaseline();
    const messages: string[] = [];
    if (stagedDeleteCount > 0) messages.push(`已暂存删除 ${stagedDeleteCount} 个分类`);
    if (unstagedAddCount > 0) messages.push(`已取消 ${unstagedAddCount} 个新增分类暂存`);
    toast(messages.join('；'));
  }

  function onListClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const toggleButton = target.closest<HTMLElement>('[data-category-toggle]');
    if (toggleButton) {
      const path = toggleButton.dataset.categoryToggle ?? '';
      if (!path) return;
      if (expandedPaths.has(path)) expandedPaths.delete(path);
      else expandedPaths.add(path);
      renderList();
      return;
    }
    const addChildButton = target.closest<HTMLElement>('[data-category-add]');
    if (addChildButton) {
      openAddDialog(addChildButton.dataset.categoryAdd ?? '');
      return;
    }
    const editButton = target.closest<HTMLElement>('[data-category-edit]');
    if (editButton) {
      openEditDialog(editButton.dataset.categoryEdit ?? '');
      return;
    }
    const deleteButton = target.closest<HTMLElement>('[data-category-delete]');
    if (deleteButton) openDeleteDialog([deleteButton.dataset.categoryDelete ?? '']);
  }

  function onListChange(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.matches('[data-category-select]')) return;
    const path = target.dataset.categorySelect;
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

  function onFilterInput(): void {
    renderList();
  }

  function openBulkDeleteDialog(): void {
    if (selectedPaths.size === 0) return;
    openDeleteDialog([...selectedPaths]);
  }

  function toggleSelectionMode(): void {
    isSelectionMode = !isSelectionMode;
    selectedPaths.clear();
    visibleSelectablePaths = [];
    pendingDeletePaths = [];
    closeDialog(deleteDialog);
    renderList();
  }

  function onAddButtonClick(): void {
    openAddDialog();
  }

  function onAddSubmit(event: SubmitEvent): void {
    event.preventDefault();
    stageAdd();
  }

  function onEditSubmit(event: SubmitEvent): void {
    event.preventDefault();
    stageEdit();
  }

  function closeOnBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) {
      closeDialog(event.currentTarget as HTMLDialogElement);
    }
  }

  function closeAddDialog(): void {
    closeDialog(addDialog);
  }

  function closeEditDialog(): void {
    closeDialog(editDialog);
  }

  function closeDeleteDialog(): void {
    closeDialog(deleteDialog);
  }

  function resetDeleteDialog(): void {
    pendingDeletePaths = [];
    retakeBaseline();
  }

  filter?.addEventListener('input', onFilterInput);
  list?.addEventListener('click', onListClick);
  list?.addEventListener('change', onListChange);
  multiselect?.addEventListener('click', toggleSelectionMode);
  selectAll?.addEventListener('change', onSelectAllChange);
  bulkDelete?.addEventListener('click', openBulkDeleteDialog);
  addButton?.addEventListener('click', onAddButtonClick);
  addParent?.addEventListener('change', syncAddPathState);
  addSlug?.addEventListener('input', syncAddPathState);
  addName?.addEventListener('input', syncAddPathState);
  addForm?.addEventListener('submit', onAddSubmit);
  addCancel?.addEventListener('click', closeAddDialog);
  addClose?.addEventListener('click', closeAddDialog);
  addDialog?.addEventListener('close', resetAddForm);
  addDialog?.addEventListener('click', closeOnBackdrop);

  editForm?.addEventListener('submit', onEditSubmit);
  editCancel?.addEventListener('click', closeEditDialog);
  editClose?.addEventListener('click', closeEditDialog);
  editDialog?.addEventListener('close', resetEditForm);
  editDialog?.addEventListener('click', closeOnBackdrop);

  deleteCancel?.addEventListener('click', closeDeleteDialog);
  deleteConfirm?.addEventListener('click', confirmDelete);
  deleteDialog?.addEventListener('close', resetDeleteDialog);
  deleteDialog?.addEventListener('click', closeOnBackdrop);

  cleanups.push(() => {
    filter?.removeEventListener('input', onFilterInput);
    list?.removeEventListener('click', onListClick);
    list?.removeEventListener('change', onListChange);
    multiselect?.removeEventListener('click', toggleSelectionMode);
    selectAll?.removeEventListener('change', onSelectAllChange);
    bulkDelete?.removeEventListener('click', openBulkDeleteDialog);
    addButton?.removeEventListener('click', onAddButtonClick);
    addParent?.removeEventListener('change', syncAddPathState);
    addSlug?.removeEventListener('input', syncAddPathState);
    addName?.removeEventListener('input', syncAddPathState);
    addForm?.removeEventListener('submit', onAddSubmit);
    addCancel?.removeEventListener('click', closeAddDialog);
    addClose?.removeEventListener('click', closeAddDialog);
    addDialog?.removeEventListener('close', resetAddForm);
    addDialog?.removeEventListener('click', closeOnBackdrop);
    editForm?.removeEventListener('submit', onEditSubmit);
    editCancel?.removeEventListener('click', closeEditDialog);
    editClose?.removeEventListener('click', closeEditDialog);
    editDialog?.removeEventListener('close', resetEditForm);
    editDialog?.removeEventListener('click', closeOnBackdrop);
    deleteCancel?.removeEventListener('click', closeDeleteDialog);
    deleteConfirm?.removeEventListener('click', confirmDelete);
    deleteDialog?.removeEventListener('close', resetDeleteDialog);
    deleteDialog?.removeEventListener('click', closeOnBackdrop);
  });

  cleanups.push(
    adminStore.subscribe((state) => {
      if (!state.connected) {
        postPaths = new Set();
        remoteMetaPaths = new Set();
        remoteMetaSources = new Map();
        remoteMetaFailures = new Set();
        categories = [];
        expandedPaths = new Set();
        isSelectionMode = false;
        selectedPaths.clear();
        visibleSelectablePaths = [];
        hasLoaded = false;
        renderList();
        return;
      }
      if (hasLoaded) renderList();
    }),
  );

  cleanups.push(
    whenConnected(async () => {
      isLoading = true;
      loadFailed = false;
      selectedPaths.clear();
      visibleSelectablePaths = [];
      if (list) renderListSkeleton(list);
      syncSelectionUi();
      try {
        const branch = adminStore.state.config.branch;
        const [filesResult, metaResult] = await Promise.all([
          listPostFiles(branch),
          listCategoryMeta(branch),
        ]);
        postPaths = new Set(filesResult.map((file) => file.path));
        remoteMetaPaths = new Set(metaResult.keys());
        remoteMetaSources = new Map();
        remoteMetaFailures = new Set();

        await mapWithConcurrency(
          [...remoteMetaPaths],
          CONTENT_READ_CONCURRENCY,
          async (path): Promise<void> => {
            try {
              remoteMetaSources.set(
                path,
                (await getFileTextOrNull(path, branch, metaResult.get(path)?.sha))?.text ?? null,
              );
            } catch {
              remoteMetaFailures.add(path);
            }
          },
        );

        hasLoaded = true;
        refreshCategories();
      } catch (err) {
        postPaths = new Set();
        remoteMetaPaths = new Set();
        remoteMetaSources = new Map();
        remoteMetaFailures = new Set();
        categories = [];
        loadFailed = true;
        throw err;
      } finally {
        isLoading = false;
        renderList();
        syncAddPathState();
      }
    }),
  );

  renderAddParentOptions();
  syncAddPathState();
  syncSelectionUi();
  return () => cleanups.forEach((fn) => fn());
}
