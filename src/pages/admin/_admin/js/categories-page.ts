// categories-page.ts — 后台分类列表与新增、编辑、删除弹窗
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

  const addButton = byId<HTMLButtonElement>('admin-cat-add');
  const addDialog = byId<HTMLDialogElement>('admin-cat-add-dialog');
  const addForm = byId<HTMLFormElement>('admin-cat-add-form');
  const addPath = byId<HTMLInputElement>('admin-cat-add-path');
  const addPathHint = byId<HTMLElement>('admin-cat-add-path-hint');
  const addName = byId<HTMLInputElement>('admin-cat-add-name');
  const addDescription = byId<HTMLTextAreaElement>('admin-cat-add-description');
  const addCancel = byId<HTMLButtonElement>('admin-cat-add-cancel');
  const addClose = byId<HTMLButtonElement>('admin-cat-add-close');

  const editDialog = byId<HTMLDialogElement>('admin-cat-edit-dialog');
  const editForm = byId<HTMLFormElement>('admin-cat-edit-form');
  const editPath = byId<HTMLElement>('admin-cat-edit-path');
  const editSummary = byId<HTMLElement>('admin-cat-edit-summary');
  const editName = byId<HTMLInputElement>('admin-cat-edit-name');
  const editDescription = byId<HTMLTextAreaElement>('admin-cat-edit-description');
  const editError = byId<HTMLElement>('admin-cat-edit-error');
  const editSave = byId<HTMLButtonElement>('admin-cat-edit-save');
  const editCancel = byId<HTMLButtonElement>('admin-cat-edit-cancel');
  const editClose = byId<HTMLButtonElement>('admin-cat-edit-close');

  const deleteDialog = byId<HTMLDialogElement>('admin-cat-delete-dialog');
  const deleteName = byId<HTMLElement>('admin-cat-delete-name');
  const deletePath = byId<HTMLElement>('admin-cat-delete-path');
  const deleteHint = byId<HTMLElement>('admin-cat-delete-hint');
  const deleteConfirm = byId<HTMLButtonElement>('admin-cat-delete-confirm');
  const deleteCancel = byId<HTMLButtonElement>('admin-cat-delete-cancel');

  let postPaths = new Set<string>();
  let remoteMetaPaths = new Set<string>();
  let remoteMetaSources = new Map<string, string | null>();
  let remoteMetaFailures = new Set<string>();
  let categories: CategoryRecord[] = [];
  let editingPath = '';
  let deletingPath = '';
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

  function stateOf(record: CategoryRecord): { text: string; className: string } {
    const meta = categoryMetaValue(record);
    const staged = adminStore.changeOf(metaPathOf(record.path));
    if (record.loadFailed) return { text: '加载失败', className: 'badge is-error' };
    if (staged?.content === null) return { text: '已暂存删除', className: 'badge is-delete' };
    if (staged) return { text: '已暂存', className: 'badge is-staged' };
    if (record.metaExists && !meta.isValid)
      return { text: 'JSON 无效', className: 'badge is-error' };
    if (record.metaExists) return { text: '原文件', className: 'badge' };
    return { text: '待配置', className: 'badge is-dirty' };
  }

  function syncAddPathState(): void {
    if (!addPath || !addPathHint) return;
    const value = addPath.value.trim();
    if (!value) {
      addPath.removeAttribute('aria-invalid');
      addPathHint.classList.remove('is-invalid');
      addPathHint.textContent = '每级仅支持小写字母、数字与连字符，层级之间用 / 分隔。';
      return;
    }

    const normalized = contentAdmin.normalizeCategoryPath(value);
    if (!normalized) {
      addPath.setAttribute('aria-invalid', 'true');
      addPathHint.classList.add('is-invalid');
      addPathHint.textContent = '格式不正确：每级只能由小写字母、数字和连字符组成。';
      return;
    }
    if (categories.some((record) => record.path === normalized)) {
      addPath.setAttribute('aria-invalid', 'true');
      addPathHint.classList.add('is-invalid');
      addPathHint.textContent = `分类 ${normalized} 已存在，请直接编辑已有分类。`;
      return;
    }

    addPath.removeAttribute('aria-invalid');
    addPathHint.classList.remove('is-invalid');
    addPathHint.textContent = `将创建 ${metaPathOf(normalized)}。`;
  }

  function resetAddForm(): void {
    addForm?.reset();
    if (addPath) addPath.removeAttribute('aria-invalid');
    syncAddPathState();
    retakeBaseline();
  }

  function resetEditForm(): void {
    const record = categories.find((item) => item.path === editingPath);
    const meta = record ? categoryMetaValue(record) : { name: '', description: '' };
    if (editName) {
      editName.disabled = false;
      editName.value = meta.name;
    }
    if (editDescription) {
      editDescription.disabled = false;
      editDescription.value = meta.description;
    }
    setFieldError(editError, '');
    retakeBaseline();
  }

  function renderList(): void {
    if (!list || isLoading) return;
    const query = filter?.value.trim().toLocaleLowerCase() ?? '';
    const shown = query
      ? categories.filter((record) => {
          const meta = categoryMetaValue(record);
          return [record.path, meta.name, meta.description]
            .join('\n')
            .toLocaleLowerCase()
            .includes(query);
        })
      : categories;

    list.textContent = '';
    if (count) {
      count.textContent =
        shown.length === categories.length
          ? `${categories.length} 个分类`
          : `筛选命中 ${shown.length} / ${categories.length} 个`;
    }
    if (shown.length === 0) {
      const item = document.createElement('li');
      item.className = 'empty';
      item.textContent = loadFailed
        ? '分类列表加载失败'
        : categories.length === 0
          ? '还没有任何分类'
          : '没有匹配的分类';
      list.appendChild(item);
      return;
    }

    for (const record of shown) {
      const meta = categoryMetaValue(record);
      const state = stateOf(record);
      const row = document.createElement('li');
      row.className = 'content-category-row';

      const main = document.createElement('div');
      main.className = 'content-category-main';
      const titleLine = document.createElement('div');
      titleLine.className = 'content-category-title-line';
      const name = document.createElement('strong');
      name.className = 'content-category-name';
      name.textContent = meta.name || categoryLabel(record.path);
      titleLine.appendChild(name);
      const badge = document.createElement('span');
      badge.className = state.className;
      badge.textContent = state.text;
      titleLine.appendChild(badge);
      main.appendChild(titleLine);

      const path = document.createElement('span');
      path.className = 'content-category-path';
      path.textContent = record.path;
      main.appendChild(path);

      if (meta.description) {
        const description = document.createElement('p');
        description.className = 'content-category-description';
        description.textContent = meta.description;
        main.appendChild(description);
      }

      const side = document.createElement('div');
      side.className = 'content-category-side';
      const total = document.createElement('span');
      total.className = 'content-category-count';
      total.textContent = `${record.totalCount} 篇文章`;
      side.appendChild(total);
      if (record.directCount !== record.totalCount) {
        const direct = document.createElement('span');
        direct.className = 'content-category-count';
        direct.textContent = `本级 ${record.directCount} 篇`;
        side.appendChild(direct);
      }

      const actions = document.createElement('div');
      actions.className = 'content-row-actions';
      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.className = 'btn btn--sm';
      editButton.dataset.categoryEdit = record.path;
      editButton.disabled = record.loadFailed || adminStore.state.committing;
      editButton.textContent = '编辑';
      actions.appendChild(editButton);

      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'btn btn--sm btn--ghost content-danger-text';
      deleteButton.dataset.categoryDelete = record.path;
      deleteButton.disabled =
        record.loadFailed || state.text === '已暂存删除' || adminStore.state.committing;
      deleteButton.textContent = '删除';
      actions.appendChild(deleteButton);
      side.appendChild(actions);

      row.appendChild(main);
      row.appendChild(side);
      list.appendChild(row);
    }
  }

  function refreshCategories(): void {
    rebuildCategories();
    renderList();
    syncAddPathState();
  }

  function openAddDialog(): void {
    if (!addDialog) return;
    addForm?.reset();
    syncAddPathState();
    retakeBaseline();
    openDialog(addDialog);
    addPath?.focus();
  }

  function openEditDialog(path: string): void {
    const record = categories.find((item) => item.path === path);
    if (!record || !editDialog) return;

    editingPath = path;
    const meta = categoryMetaValue(record);
    const state = stateOf(record);
    if (editPath) editPath.textContent = metaPathOf(path);
    if (editSummary) {
      editSummary.textContent = `本级 ${record.directCount} 篇 · 含子分类 ${record.totalCount} 篇 · ${state.text}`;
    }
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

  function openDeleteDialog(path: string): void {
    const record = categories.find((item) => item.path === path);
    if (!record || !deleteDialog) return;
    deletingPath = path;
    const meta = categoryMetaValue(record);
    if (deleteName) deleteName.textContent = meta.name || categoryLabel(path);
    if (deletePath) deletePath.textContent = metaPathOf(path);

    const blockedReason = deleteBlockedReason(record);
    if (deleteHint) {
      deleteHint.textContent =
        blockedReason ||
        '确认后会暂存删除 index.json；分类目录会在提交且没有文章、子分类时随之消失。';
      deleteHint.classList.toggle('is-invalid', Boolean(blockedReason));
    }
    if (deleteConfirm) deleteConfirm.disabled = Boolean(blockedReason);
    openDialog(deleteDialog);
  }

  function stageAdd(): void {
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存新改动', 'error');
      return;
    }
    const normalized = contentAdmin.normalizeCategoryPath(addPath?.value ?? '');
    if (!normalized) {
      syncAddPathState();
      toast('分类路径格式不正确', 'error');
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
    const record = categories.find((item) => item.path === deletingPath);
    if (!record) {
      toast('分类记录不存在，请刷新后重试', 'error');
      return;
    }
    const blockedReason = deleteBlockedReason(record);
    if (blockedReason) {
      toast(blockedReason, 'error');
      return;
    }
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存删除', 'error');
      return;
    }

    const metaPath = metaPathOf(record.path);
    const staged = adminStore.changeOf(metaPath);
    if (record.original === null && staged?.content !== null) {
      adminStore.unstage(metaPath);
      toast('新增分类暂存已取消');
    } else {
      adminStore.stage(metaPath, null, record.original);
      toast('分类元数据已暂存删除');
    }
    closeDialog(deleteDialog);
    refreshCategories();
    retakeBaseline();
  }

  function onListClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const editButton = target.closest<HTMLElement>('[data-category-edit]');
    if (editButton) {
      openEditDialog(editButton.dataset.categoryEdit ?? '');
      return;
    }
    const deleteButton = target.closest<HTMLElement>('[data-category-delete]');
    if (deleteButton) openDeleteDialog(deleteButton.dataset.categoryDelete ?? '');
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
    deletingPath = '';
    retakeBaseline();
  }

  filter?.addEventListener('input', renderList);
  list?.addEventListener('click', onListClick);
  addButton?.addEventListener('click', openAddDialog);
  addPath?.addEventListener('input', syncAddPathState);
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
    filter?.removeEventListener('input', renderList);
    list?.removeEventListener('click', onListClick);
    addButton?.removeEventListener('click', openAddDialog);
    addPath?.removeEventListener('input', syncAddPathState);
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
      if (list) renderListSkeleton(list);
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
              remoteMetaSources.set(path, (await getFileTextOrNull(path, branch))?.text ?? null);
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

  syncAddPathState();
  return () => cleanups.forEach((fn) => fn());
}
