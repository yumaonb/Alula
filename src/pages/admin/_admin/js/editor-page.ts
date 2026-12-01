// editor-page.ts — 后台文章发布页的元信息表单、Markdown 编辑与预览
// 用法：由 pages.ts 按 data-admin-page="editor" 分发：initEditorPage()

import { contentAdmin } from './content-admin';
import { byId, POSTS_PREFIX, whenConnected, type Cleanup } from './content-pages-utils';
import { retakeBaseline } from './dirty-guard';
import { formatError, getFileTextOrNull } from './github';
import { adminStore } from './store';
import { toast } from './toast';

type EditorMode = 'edit' | 'preview';

function parseTagsInput(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,，\n]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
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
  if (!value.startsWith(POSTS_PREFIX) || !value.endsWith('.md') || value.includes('..')) {
    return null;
  }
  return value;
}

export function initEditorPage(): Cleanup {
  const cleanups: Cleanup[] = [];
  const stage = byId<HTMLElement>('admin-editor-stage');
  const heading = byId<HTMLElement>('admin-editor-heading');
  const subtitle = byId<HTMLElement>('admin-editor-subtitle');
  const modeEdit = byId<HTMLButtonElement>('admin-editor-mode-edit');
  const modePreview = byId<HTMLButtonElement>('admin-editor-mode-preview');
  const sourcePanel = byId<HTMLElement>('admin-editor-source-panel');
  const previewPanel = byId<HTMLElement>('admin-editor-preview-panel');
  const pathDisplay = byId<HTMLElement>('admin-editor-path-display');
  const newFields = byId<HTMLElement>('admin-editor-new-fields');
  const category = byId<HTMLInputElement>('admin-editor-category');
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

  const requestedPath = validRequestedPath(
    new URLSearchParams(window.location.search).get('path')?.trim() ?? '',
  );
  const hasInvalidRequestedPath =
    Boolean(new URLSearchParams(window.location.search).get('path')?.trim()) &&
    requestedPath === null;
  let currentPath = requestedPath ?? '';
  let original: string | null = null;
  let savedSignature = '';
  let mode: EditorMode = 'edit';
  let isReady = false;
  let isLoading = false;
  let isSaving = false;
  let isStagedDeletion = false;
  let loadRequestId = 0;

  function syncActionState(): void {
    const busy = isLoading || isSaving || !isReady || adminStore.state.committing;
    if (saveButton) saveButton.disabled = busy;
    if (deleteButton) {
      deleteButton.disabled = busy || !currentPath || isStagedDeletion;
      deleteButton.title = isStagedDeletion ? '这篇文章已经暂存删除' : '';
    }
  }

  function setEditorLoading(loading: boolean): void {
    isLoading = loading;
    stage?.classList.toggle('is-loading', loading);
    stage?.setAttribute('aria-busy', String(loading));
    syncActionState();
  }

  function clearFieldInvalidState(): void {
    for (const field of [category, filename, title, date, image]) {
      field?.removeAttribute('aria-invalid');
    }
    setFieldError(error, '');
  }

  function markInvalid(field: HTMLElement | null): void {
    field?.setAttribute('aria-invalid', 'true');
  }

  function setMode(nextMode: EditorMode): void {
    mode = nextMode;
    const isPreview = mode === 'preview';
    modeEdit?.classList.toggle('is-active', !isPreview);
    modePreview?.classList.toggle('is-active', isPreview);
    modeEdit?.setAttribute('aria-selected', String(!isPreview));
    modePreview?.setAttribute('aria-selected', String(isPreview));
    sourcePanel?.classList.toggle('is-hidden', isPreview);
    previewPanel?.classList.toggle('is-hidden', !isPreview);
    if (isPreview) renderPreview();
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

  function currentTargetPath(): string | null {
    if (currentPath) return currentPath;
    return contentAdmin.buildPostPath(category?.value ?? '', filename?.value ?? '');
  }

  function syncNewPathState(): void {
    if (currentPath || !pathHint) return;
    const categoryValue = category?.value.trim() ?? '';
    const filenameValue = filename?.value.trim() ?? '';
    category?.removeAttribute('aria-invalid');
    filename?.removeAttribute('aria-invalid');
    pathHint.classList.remove('is-invalid');

    if (categoryValue && contentAdmin.normalizeCategoryPath(categoryValue) === null) {
      category?.setAttribute('aria-invalid', 'true');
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
    pathHint.textContent = `将创建 ${target}`;
    if (pathDisplay) pathDisplay.textContent = target;
  }

  function renderPathDisplay(): void {
    if (currentPath) {
      if (pathDisplay) pathDisplay.textContent = currentPath;
      newFields?.classList.add('is-hidden');
      if (pathHint) pathHint.classList.add('is-hidden');
      return;
    }
    newFields?.classList.remove('is-hidden');
    if (pathHint) pathHint.classList.remove('is-hidden');
    syncNewPathState();
  }

  function renderHeader(): void {
    if (heading) heading.textContent = currentPath ? '编辑文章' : '新建文章';
    if (subtitle) {
      subtitle.textContent = currentPath
        ? currentPath.slice(POSTS_PREFIX.length)
        : '填写元信息并撰写正文';
    }
  }

  function renderPreview(): void {
    const previewTitleText =
      title?.value.trim() ||
      (currentPath ? contentAdmin.fileStem(currentPath) : '') ||
      '未命名文章';
    if (previewTitle) previewTitle.textContent = previewTitleText;

    if (previewMeta) {
      previewMeta.textContent = '';
      const categoryValue = currentPath
        ? contentAdmin.categoryPathOf(currentPath)
        : category?.value.trim() || '根目录';
      const items = [
        date?.value || '',
        categoryValue ? (currentPath ? categoryValue : categoryValue || '根目录') : '根目录',
        ...parseTagsInput(tags?.value ?? ''),
      ].filter(Boolean);
      previewMeta.textContent = items.join(' · ');
    }

    if (previewDescription) {
      previewDescription.textContent = description?.value.trim() ?? '';
      previewDescription.classList.toggle('is-hidden', !description?.value.trim());
    }
    if (previewBody) {
      const markdown = body?.value ?? '';
      if (markdown.trim()) {
        previewBody.innerHTML = contentAdmin.renderMarkdownPreview(markdown);
      } else {
        previewBody.innerHTML = '<p class="content-preview-empty">正文为空</p>';
      }
    }
  }

  function formSignature(): string {
    return JSON.stringify({
      category: category?.value ?? '',
      filename: filename?.value ?? '',
      title: title?.value ?? '',
      date: date?.value ?? '',
      image: image?.value ?? '',
      description: description?.value ?? '',
      tags: tags?.value ?? '',
      pinned: pinned?.checked ?? false,
      hidden: hidden?.checked ?? false,
      body: body?.value ?? '',
    });
  }

  function takeSavedSignature(): void {
    savedSignature = formSignature();
  }

  function renderAfterLoad(): void {
    renderHeader();
    renderPathDisplay();
    syncActionState();
    takeSavedSignature();
    retakeBaseline();
    setMode('edit');
  }

  function resetForDisconnected(): void {
    loadRequestId++;
    currentPath = '';
    original = null;
    isReady = false;
    isStagedDeletion = false;
    setEditorLoading(false);
    if (heading) heading.textContent = '新建文章';
    if (subtitle) subtitle.textContent = '连接 GitHub 后即可发布或编辑文章';
    if (pathDisplay) pathDisplay.textContent = '尚未连接';
    newFields?.classList.add('is-hidden');
    setFieldError(error, '');
  }

  async function loadEditor(): Promise<void> {
    const requestId = ++loadRequestId;
    setEditorLoading(true);
    isReady = false;
    setFieldError(error, '');

    try {
      if (hasInvalidRequestedPath) {
        throw new Error('文章路径必须位于 src/content/posts/ 并以 .md 结尾');
      }

      if (!requestedPath) {
        currentPath = '';
        original = null;
        isStagedDeletion = false;
        applySource('', '');
        renderHeader();
        renderPathDisplay();
        isReady = true;
        setEditorLoading(false);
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
      if (requestId !== loadRequestId) return;

      applySource(source, contentAdmin.fileStem(requestedPath));
      isReady = true;
      setEditorLoading(false);
      renderAfterLoad();
      if (isStagedDeletion) toast('这篇文章已暂存删除，修改并保存可以恢复');
    } catch (err) {
      if (requestId !== loadRequestId) return;
      isReady = false;
      isStagedDeletion = false;
      if (pathDisplay) pathDisplay.textContent = requestedPath || '路径无效';
      setFieldError(error, formatError(err));
      toast(formatError(err), 'error');
    } finally {
      if (requestId === loadRequestId) {
        setEditorLoading(false);
        syncActionState();
      }
    }
  }

  function validateForm(): string | null {
    clearFieldInvalidState();
    let firstInvalid: HTMLElement | null = null;
    const target = currentTargetPath();

    if (!currentPath && !target) {
      markInvalid(filename);
      if (!firstInvalid) firstInvalid = filename;
      setFieldError(error, '请填写合法的分类路径与文件名。');
    }
    if (!title?.value.trim()) {
      markInvalid(title);
      if (!firstInvalid) firstInvalid = title;
      setFieldError(error, '请填写文章标题。');
    }
    if (!date?.value || !/^\d{4}-\d{2}-\d{2}$/.test(date.value)) {
      markInvalid(date);
      if (!firstInvalid) firstInvalid = date;
      setFieldError(error, '请填写有效日期，格式为 YYYY-MM-DD。');
    }

    if (firstInvalid) {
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
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存新改动', 'error');
      return;
    }

    const target = validateForm();
    if (!target) return;

    const signature = formSignature();
    if (!isStagedDeletion && signature === savedSignature) {
      toast('没有检测到改动，不用暂存');
      return;
    }

    isSaving = true;
    syncActionState();
    let nextOriginal = original;
    try {
      if (!currentPath) {
        const branch = adminStore.state.config.branch;
        const [remote, staged] = await Promise.all([
          getFileTextOrNull(target, branch),
          Promise.resolve(adminStore.changeOf(target)),
        ]);
        if (remote || (staged && staged.content !== null)) {
          markInvalid(filename);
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
        tags: parseTagsInput(tags?.value ?? ''),
        pinned: pinned?.checked ?? false,
        hidden: hidden?.checked ?? false,
        body: body?.value ?? '',
      });
      adminStore.stage(target, content, nextOriginal);
      currentPath = target;
      original = nextOriginal;
      isStagedDeletion = false;
      renderHeader();
      renderPathDisplay();
      takeSavedSignature();
      retakeBaseline();

      const stagedNow = adminStore.changeOf(target);
      toast(stagedNow ? '文章已暂存，记得一次性提交' : '内容与仓库原文一致，暂存已取消');
    } catch (err) {
      setFieldError(error, formatError(err));
      toast(formatError(err), 'error');
    } finally {
      isSaving = false;
      syncActionState();
    }
  }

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
      if (category) category.value = contentAdmin.categoryPathOf(currentPath);
      if (filename) filename.value = contentAdmin.fileStem(currentPath);
      currentPath = '';
      isStagedDeletion = false;
      renderHeader();
      renderPathDisplay();
      toast('新增文章暂存已取消');
    } else {
      adminStore.stage(currentPath, null, original);
      isStagedDeletion = true;
      toast('文章已暂存删除');
    }

    takeSavedSignature();
    retakeBaseline();
    syncActionState();
  }

  function onEditorInput(): void {
    syncNewPathState();
    if (mode === 'preview') renderPreview();
  }

  function onKeydown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void save();
    }
  }

  function onModeEditClick(): void {
    setMode('edit');
  }

  function onModePreviewClick(): void {
    setMode('preview');
  }

  function onSaveClick(): void {
    void save();
  }

  modeEdit?.addEventListener('click', onModeEditClick);
  modePreview?.addEventListener('click', onModePreviewClick);
  category?.addEventListener('input', onEditorInput);
  filename?.addEventListener('input', onEditorInput);
  for (const field of [title, date, image, description, tags, body]) {
    field?.addEventListener('input', onEditorInput);
  }
  pinned?.addEventListener('change', onEditorInput);
  hidden?.addEventListener('change', onEditorInput);
  saveButton?.addEventListener('click', onSaveClick);
  deleteButton?.addEventListener('click', deleteArticle);
  document.addEventListener('keydown', onKeydown);

  cleanups.push(() => {
    modeEdit?.removeEventListener('click', onModeEditClick);
    modePreview?.removeEventListener('click', onModePreviewClick);
    category?.removeEventListener('input', onEditorInput);
    filename?.removeEventListener('input', onEditorInput);
    for (const field of [title, date, image, description, tags, body]) {
      field?.removeEventListener('input', onEditorInput);
    }
    pinned?.removeEventListener('change', onEditorInput);
    hidden?.removeEventListener('change', onEditorInput);
    saveButton?.removeEventListener('click', onSaveClick);
    deleteButton?.removeEventListener('click', deleteArticle);
    document.removeEventListener('keydown', onKeydown);
  });

  cleanups.push(
    adminStore.subscribe((state) => {
      if (!state.connected) {
        resetForDisconnected();
        return;
      }
      syncActionState();
    }),
  );

  cleanups.push(
    whenConnected(async () => {
      await loadEditor();
    }),
  );

  if (date && !date.value) date.value = todayIso();
  syncActionState();
  return () => cleanups.forEach((fn) => fn());
}
