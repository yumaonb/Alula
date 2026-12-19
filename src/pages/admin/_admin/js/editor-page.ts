// editor-page.ts — 后台文章编辑页的分类、表单与草稿保存
// 用法：由 pages.ts 按 data-admin-page="editor" 分发：initEditorPage()

import { contentAdmin } from './content-admin';
import { renderMarkdownPreview } from './markdown-preview';
import { registerAdminSave, updateAdminSaveState } from './admin-save-bridge';
import {
  byId,
  CONTENT_READ_CONCURRENCY,
  mapWithConcurrency,
  POSTS_PREFIX,
  whenConnected,
  type Cleanup,
} from './content-pages-utils';
import { retakeBaseline } from './dirty-guard';
import { formatError, getFileTextOrNull, listCategoryMeta, listPostFiles } from './github';
import { createEditorMarkdownUi, type EditorMarkdownUi } from './editor-markdown-ui';
import { createEditorMedia } from './editor-media';
import { adminStore } from './store';
import { toast } from './toast';

interface EditorCategory {
  path: string;
  name: string;
  source: string | null;
  original: string | null;
  metaPath: string;
}

type EditorFormValue = string | boolean;

const EDITOR_REFRESH_DELAY_MS = 120;

export function createEditorRefreshQueue(
  refresh: () => void,
  delay = EDITOR_REFRESH_DELAY_MS,
  schedule: (callback: () => void, delay: number) => number = (callback, wait) =>
    window.setTimeout(callback, wait),
  cancel: (timer: number) => void = (timer) => window.clearTimeout(timer),
): { schedule(): void; cancel(): void } {
  let timer: number | null = null;
  return {
    schedule(): void {
      if (timer !== null) cancel(timer);
      timer = schedule(() => {
        timer = null;
        refresh();
      }, delay);
    },
    cancel(): void {
      if (timer !== null) cancel(timer);
      timer = null;
    },
  };
}

function todayIso(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function setFieldError(element: HTMLElement | null, message: string): void {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle('is-hidden', !message);
}

function validRequestedPath(value: string): string | null {
  if (!value.startsWith(POSTS_PREFIX) || !value.endsWith('.md') || value.includes('..'))
    return null;
  return value;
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

export function initEditorPage(): Cleanup {
  const cleanups: Cleanup[] = [];
  const stage = byId<HTMLElement>('admin-editor-stage');
  const heading = byId<HTMLElement>('admin-editor-heading');
  const settings = byId<HTMLElement>('admin-editor-settings');
  const settingsToggle = byId<HTMLButtonElement>('admin-editor-settings-toggle');
  const settingsBackdrop = byId<HTMLButtonElement>('admin-editor-settings-backdrop');
  const compactEditorQuery = window.matchMedia('(max-width: 1100px)');
  const saveState = byId<HTMLElement>('admin-editor-save-state');
  const pathDisplay = byId<HTMLElement>('admin-editor-path-display');
  const newFields = byId<HTMLElement>('admin-editor-new-fields');
  const categorySelect = byId<HTMLSelectElement>('admin-editor-category-select');
  const filename = byId<HTMLInputElement>('admin-editor-filename');
  const pathHint = byId<HTMLElement>('admin-editor-path-hint');
  const title = byId<HTMLInputElement>('admin-editor-title');
  const date = byId<HTMLInputElement>('admin-editor-date');
  const image = byId<HTMLInputElement>('admin-editor-image');
  const description = byId<HTMLTextAreaElement>('admin-editor-description');
  const tags = byId<HTMLInputElement>('admin-editor-tags');
  const pinned = byId<HTMLInputElement>('admin-editor-pinned');
  const hidden = byId<HTMLInputElement>('admin-editor-hidden');
  const body = byId<HTMLTextAreaElement>('admin-editor-body');
  const error = byId<HTMLElement>('admin-editor-error');
  const previewTitle = byId<HTMLElement>('admin-editor-preview-title');
  const previewMeta = byId<HTMLElement>('admin-editor-preview-meta');
  const previewDescription = byId<HTMLElement>('admin-editor-preview-description');
  const previewBody = byId<HTMLElement>('admin-editor-preview-body');
  const saveButton = byId<HTMLButtonElement>('admin-editor-save');
  const deleteButton = byId<HTMLButtonElement>('admin-editor-delete');

  const search = new URLSearchParams(window.location.search);
  const requestedPath = validRequestedPath(search.get('path')?.trim() ?? '');
  const hasInvalidRequestedPath = Boolean(search.get('path')?.trim()) && requestedPath === null;
  let currentPath = requestedPath ?? '';
  let original: string | null = null;
  let savedValues: EditorFormValue[] = [];
  let isDirty = false;
  let shouldRefreshMedia = false;
  let previewMarkdown: string | null = null;
  let previewSources = new Map<string, string>();
  let areMediaActionsBlocked = false;
  let isReady = false;
  let isLoading = false;
  let isSaving = false;
  let isCategoryLoading = false;
  let isStagedDeletion = false;
  let isDisposed = false;
  let loadRequestId = 0;
  let categoryRequestId = 0;
  let saveRequestId = 0;
  let hasLoadedCategories = false;
  let categories: EditorCategory[] = [];
  let remotePostPaths = new Set<string>();
  let remoteMetaSources = new Map<string, string | null>();
  let markdownUi: EditorMarkdownUi | null = null;
  let media: ReturnType<typeof createEditorMedia> | null = null;

  function setSettingsOpen(isOpen: boolean): void {
    if (settings) settings.hidden = !isOpen;
    if (settingsBackdrop) settingsBackdrop.hidden = !isOpen || !compactEditorQuery.matches;
    settingsToggle?.setAttribute('aria-expanded', String(isOpen));
    stage?.classList.toggle('has-settings', isOpen);
  }

  function onSettingsClick(): void {
    setSettingsOpen(settings?.hidden ?? true);
  }

  function onSettingsEscape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || settings?.hidden) return;
    setSettingsOpen(false);
    settingsToggle?.focus();
  }

  function onSettingsBackdropClick(): void {
    setSettingsOpen(false);
  }

  function onCompactChange(): void {
    setSettingsOpen(!compactEditorQuery.matches);
  }

  function categoryMetaValue(record: EditorCategory): { name: string; isValid: boolean } {
    const parsed = contentAdmin.parseCategoryMeta(record.source);
    return {
      name: typeof parsed.data.name === 'string' ? parsed.data.name : '',
      isValid: parsed.isValid,
    };
  }

  function effectivePostPaths(): Set<string> {
    const paths = new Set(remotePostPaths);
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('.md')) continue;
      if (change.content === null) paths.delete(change.path);
      else paths.add(change.path);
    }
    return paths;
  }

  function rebuildCategories(): void {
    const postDirectories = [...effectivePostPaths()]
      .map((path) => contentAdmin.categoryPathOf(path))
      .filter(Boolean);
    const categoryPaths = new Set(contentAdmin.categoryPathsOf(postDirectories));
    for (const [metaPath] of remoteMetaSources) {
      if (adminStore.changeOf(metaPath)?.content === null) continue;
      const categoryPath = categoryPathFromMetaPath(metaPath);
      if (categoryPath) categoryPaths.add(categoryPath);
    }
    for (const change of adminStore.state.changes) {
      if (!change.path.startsWith(POSTS_PREFIX) || !change.path.endsWith('/index.json')) continue;
      if (change.content === null) continue;
      const categoryPath = categoryPathFromMetaPath(change.path);
      if (categoryPath) categoryPaths.add(categoryPath);
    }
    categories = [...categoryPaths]
      .sort((left, right) => left.localeCompare(right))
      .map((path) => {
        const metaPath = metaPathOf(path);
        const staged = adminStore.changeOf(metaPath);
        const remoteSource = remoteMetaSources.get(metaPath) ?? null;
        const source = staged ? staged.content : remoteSource;
        return {
          path,
          name: categoryMetaValue({
            path,
            name: '',
            source,
            original: staged?.original ?? remoteSource,
            metaPath,
          }).name,
          source,
          original: staged?.original ?? remoteSource,
          metaPath,
        };
      });
  }

  function categoryNames(): Map<string, string> {
    return new Map(categories.map((record) => [record.path, record.name] as const));
  }

  function renderCategoryOptions(preferredValue?: string): void {
    if (!categorySelect) return;
    const selectedValue = preferredValue ?? categorySelect.value;
    categorySelect.textContent = '';
    const rootOption = document.createElement('option');
    rootOption.value = '';
    rootOption.textContent = '根目录（无分类）';
    categorySelect.appendChild(rootOption);
    const tree = contentAdmin.buildCategoryTree(
      categories.map((record) => record.path),
      categoryNames(),
    );
    const appendOptions = (nodes: typeof tree, depth: number): void => {
      for (const node of nodes) {
        const option = document.createElement('option');
        option.value = node.path;
        option.textContent = `${'\u00A0\u00A0'.repeat(depth)}${node.name}`;
        categorySelect.appendChild(option);
        appendOptions(node.children, depth + 1);
      }
    };
    appendOptions(tree, 0);
    if (selectedValue && !categories.some((record) => record.path === selectedValue)) {
      const option = document.createElement('option');
      option.value = selectedValue;
      option.textContent = categoryLabel(selectedValue);
      categorySelect.appendChild(option);
    }
    categorySelect.value = selectedValue;
  }

  function currentTargetPath(): string | null {
    if (currentPath) return currentPath;
    return contentAdmin.buildPostPath(categorySelect?.value ?? '', filename?.value ?? '');
  }

  function renderPreview(): void {
    if (isDisposed) return;
    const previewTitleText =
      title?.value.trim() ||
      (currentPath ? contentAdmin.fileStem(currentPath) : '') ||
      '未命名文章';
    if (previewTitle) previewTitle.textContent = previewTitleText;
    if (previewMeta) {
      const categoryValue = currentPath
        ? contentAdmin.categoryPathOf(currentPath)
        : categorySelect?.value.trim() || '根目录';
      previewMeta.textContent = [
        date?.value || '',
        categoryValue || '根目录',
        ...contentAdmin.parseTagsInput(tags?.value ?? ''),
      ]
        .filter(Boolean)
        .join(' · ');
    }
    if (previewDescription) {
      previewDescription.textContent = description?.value.trim() ?? '';
      previewDescription.classList.toggle('is-hidden', !description?.value.trim());
    }
    if (previewBody) {
      const markdown = body?.value ?? '';
      const sources = media?.previewSources() ?? new Map<string, string>();
      const haveSourcesChanged =
        sources.size !== previewSources.size ||
        [...sources].some(([path, source]) => previewSources.get(path) !== source);
      if (markdown !== previewMarkdown || haveSourcesChanged) {
        previewMarkdown = markdown;
        previewSources = sources;
        previewBody.innerHTML = markdown.trim()
          ? renderMarkdownPreview(markdown, sources)
          : '<p class="content-preview-empty">正文为空</p>';
      }
    }
    markdownUi?.syncCurrentLine();
  }

  function formValues(): EditorFormValue[] {
    return [
      categorySelect?.value ?? '',
      filename?.value ?? '',
      title?.value ?? '',
      date?.value ?? '',
      image?.value ?? '',
      description?.value ?? '',
      tags?.value ?? '',
      pinned?.checked ?? false,
      hidden?.checked ?? false,
      body?.value ?? '',
      ...(media?.signature() ?? []).flatMap(({ repoPath, base64 }) => [repoPath, base64]),
    ];
  }

  function hasUnsavedChanges(): boolean {
    const values = formValues();
    return (
      values.length !== savedValues.length ||
      values.some((value, index) => value !== savedValues[index])
    );
  }

  function takeSavedSignature(): void {
    savedValues = formValues();
    isDirty = false;
  }

  function syncActionState(recheckDirty = true): void {
    const busy =
      isLoading ||
      isSaving ||
      !isReady ||
      adminStore.state.committing ||
      Boolean(media?.isUploading);
    updateAdminSaveState({ disabled: busy });
    if (saveButton) {
      saveButton.disabled = busy;
      saveButton.setAttribute('aria-busy', String(isSaving || Boolean(media?.isUploading)));
    }
    if (deleteButton) {
      deleteButton.disabled = busy || !currentPath || isStagedDeletion;
      deleteButton.title = isStagedDeletion ? '这篇文章已经暂存删除' : '';
    }
    if (categorySelect) {
      categorySelect.disabled =
        Boolean(currentPath) || busy || isCategoryLoading || !adminStore.state.connected;
    }
    if (categorySelect) {
      categorySelect.title = currentPath ? '分类由文章路径决定' : '';
    }
    if (recheckDirty) isDirty = isReady && hasUnsavedChanges();
    const isStaged = Boolean(currentPath && adminStore.changeOf(currentPath));
    if (saveState) {
      saveState.textContent =
        isSaving || media?.isUploading
          ? '正在保存…'
          : isDirty
            ? '未保存'
            : isStaged
              ? '已存入待提交队列'
              : currentPath
                ? '已保存'
                : '尚未保存';
      saveState.classList.toggle('is-dirty', isDirty);
      saveState.classList.toggle('is-staged', !isDirty && isStaged);
    }
    saveButton?.classList.toggle('is-dirty', isDirty);
    const content = stage?.querySelector<HTMLElement>('.content-editor-content');
    if (content) content.inert = isSaving;
    const nextMediaActionsBlocked = Boolean(body?.readOnly || adminStore.state.committing);
    if (nextMediaActionsBlocked !== areMediaActionsBlocked) {
      areMediaActionsBlocked = nextMediaActionsBlocked;
      media?.render();
    }
  }

  function setEditorLoading(loading: boolean): void {
    isLoading = loading;
    stage?.classList.toggle('is-loading', loading);
    stage?.setAttribute('aria-busy', String(loading));
    syncActionState();
  }

  function clearFieldInvalidState(): void {
    for (const field of [categorySelect, filename, title, date, image])
      field?.removeAttribute('aria-invalid');
    setFieldError(error, '');
  }

  function markInvalid(field: HTMLElement | null): void {
    field?.setAttribute('aria-invalid', 'true');
  }

  function syncNewPathState(): void {
    media?.syncTarget();
    if (currentPath || !pathHint) return;
    const categoryValue = categorySelect?.value.trim() ?? '';
    const filenameValue = filename?.value.trim() ?? '';
    categorySelect?.removeAttribute('aria-invalid');
    filename?.removeAttribute('aria-invalid');
    pathHint.classList.remove('is-invalid');
    if (categoryValue && contentAdmin.normalizeCategoryPath(categoryValue) === null) {
      categorySelect?.setAttribute('aria-invalid', 'true');
      pathHint.classList.add('is-invalid');
      pathHint.textContent = '分类路径每级仅支持小写字母、数字与连字符。';
      if (pathDisplay) pathDisplay.textContent = '路径格式不正确';
      return;
    }
    if (!filenameValue) {
      pathHint.textContent = '文件名仅支持小写字母、数字与连字符，末尾会自动补 .md。';
      if (pathDisplay) pathDisplay.textContent = '尚未命名';
      return;
    }
    if (contentAdmin.normalizePostFileName(filenameValue) === null) {
      filename?.setAttribute('aria-invalid', 'true');
      pathHint.classList.add('is-invalid');
      pathHint.textContent = '文件名仅支持小写字母、数字与连字符，不能包含目录。';
      if (pathDisplay) pathDisplay.textContent = '路径格式不正确';
      return;
    }
    const target = contentAdmin.buildPostPath(categoryValue, filenameValue);
    if (!target) {
      pathHint.classList.add('is-invalid');
      pathHint.textContent = '分类或文件名格式不正确。';
      if (pathDisplay) pathDisplay.textContent = '路径格式不正确';
      return;
    }
    pathHint.textContent = '';
    if (pathDisplay) pathDisplay.textContent = target;
  }

  function renderPathDisplay(): void {
    if (currentPath) {
      if (pathDisplay) pathDisplay.textContent = currentPath;
      if (categorySelect) categorySelect.value = contentAdmin.categoryPathOf(currentPath);
      newFields?.classList.add('is-hidden');
      pathHint?.classList.add('is-hidden');
      syncActionState();
      return;
    }
    newFields?.classList.remove('is-hidden');
    pathHint?.classList.remove('is-hidden');
    syncNewPathState();
    syncActionState();
  }

  function renderHeader(): void {
    if (heading) heading.textContent = currentPath ? '编辑文章' : '新建文章';
  }

  function applySource(source: string, fallbackTitle = ''): void {
    const parsed = contentAdmin.parseFrontmatter(source);
    if (title) title.value = parsed.title || fallbackTitle;
    if (date) date.value = parsed.date || todayIso();
    if (image) image.value = parsed.image;
    if (description) description.value = parsed.description;
    if (tags) tags.value = parsed.tags.join(', ');
    if (pinned) pinned.checked = parsed.pinned;
    if (hidden) hidden.checked = parsed.hidden;
    if (body) body.value = parsed.body.trimStart();
  }

  function renderAfterLoad(): void {
    renderHeader();
    renderPathDisplay();
    markdownUi?.setMode(window.matchMedia('(max-width: 1100px)').matches ? 'edit' : 'split');
    takeSavedSignature();
    retakeBaseline();
    syncActionState();
  }

  function resetForDisconnected(): void {
    cancelEditorRefresh();
    loadRequestId++;
    categoryRequestId++;
    saveRequestId++;
    isSaving = false;
    currentPath = '';
    original = null;
    isReady = false;
    isCategoryLoading = false;
    isStagedDeletion = false;
    hasLoadedCategories = false;
    categories = [];
    remotePostPaths = new Set();
    remoteMetaSources = new Map();
    media?.reset();
    setSettingsOpen(!compactEditorQuery.matches);
    setEditorLoading(false);
    if (heading) heading.textContent = '新建文章';
    if (pathDisplay) pathDisplay.textContent = '尚未连接';
    newFields?.classList.add('is-hidden');
    renderCategoryOptions('');
    setFieldError(error, '');
    syncActionState();
  }

  async function loadEditor(): Promise<void> {
    const requestId = ++loadRequestId;
    setEditorLoading(true);
    isReady = false;
    setFieldError(error, '');
    try {
      if (hasInvalidRequestedPath)
        throw new Error('文章路径必须位于 src/content/posts/ 并以 .md 结尾');
      if (!requestedPath) {
        currentPath = '';
        original = null;
        isStagedDeletion = false;
        applySource('', '');
        isReady = true;
        renderAfterLoad();
        return;
      }
      currentPath = requestedPath;
      const staged = adminStore.changeOf(requestedPath);
      let source = '';
      if (staged) {
        original = staged.original;
        isStagedDeletion = staged.content === null;
        source = staged.content ?? staged.original ?? '';
      } else {
        const remote = await getFileTextOrNull(requestedPath, adminStore.state.config.branch);
        if (!remote) throw new Error('文章不存在，可能已经被删除');
        original = remote.text;
        source = remote.text;
      }
      if (requestId !== loadRequestId || isDisposed) return;
      applySource(source, contentAdmin.fileStem(requestedPath));
      isReady = true;
      renderAfterLoad();
      if (isStagedDeletion) toast('这篇文章已暂存删除，修改并保存可以恢复');
    } catch (err) {
      if (requestId !== loadRequestId || isDisposed) return;
      isReady = false;
      isStagedDeletion = false;
      if (pathDisplay) pathDisplay.textContent = requestedPath || '路径无效';
      setFieldError(error, formatError(err));
      toast(formatError(err), 'error');
    } finally {
      if (requestId === loadRequestId && !isDisposed) {
        setEditorLoading(false);
        syncActionState();
      }
    }
  }

  async function loadCategories(): Promise<void> {
    const requestId = ++categoryRequestId;
    isCategoryLoading = true;
    syncActionState();
    try {
      const branch = adminStore.state.config.branch;
      const [postFiles, metaFiles] = await Promise.all([
        listPostFiles(branch),
        listCategoryMeta(branch),
      ]);
      const sources = new Map<string, string | null>();
      await mapWithConcurrency(
        [...metaFiles.keys()],
        CONTENT_READ_CONCURRENCY,
        async (path): Promise<void> => {
          try {
            sources.set(
              path,
              (await getFileTextOrNull(path, branch, metaFiles.get(path)?.sha))?.text ?? null,
            );
          } catch {
            sources.set(path, null);
          }
        },
      );
      if (requestId !== categoryRequestId || isDisposed) return;
      remotePostPaths = new Set(postFiles.map((file) => file.path));
      remoteMetaSources = new Map(
        [...metaFiles.keys()].map((path) => [path, sources.get(path) ?? null]),
      );
      rebuildCategories();
      hasLoadedCategories = true;
      renderCategoryOptions(
        currentPath ? contentAdmin.categoryPathOf(currentPath) : (categorySelect?.value ?? ''),
      );
    } catch (err) {
      if (requestId !== categoryRequestId || isDisposed) return;
      hasLoadedCategories = false;
      categories = [];
      remotePostPaths = new Set();
      remoteMetaSources = new Map();
      renderCategoryOptions('');
      toast(`分类加载失败：${formatError(err)}`, 'error');
    } finally {
      if (requestId === categoryRequestId && !isDisposed) {
        isCategoryLoading = false;
        syncActionState();
      }
    }
  }

  function normalizeTagsField(): void {
    if (!tags) return;
    const formatted = contentAdmin.formatTagsInput(tags.value);
    if (formatted === tags.value) return;
    tags.value = formatted;
    onEditorInput();
  }

  function validateForm(): string | null {
    clearFieldInvalidState();
    let firstInvalid: HTMLElement | null = null;
    const target = currentTargetPath();
    if (!currentPath && !target) {
      markInvalid(filename);
      firstInvalid = filename;
      setFieldError(error, '请填写合法的分类路径与文件名。');
    }
    if (!title?.value.trim()) {
      markInvalid(title);
      firstInvalid ??= title;
      setFieldError(error, '请填写文章标题。');
    }
    if (!date?.value || !/^\d{4}-\d{2}-\d{2}$/.test(date.value)) {
      markInvalid(date);
      firstInvalid ??= date;
      setFieldError(error, '请填写有效日期，格式为 YYYY-MM-DD。');
    }
    if (firstInvalid) {
      if (settings?.contains(firstInvalid)) setSettingsOpen(true);
      firstInvalid.focus();
      return null;
    }
    return target;
  }

  async function save(): Promise<void> {
    if (isLoading || isSaving || !isReady) {
      toast('文章还没加载完，稍等', 'error');
      return;
    }
    if (media?.isUploading) {
      toast('图片仍在读取，完成后再保存草稿', 'error');
      return;
    }
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存新改动', 'error');
      return;
    }
    normalizeTagsField();
    const target = validateForm();
    if (!target) return;
    if (!isStagedDeletion && !hasUnsavedChanges()) {
      toast('没有检测到改动，不用保存');
      return;
    }
    isSaving = true;
    const requestId = ++saveRequestId;
    syncActionState();
    let nextOriginal = original;
    try {
      if (!currentPath) {
        const [remote, staged] = await Promise.all([
          getFileTextOrNull(target, adminStore.state.config.branch),
          Promise.resolve(adminStore.changeOf(target)),
        ]);
        if (isDisposed || requestId !== saveRequestId || !adminStore.state.connected) return;
        if (remote || (staged && staged.content !== null)) {
          markInvalid(filename);
          setSettingsOpen(true);
          filename?.focus();
          setFieldError(error, '目标路径已存在，请换一个文件名。');
          toast('目标路径已存在，请换一个文件名', 'error');
          return;
        }
        nextOriginal = null;
      } else {
        nextOriginal = adminStore.changeOf(currentPath)?.original ?? original;
      }
      const content = contentAdmin.serializePostMarkdown({
        title: title?.value ?? '',
        date: date?.value ?? '',
        description: description?.value ?? '',
        image: image?.value ?? '',
        tags: contentAdmin.parseTagsInput(tags?.value ?? ''),
        pinned: pinned?.checked ?? false,
        hidden: hidden?.checked ?? false,
        body: body?.value ?? '',
      });
      adminStore.stage(target, content, nextOriginal);
      const imageCount = media?.stage() ?? 0;
      currentPath = target;
      original = nextOriginal;
      isStagedDeletion = false;
      renderHeader();
      renderPathDisplay();
      takeSavedSignature();
      retakeBaseline();
      setSettingsOpen(!compactEditorQuery.matches);
      void media?.load();
      if (isDisposed || requestId !== saveRequestId) return;
      const stagedNow = adminStore.changeOf(target);
      if (stagedNow || imageCount > 0) {
        toast(
          imageCount > 0
            ? `草稿已保存，${imageCount} 张图片也已加入待提交队列`
            : '草稿已保存到待提交队列',
        );
      } else {
        toast('内容与仓库原文一致，待提交改动已清除');
      }
    } catch (err) {
      if (isDisposed) return;
      setFieldError(error, formatError(err));
      toast(formatError(err), 'error');
    } finally {
      if (requestId === saveRequestId) {
        isSaving = false;
        if (!isDisposed) syncActionState();
      }
    }
  }

  cleanups.push(registerAdminSave(() => void save()));

  function deleteArticle(): void {
    if (!isReady || isLoading || !currentPath) return;
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存删除', 'error');
      return;
    }
    const staged = adminStore.changeOf(currentPath);
    if (staged?.content === null) {
      adminStore.unstage(currentPath);
      isStagedDeletion = false;
      toast('删除已撤销');
    } else if (original === null) {
      if (staged) adminStore.unstage(currentPath);
      media?.unstagePending();
      media?.clearPending();
      if (categorySelect) categorySelect.value = contentAdmin.categoryPathOf(currentPath);
      if (filename) filename.value = contentAdmin.fileStem(currentPath);
      currentPath = '';
      isStagedDeletion = false;
      renderHeader();
      renderPathDisplay();
      savedValues = [];
      isDirty = false;
      retakeBaseline();
      toast('新增文章暂存已取消');
    } else {
      adminStore.stage(currentPath, null, original);
      media?.unstagePending();
      isStagedDeletion = true;
      toast('文章已暂存删除');
    }
    takeSavedSignature();
    retakeBaseline();
    syncActionState();
    void media?.load();
  }

  function refreshAfterEditorInput(): void {
    if (isDisposed || !isReady) return;
    if (shouldRefreshMedia) void media?.load();
    shouldRefreshMedia = false;
    if (markdownUi?.mode !== 'edit') renderPreview();
    else markdownUi?.syncCurrentLine();
    syncActionState();
  }

  const editorRefreshQueue = createEditorRefreshQueue(refreshAfterEditorInput);

  function cancelEditorRefresh(): void {
    editorRefreshQueue.cancel();
    shouldRefreshMedia = false;
  }

  function onEditorInput(event?: Event): void {
    if (isDisposed) return;
    shouldRefreshMedia ||= event?.currentTarget === body || event?.currentTarget === image;
    if (isReady) isDirty = true;
    editorRefreshQueue.schedule();
    syncActionState(false);
  }

  function onTagsBlur(): void {
    normalizeTagsField();
  }

  function onSaveClick(): void {
    void save();
  }

  function onDeleteClick(): void {
    deleteArticle();
  }

  function onStoreChange(): void {
    if (!adminStore.state.connected) {
      resetForDisconnected();
      return;
    }
    syncActionState();
    if (hasLoadedCategories) {
      rebuildCategories();
      renderCategoryOptions();
    }
  }

  markdownUi = createEditorMarkdownUi({
    onRenderPreview: () => {
      renderPreview();
      void media?.load();
    },
    onSave: () => void save(),
    canEdit: () => isReady && !isLoading && !isSaving && !adminStore.state.committing,
  });
  media = createEditorMedia({
    targetPath: currentTargetPath,
    isPreviewVisible: () => markdownUi?.mode !== 'edit',
    onChange: () => {
      if (isDisposed) return;
      if (markdownUi?.mode !== 'edit') renderPreview();
      syncActionState();
    },
    insertImage: (fileName) =>
      markdownUi?.executeCommand({
        type: 'image',
        alt:
          fileName
            .replace(/\.[^.]+$/, '')
            .replace(/[\[\]\r\n]+/g, ' ')
            .trim() || '图片',
        url: contentAdmin.imageMarkdownPath(fileName),
      }),
  });

  const pathInput = (event: Event): void => {
    syncNewPathState();
    onEditorInput(event);
  };

  categorySelect?.addEventListener('change', pathInput);
  filename?.addEventListener('input', pathInput);
  for (const field of [title, date, image, description, body])
    field?.addEventListener('input', onEditorInput);
  tags?.addEventListener('input', onEditorInput);
  tags?.addEventListener('blur', onTagsBlur);
  pinned?.addEventListener('change', onEditorInput);
  hidden?.addEventListener('change', onEditorInput);
  saveButton?.addEventListener('click', onSaveClick);
  deleteButton?.addEventListener('click', onDeleteClick);
  settingsToggle?.addEventListener('click', onSettingsClick);
  settingsBackdrop?.addEventListener('click', onSettingsBackdropClick);
  compactEditorQuery.addEventListener('change', onCompactChange);
  document.addEventListener('keydown', onSettingsEscape);
  onCompactChange();
  cleanups.push(() => {
    isDisposed = true;
    cancelEditorRefresh();
    categorySelect?.removeEventListener('change', pathInput);
    filename?.removeEventListener('input', pathInput);
    for (const field of [title, date, image, description, body])
      field?.removeEventListener('input', onEditorInput);
    tags?.removeEventListener('input', onEditorInput);
    tags?.removeEventListener('blur', onTagsBlur);
    pinned?.removeEventListener('change', onEditorInput);
    hidden?.removeEventListener('change', onEditorInput);
    saveButton?.removeEventListener('click', onSaveClick);
    deleteButton?.removeEventListener('click', onDeleteClick);
    settingsToggle?.removeEventListener('click', onSettingsClick);
    settingsBackdrop?.removeEventListener('click', onSettingsBackdropClick);
    compactEditorQuery.removeEventListener('change', onCompactChange);
    document.removeEventListener('keydown', onSettingsEscape);
    loadRequestId++;
    categoryRequestId++;
    saveRequestId++;
    markdownUi?.cleanup();
    media?.cleanup();
  });

  cleanups.push(adminStore.subscribe(onStoreChange));
  cleanups.push(
    whenConnected(async () => Promise.all([loadEditor(), loadCategories()]).then(() => undefined)),
  );

  if (date && !date.value) date.value = todayIso();
  renderCategoryOptions();
  syncActionState();
  return () => cleanups.forEach((cleanup) => cleanup());
}
