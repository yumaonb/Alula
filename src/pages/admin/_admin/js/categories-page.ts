// categories-page.ts — 后台分类树与单一详情表单的生命周期控制器
// 用法：由 pages.ts 按页面标记分发：initCategoriesPage()

import { contentAdmin } from './content-admin';
import {
  buildCategoryRecords,
  buildCategoryTree,
  categoryCountDisplay,
  categoryLabel,
  categoryMetaValue,
  countCategoryMatches,
  deleteBlockedReason,
  filterCategoryTree,
  getCategorySelectionState,
  metaPathOf,
  type CategoryRecord,
  type CategoryTreeNode,
} from './category-model';
import {
  byId,
  CONTENT_READ_CONCURRENCY,
  mapWithConcurrency,
  type Cleanup,
} from './content-pages-utils';
import { registerAdminSave, updateAdminSaveState } from './admin-save-bridge';
import { retakeBaseline } from './dirty-guard';
import { formatError, getFileTextOrNull, listCategoryMeta, listPostFiles } from './github';
import { renderRateLimit } from './shell';
import { adminStore } from './store';
import { requestAdminConfirm } from './confirm-dialog';
import { toast } from './toast';

interface CategoryDraft {
  path: string | null;
  parent: string;
  slug: string;
  name: string;
  description: string;
}

function requiredElement<T extends HTMLElement>(element: T | null): T {
  if (!element) throw new Error('后台分类页面结构不完整');
  return element;
}

export function initCategoriesPage(): Cleanup {
  const root = requiredElement(
    document.querySelector<HTMLElement>('[data-admin-page="categories"]'),
  );
  const shell = requiredElement(document.querySelector<HTMLElement>('.category-admin-shell'));
  const list = requiredElement(byId<HTMLUListElement>('admin-cats-list'));
  const treeSkeleton = Array.from(list.children, (item) => item.cloneNode(true));
  const form = requiredElement(byId<HTMLFormElement>('admin-cat-form'));
  const name = requiredElement(byId<HTMLInputElement>('admin-cat-name'));
  const description = requiredElement(byId<HTMLTextAreaElement>('admin-cat-description'));
  const parent = requiredElement(byId<HTMLSelectElement>('admin-cat-parent'));
  const slug = requiredElement(byId<HTMLInputElement>('admin-cat-slug'));
  const filter = requiredElement(byId<HTMLInputElement>('admin-cats-filter'));
  const multiselect = byId<HTMLButtonElement>('admin-cats-multiselect');
  const selectAll = byId<HTMLInputElement>('admin-cats-select-all');
  const save = byId<HTMLButtonElement>('admin-cat-save');
  const remove = byId<HTMLButtonElement>('admin-cat-delete');
  const bulkDelete = byId<HTMLButtonElement>('admin-cats-bulk-delete');
  const add = byId<HTMLButtonElement>('admin-cat-add');
  const addChild = byId<HTMLButtonElement>('admin-cat-add-child');
  const cancel = byId<HTMLButtonElement>('admin-cat-cancel');
  const error = byId<HTMLElement>('admin-cat-error');
  const dialog = byId<HTMLDialogElement>('admin-cat-delete-dialog');
  const deleteConfirm = byId<HTMLButtonElement>('admin-cat-delete-confirm');
  const deleteCancel = byId<HTMLButtonElement>('admin-cat-delete-cancel');
  const deleteClose = byId<HTMLButtonElement>('admin-cat-delete-close');
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let isDisposed = false;
  let loadRevision = 0;
  let workspaceKey = '';
  let head: string | null = null;
  let isLoading = false;
  let hasLoaded = false;
  let hasLoadError = false;
  let remotePosts = new Set<string>();
  let remoteMetaPaths = new Set<string>();
  let remoteSources = new Map<string, string | null>();
  let remoteFailures = new Set<string>();
  let categories: CategoryRecord[] = [];
  let tree: CategoryTreeNode[] = [];
  const expandedPaths = new Set<string>();
  const selectedPaths = new Set<string>();
  let visibleSelectablePaths: string[] = [];
  let isSelectionMode = false;
  let draft: CategoryDraft | null = null;
  let returnPath: string | null = null;
  let baseline = '';
  let baselineSource: string | null = null;
  let pendingDelete: string[] = [];
  let isMutating = false;

  function setText(id: string, value: string): void {
    const element = byId(id);
    if (element) element.textContent = value;
  }

  function setHidden(id: string, value: boolean): void {
    const element = byId(id);
    if (element) element.hidden = value;
  }

  function readDraft(): CategoryDraft | null {
    if (!draft) return null;
    return {
      path: draft.path,
      parent: parent.value,
      slug: slug.value,
      name: name.value,
      description: description.value,
    };
  }

  function isDirty(): boolean {
    return draft !== null && JSON.stringify(readDraft()) !== baseline;
  }

  async function acceptDiscard(): Promise<boolean> {
    if (!isDirty()) return true;
    return requestAdminConfirm({
      title: '放弃分类修改？',
      message: '当前分类还有未保存的修改，放弃后这些内容会丢失。',
      confirmLabel: '放弃修改',
    });
  }

  function selectedRecord(): CategoryRecord | undefined {
    return draft?.path ? categories.find((record) => record.path === draft?.path) : undefined;
  }

  function editBlockedReason(record: CategoryRecord | undefined): string {
    if (!record) return draft?.path ? '当前分类已不在工作区，无法保存。' : '';
    if (record.loadFailed) return 'index.json 读取失败，暂时不能覆盖原文件。';
    if (record.isDeleted) return '此分类的元数据已暂存删除，请先在待提交改动中撤销删除。';
    if (!categoryMetaValue(record).isValid) return 'index.json 不是有效 JSON，请先修正原文件。';
    return '';
  }

  function setError(message: string): void {
    if (!error) return;
    error.textContent = message;
    error.hidden = !message;
  }

  function syncSaveState(): void {
    const isBusy = adminStore.state.committing || isLoading;
    updateAdminSaveState({
      disabled: !hasLoaded || isBusy || !draft || Boolean(editBlockedReason(selectedRecord())),
    });
  }

  function expandAncestors(path: string): void {
    const segments = path.split('/');
    for (let index = 1; index < segments.length; index++) {
      expandedPaths.add(segments.slice(0, index).join('/'));
    }
  }

  function renderParents(): void {
    const previous = parent.value;
    parent.replaceChildren(new Option('根目录', ''));
    function append(nodes: CategoryTreeNode[], depth: number): void {
      for (const node of nodes) {
        parent.add(
          new Option(`${'\u00a0\u00a0'.repeat(depth)}${node.name} (${node.path})`, node.path),
        );
        append(node.children, depth + 1);
      }
    }
    append(tree, 0);
    parent.value = previous;
  }

  function fillDraft(next: CategoryDraft | null): void {
    draft = next;
    form.hidden = next === null;
    setHidden('admin-cat-empty', next !== null);
    if (!next) {
      setHidden('admin-cat-add-child', true);
      setHidden('admin-cat-view-posts', true);
      name.value = '';
      description.value = '';
      slug.value = '';
      parent.value = '';
      name.disabled = true;
      description.disabled = true;
      slug.disabled = true;
      parent.disabled = true;
      baseline = '';
      baselineSource = null;
      retakeBaseline();
      syncSaveState();
      return;
    }
    renderParents();
    parent.value = next.parent;
    slug.value = next.slug;
    name.value = next.name;
    description.value = next.description;
    baselineSource = selectedRecord()?.source ?? null;
    baseline = JSON.stringify(readDraft());
    setError('');
    renderDetails();
    retakeBaseline();
  }

  async function openCategory(
    path: string,
    shouldConfirm = true,
    focusDetails = false,
  ): Promise<void> {
    const record = categories.find((item) => item.path === path);
    if (!record || (draft?.path === path && shouldConfirm)) return;
    if (shouldConfirm && !(await acceptDiscard())) return;
    const meta = categoryMetaValue(record);
    expandAncestors(path);
    fillDraft({ path, parent: '', slug: '', name: meta.name, description: meta.description });
    renderTree();
    if (focusDetails && window.matchMedia('(max-width: 700px)').matches)
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function openNewCategory(parentPath = ''): Promise<void> {
    if (!hasLoaded || adminStore.state.committing || !(await acceptDiscard())) return;
    returnPath = draft?.path ?? null;
    if (parentPath) expandAncestors(parentPath);
    if (parentPath) expandedPaths.add(parentPath);
    fillDraft({ path: null, parent: parentPath, slug: '', name: '', description: '' });
    renderTree();
    slug.focus();
  }

  function renderDetails(): void {
    if (!draft) {
      syncSaveState();
      return;
    }
    const record = selectedRecord();
    const isNew = draft.path === null;
    const blocked = editBlockedReason(record);
    const isBusy = adminStore.state.committing || isLoading;
    const meta = record ? categoryMetaValue(record) : null;
    const proposedPath = isNew
      ? contentAdmin.buildCategoryPath(parent.value, slug.value)
      : draft.path;
    setText(
      'admin-cat-detail-title',
      isNew ? '新建分类' : meta?.name || categoryLabel(draft.path ?? ''),
    );
    setText('admin-cat-path', proposedPath ? metaPathOf(proposedPath) : '等待填写目录名');
    setHidden('admin-cat-parent-field', !isNew);
    setHidden('admin-cat-slug-field', !isNew);
    parent.disabled = !isNew || isBusy;
    slug.disabled = !isNew || isBusy;
    name.disabled = Boolean(blocked) || isBusy;
    description.disabled = Boolean(blocked) || isBusy;
    if (blocked) setError(blocked);
    if (save) save.disabled = Boolean(blocked) || isBusy || !hasLoaded;
    if (cancel) cancel.disabled = isBusy;
    syncSaveState();
    const status = byId('admin-cat-status');
    if (status) {
      const isStaged = record && adminStore.changeOf(metaPathOf(record.path));
      status.textContent = isDirty() ? '未暂存' : isStaged ? '待提交' : '';
      status.hidden = !status.textContent;
    }
    if (remove) {
      remove.hidden = isNew;
      const reason = record ? deleteBlockedReason(record, categories) : '分类已不存在';
      remove.disabled = Boolean(reason) || isBusy;
      remove.title = reason || '删除分类';
    }
    if (addChild) addChild.disabled = isBusy || !record;
    setHidden('admin-cat-add-child', isNew || !record);
    const viewPosts = byId<HTMLAnchorElement>('admin-cat-view-posts');
    if (viewPosts) {
      viewPosts.hidden = isNew;
      viewPosts.href = `/admin/posts/list/?category=${encodeURIComponent(draft.path ?? '')}`;
    }
    const children = categories.filter(
      (item) =>
        item.path.includes('/') && item.path.slice(0, item.path.lastIndexOf('/')) === draft?.path,
    );
    setHidden('admin-cat-children-section', isNew || children.length === 0);
    if (isNew) {
      const hasInvalidSlug = Boolean(slug.value.trim()) && proposedPath === null;
      const isDuplicate = categories.some((item) => item.path === proposedPath);
      slug.setAttribute('aria-invalid', String(hasInvalidSlug || isDuplicate));
      setText(
        'admin-cat-slug-hint',
        isDuplicate
          ? '此分类已存在，请直接编辑已有分类。'
          : hasInvalidSlug
            ? '只能使用小写字母、数字与连字符，且只填写当前层级。'
            : '仅填写当前层级的小写英文目录名。',
      );
      return;
    }
    const childrenList = byId<HTMLUListElement>('admin-cat-children');
    if (!childrenList) return;
    childrenList.replaceChildren();
    if (children.length === 0) {
      const item = document.createElement('li');
      item.className = 'category-admin-no-children';
      item.textContent = '暂无子分类';
      childrenList.append(item);
    }
    for (const child of children) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'category-admin-child';
      button.dataset.categoryOpen = child.path;
      button.title = child.path;
      const label = document.createElement('span');
      label.textContent = categoryMetaValue(child).name || categoryLabel(child.path);
      button.append(label);
      item.append(button);
      childrenList.append(item);
    }
  }

  function syncSelection(): void {
    const selection = getCategorySelectionState(selectedPaths, visibleSelectablePaths);
    for (const checkbox of list.querySelectorAll<HTMLInputElement>('[data-category-select]')) {
      checkbox.checked = selectedPaths.has(checkbox.dataset.categorySelect ?? '');
    }
    if (selectAll) {
      selectAll.checked = selection.isAllVisibleSelected;
      selectAll.indeterminate = selection.isPartiallyVisibleSelected;
      selectAll.disabled = visibleSelectablePaths.length === 0 || adminStore.state.committing;
    }
    const hiddenCount = selection.selectedCount - selection.selectedVisibleCount;
    setText(
      'admin-cats-selected-count',
      `已选 ${selection.selectedCount} 个${hiddenCount > 0 ? `（筛选外 ${hiddenCount} 个）` : ''}`,
    );
    if (bulkDelete) bulkDelete.disabled = selectedPaths.size === 0 || adminStore.state.committing;
  }

  function renderTreeSkeleton(): void {
    visibleSelectablePaths = [];
    list.replaceChildren(...treeSkeleton.map((item) => item.cloneNode(true)));
  }

  function renderTree(): void {
    if (isLoading) {
      renderTreeSkeleton();
      return;
    }
    const query = filter.value.trim();
    const visibleTree = filterCategoryTree(tree, query);
    visibleSelectablePaths = [];
    list.replaceChildren();
    function append(nodes: CategoryTreeNode[], host: HTMLUListElement, depth: number): void {
      for (const node of nodes) {
        const item = document.createElement('li');
        const row = document.createElement('div');
        item.setAttribute('role', 'treeitem');
        item.setAttribute('aria-selected', String(draft?.path === node.path));
        item.setAttribute('aria-level', String(depth + 1));
        row.className = 'category-admin-tree-row';
        row.classList.toggle('is-current', draft?.path === node.path);
        if (isSelectionMode) {
          const checkbox = document.createElement('input');
          const reason = deleteBlockedReason(node.record, categories);
          checkbox.type = 'checkbox';
          checkbox.dataset.categorySelect = node.path;
          checkbox.setAttribute('data-no-dirty', '');
          checkbox.setAttribute('aria-label', `选择分类 ${node.name}，路径 ${node.path}`);
          checkbox.disabled = Boolean(reason) || adminStore.state.committing;
          checkbox.title = reason || `选择 ${node.name}`;
          if (!reason) visibleSelectablePaths.push(node.path);
          row.append(checkbox);
        }
        const isExpanded = Boolean(query) || expandedPaths.has(node.path);
        if (node.children.length > 0) {
          item.setAttribute('aria-expanded', String(isExpanded));
          const toggle = document.createElement('button');
          toggle.type = 'button';
          toggle.className = 'category-admin-tree-toggle';
          toggle.dataset.categoryToggle = node.path;
          toggle.setAttribute('aria-label', `${isExpanded ? '收起' : '展开'} ${node.name}`);
          toggle.setAttribute('aria-expanded', String(isExpanded));
          toggle.title = `${isExpanded ? '收起' : '展开'} ${node.name}`;
          row.append(toggle);
        } else {
          const spacer = document.createElement('span');
          spacer.className = 'category-admin-tree-spacer';
          row.append(spacer);
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'category-admin-tree-link';
        button.dataset.categoryOpen = node.path;
        button.title = node.path;
        const label = document.createElement('span');
        label.className = 'category-admin-tree-label';
        label.textContent = node.name;
        const count = document.createElement('span');
        const countDisplay = categoryCountDisplay(node.record);
        count.className = 'category-admin-tree-count';
        count.textContent = countDisplay.label;
        count.title = countDisplay.description;
        count.setAttribute('aria-label', countDisplay.description);
        button.append(label, count);
        if (adminStore.changeOf(metaPathOf(node.path))) {
          const staged = document.createElement('span');
          staged.className = 'category-admin-tree-staged';
          staged.textContent = '草稿';
          button.append(staged);
        }
        row.append(button);
        item.append(row);
        if (node.children.length > 0 && isExpanded) {
          const group = document.createElement('ul');
          group.setAttribute('role', 'group');
          append(node.children, group, depth + 1);
          item.append(group);
        }
        host.append(item);
      }
    }
    append(visibleTree, list, 0);
    const matchCount = countCategoryMatches(categories, query);
    setText(
      'admin-cats-count',
      hasLoadError
        ? '分类加载失败'
        : query
          ? `${matchCount} / ${categories.length} 个分类`
          : `${categories.length} 个分类`,
    );
    setHidden('admin-cats-bulk', !isSelectionMode);
    multiselect?.setAttribute('aria-pressed', String(isSelectionMode));
    setText('admin-cats-multiselect-label', isSelectionMode ? '退出多选' : '多选');
    if (visibleTree.length === 0) {
      const item = document.createElement('li');
      item.className = 'category-admin-tree-empty';
      item.textContent = hasLoadError ? '加载失败，请重试' : query ? '没有匹配的分类' : '暂无分类';
      list.append(item);
      if (hasLoadError) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn category-admin-retry';
        retry.dataset.categoryRetry = '';
        retry.textContent = '重试';
        item.append(retry);
      }
    }
    if (multiselect) multiselect.disabled = !hasLoaded || adminStore.state.committing;
    if (add) add.disabled = !hasLoaded || adminStore.state.committing;
    syncSelection();
  }

  function refresh(): void {
    categories = buildCategoryRecords(
      remotePosts,
      remoteMetaPaths,
      remoteSources,
      remoteFailures,
      adminStore.state.changes,
    );
    tree = buildCategoryTree(categories);
    if (draft?.path && !isDirty()) {
      const record = selectedRecord();
      if (record) {
        const meta = categoryMetaValue(record);
        fillDraft({
          path: record.path,
          parent: '',
          slug: '',
          name: meta.name,
          description: meta.description,
        });
      } else fillDraft(null);
    }
    if (!draft && categories.length > 0) {
      const requested = new URLSearchParams(window.location.search).get('category');
      void openCategory(
        categories.some((record) => record.path === requested) ? requested! : tree[0].path,
        false,
      );
    }
    renderTree();
    renderDetails();
  }

  function onFormInput(): void {
    if (!draft) return;
    setError('');
    renderDetails();
  }

  function onSubmit(event: SubmitEvent): void {
    event.preventDefault();
    if (!draft || !hasLoaded || isLoading || adminStore.state.committing) return;
    const next = readDraft();
    if (!next) return;
    const record = selectedRecord();
    const blocked = editBlockedReason(record);
    if (blocked) return setError(blocked);
    const path = next.path ?? contentAdmin.buildCategoryPath(next.parent, next.slug);
    if (!path) return setError('目录名只能使用小写字母、数字与连字符。');
    if (
      next.path === null &&
      next.parent &&
      !categories.some((item) => item.path === next.parent)
    ) {
      return setError('上级分类已不存在，请重新选择。');
    }
    if (next.path === null && categories.some((item) => item.path === path)) {
      return setError('这个分类已经存在，请直接编辑。');
    }
    if (record && record.source !== baselineSource) {
      return setError('该分类的待提交内容已在别处变更，请先取消当前编辑并重新载入。');
    }
    const existingChange = adminStore.changeOf(metaPathOf(path));
    const source =
      record?.source ?? existingChange?.original ?? remoteSources.get(metaPathOf(path)) ?? null;
    const original = record
      ? record.original
      : existingChange
        ? existingChange.original
        : (remoteSources.get(metaPathOf(path)) ?? null);
    if (remoteFailures.has(metaPathOf(path)) && !existingChange) {
      return setError('此路径的原始元数据读取失败，不能覆盖。');
    }
    const content = contentAdmin.serializeCategoryMeta(source, next.name, next.description);
    if (content === null) return setError('分类元数据无效，无法安全保存。');
    if (record && content === record.source) {
      fillDraft({ ...next, path, parent: '', slug: '' });
      toast('没有需要保存的改动');
      return;
    }
    isMutating = true;
    try {
      adminStore.stage(metaPathOf(path), content, original);
    } finally {
      isMutating = false;
    }
    draft = null;
    returnPath = null;
    expandAncestors(path);
    refresh();
    void openCategory(path, false);
    toast('分类已加入待提交改动');
  }

  function closeDelete(): void {
    if (dialog?.open) dialog.close();
    pendingDelete = [];
  }

  function deletionReasons(): string[] {
    return pendingDelete.flatMap((path) => {
      const record = categories.find((item) => item.path === path);
      const reason = record ? deleteBlockedReason(record, categories) : '分类已不存在。';
      return reason ? [`${path}：${reason}`] : [];
    });
  }

  function syncDeleteDialog(): void {
    const reasons = deletionReasons();
    setText(
      'admin-cat-delete-hint',
      reasons.join(' ') || '确认后将删除操作加入待提交改动。已有文章或子分类的目录不会被删除。',
    );
    if (deleteConfirm)
      deleteConfirm.disabled =
        reasons.length > 0 || pendingDelete.length === 0 || adminStore.state.committing;
  }

  async function openDelete(paths: string[]): Promise<void> {
    if (!dialog) return;
    if (isDirty() && !(await acceptDiscard())) return;
    if (isDirty()) {
      fillDraft(null);
      refresh();
    }
    pendingDelete = [...new Set(paths)];
    if (pendingDelete.length === 0) return;
    const deleteList = byId<HTMLUListElement>('admin-cat-delete-list');
    deleteList?.replaceChildren();
    for (const path of pendingDelete) {
      const item = document.createElement('li');
      item.textContent = metaPathOf(path);
      deleteList?.append(item);
    }
    setText('admin-cat-delete-summary', `将删除 ${pendingDelete.length} 个分类的元数据文件：`);
    syncDeleteDialog();
    if (!dialog.open) dialog.showModal();
  }

  function confirmDelete(): void {
    if (adminStore.state.committing || pendingDelete.length === 0) return;
    refresh();
    const reasons = deletionReasons();
    if (reasons.length > 0) return syncDeleteDialog();
    const paths = [...pendingDelete];
    isMutating = true;
    try {
      for (const path of paths) {
        const record = categories.find((item) => item.path === path);
        if (!record) continue;
        if (record.original === null) adminStore.unstage(metaPathOf(path));
        else adminStore.stage(metaPathOf(path), null, record.original);
      }
    } finally {
      isMutating = false;
    }
    closeDelete();
    selectedPaths.clear();
    fillDraft(null);
    refresh();
    toast(`已将 ${paths.length} 个分类加入待提交改动`);
  }

  async function cancelEditing(): Promise<void> {
    if (!(await acceptDiscard())) return;
    const path = draft?.path ?? returnPath;
    returnPath = null;
    if (path && categories.some((record) => record.path === path)) {
      await openCategory(path, false);
    } else {
      fillDraft(null);
      refresh();
    }
  }

  async function onClick(event: MouseEvent): Promise<void> {
    const raw = event.target as Node | null;
    const target = raw instanceof Element ? raw : raw?.parentElement;
    const open = target?.closest<HTMLElement>('[data-category-open]');
    if (open) {
      await openCategory(open.dataset.categoryOpen ?? '', true, true);
      return;
    }
    const toggle = target?.closest<HTMLElement>('[data-category-toggle]');
    if (toggle) {
      const path = toggle.dataset.categoryToggle ?? '';
      if (expandedPaths.has(path)) expandedPaths.delete(path);
      else expandedPaths.add(path);
      renderTree();
      list
        .querySelector<HTMLButtonElement>(`[data-category-toggle="${CSS.escape(path)}"]`)
        ?.focus();
    }
    if (target?.closest('[data-category-retry]')) void load();
  }

  function onSelection(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.dataset.categorySelect || target.disabled)
      return;
    const path = target.dataset.categorySelect;
    if (target.checked) selectedPaths.add(path);
    else selectedPaths.delete(path);
    syncSelection();
  }

  function reset(): void {
    loadRevision++;
    hasLoaded = false;
    isLoading = false;
    hasLoadError = false;
    shell.removeAttribute('aria-busy');
    remotePosts = new Set();
    remoteMetaPaths = new Set();
    remoteSources = new Map();
    remoteFailures = new Set();
    categories = [];
    tree = [];
    expandedPaths.clear();
    selectedPaths.clear();
    returnPath = null;
    closeDelete();
    fillDraft(null);
    renderTree();
  }

  async function load(): Promise<void> {
    const revision = ++loadRevision;
    const config = adminStore.state.config;
    const key = workspaceKey;
    const isCurrent = (): boolean =>
      !isDisposed &&
      root.isConnected &&
      revision === loadRevision &&
      adminStore.state.connected &&
      workspaceKey === key;
    isLoading = true;
    shell.setAttribute('aria-busy', 'true');
    hasLoadError = false;
    setText('admin-cats-count', '加载中…');
    if (add) add.disabled = true;
    if (multiselect) multiselect.disabled = true;
    renderDetails();
    renderTree();
    try {
      const [posts, metadata] = await Promise.all([
        listPostFiles(config.branch),
        listCategoryMeta(config.branch),
      ]);
      if (!isCurrent()) return;
      const sources = new Map<string, string | null>();
      const failures = new Set<string>();
      await mapWithConcurrency([...metadata], CONTENT_READ_CONCURRENCY, async ([path, entry]) => {
        if (!isCurrent()) return;
        try {
          const file = await getFileTextOrNull(path, config.branch, entry.sha);
          if (!file) failures.add(path);
          else sources.set(path, file.text);
        } catch (err) {
          failures.add(path);
          if (isCurrent()) console.error('[admin-categories] 分类元数据读取失败', path, err);
        }
      });
      if (!isCurrent()) return;
      remotePosts = new Set(posts.map((post) => post.path));
      remoteMetaPaths = new Set(metadata.keys());
      remoteSources = sources;
      remoteFailures = failures;
      hasLoaded = true;
    } catch (err) {
      if (!isCurrent()) return;
      hasLoadError = true;
      console.error('[admin-categories] 分类列表加载失败', err);
      toast(formatError(err), 'error');
    } finally {
      if (isCurrent()) {
        isLoading = false;
        shell.removeAttribute('aria-busy');
        refresh();
        renderRateLimit();
      }
    }
  }

  root.addEventListener(
    'click',
    (event) => {
      void onClick(event);
    },
    options,
  );
  list.addEventListener('change', onSelection, options);
  filter.addEventListener('input', renderTree, options);
  form.addEventListener('input', onFormInput, options);
  form.addEventListener('change', onFormInput, options);
  form.addEventListener('submit', onSubmit, options);
  add?.addEventListener(
    'click',
    () => {
      void openNewCategory();
    },
    options,
  );
  addChild?.addEventListener(
    'click',
    () => {
      void openNewCategory(draft?.path ?? '');
    },
    options,
  );
  cancel?.addEventListener(
    'click',
    () => {
      void cancelEditing();
    },
    options,
  );
  remove?.addEventListener(
    'click',
    () => {
      if (draft?.path) void openDelete([draft.path]);
    },
    options,
  );
  multiselect?.addEventListener(
    'click',
    () => {
      isSelectionMode = !isSelectionMode;
      selectedPaths.clear();
      renderTree();
    },
    options,
  );
  selectAll?.addEventListener(
    'change',
    () => {
      for (const path of visibleSelectablePaths) {
        if (selectAll.checked) selectedPaths.add(path);
        else selectedPaths.delete(path);
      }
      syncSelection();
    },
    options,
  );
  bulkDelete?.addEventListener(
    'click',
    () => {
      void openDelete([...selectedPaths]);
    },
    options,
  );
  deleteConfirm?.addEventListener('click', confirmDelete, options);
  deleteCancel?.addEventListener('click', closeDelete, options);
  deleteClose?.addEventListener('click', closeDelete, options);
  dialog?.addEventListener(
    'click',
    (event) => {
      if (event.target === dialog) closeDelete();
    },
    options,
  );
  dialog?.addEventListener(
    'close',
    () => {
      pendingDelete = [];
    },
    options,
  );

  const unregisterAdminSave = registerAdminSave(() => form.requestSubmit());
  fillDraft(null);
  const unsubscribe = adminStore.subscribe((state) => {
    if (isDisposed) return;
    if (!state.connected) {
      workspaceKey = '';
      head = null;
      reset();
      return;
    }
    const key = JSON.stringify([
      state.config.owner,
      state.config.repo,
      state.config.branch,
      state.config.token,
    ]);
    if (workspaceKey !== key) {
      workspaceKey = key;
      head = state.head;
      reset();
      void load();
      return;
    }
    const hasNewHead = head !== null && state.head !== head;
    head = state.head;
    if (hasNewHead) {
      void load();
      return;
    }
    if (isMutating || !hasLoaded || isLoading) return;
    refresh();
    if (dialog?.open) syncDeleteDialog();
  });

  return () => {
    isDisposed = true;
    loadRevision++;
    listeners.abort();
    unsubscribe();
    unregisterAdminSave();
    if (dialog?.open) dialog.close();
  };
}
