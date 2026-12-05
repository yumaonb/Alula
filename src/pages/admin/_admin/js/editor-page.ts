// editor-page.ts — 后台文章发布页的元信息表单、分类选择、图片上传与 Markdown 预览
// 用法：由 pages.ts 按 data-admin-page="editor" 分发：initEditorPage()

import { contentAdmin } from './content-admin';
import {
  byId,
  CONTENT_READ_CONCURRENCY,
  mapWithConcurrency,
  POSTS_PREFIX,
  whenConnected,
  type Cleanup,
} from './content-pages-utils';
import { retakeBaseline } from './dirty-guard';
import {
  formatError,
  getBlobBase64ForImage,
  getFileTextOrNull,
  listCategoryMeta,
  listPostFiles,
  listPostImageFiles,
} from './github';
import { adminStore } from './store';
import { toast } from './toast';

type EditorMode = 'edit' | 'preview';

interface EditorCategory {
  path: string;
  name: string;
  source: string | null;
  original: string | null;
  metaPath: string;
}

interface PendingImage {
  fileName: string;
  originalName: string;
  repoPath: string;
  markdownPath: string;
  base64: string;
  objectUrl: string;
}

type ImageLibrarySource = 'pending' | 'staged' | 'repository';

interface ImageLibraryItem {
  repoPath: string;
  fileName: string;
  source: ImageLibrarySource;
  sourceUrl: string;
  base64: string;
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_LIBRARY_REFRESH_DELAY_MS = 300;
const IMAGE_MIME_TYPES = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['svg', 'image/svg+xml'],
]);
const IMAGE_SOURCE_LABELS: Record<ImageLibrarySource, string> = {
  pending: '待上传',
  staged: '已暂存',
  repository: '仓库',
};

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

function metaPathOf(categoryPath: string): string {
  return `${POSTS_PREFIX}${categoryPath}/index.json`;
}

function categoryPathFromMetaPath(metaPath: string): string {
  return metaPath.slice(POSTS_PREFIX.length, -'/index.json'.length);
}

function categoryLabel(path: string): string {
  return path.split('/').pop() ?? path;
}

function openDialog(dialog: HTMLDialogElement | null): void {
  if (!dialog) return;
  dialog.showModal();
}

function closeDialog(dialog: HTMLDialogElement | null): void {
  if (dialog?.open) dialog.close();
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener(
      'load',
      () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const separator = result.indexOf(',');
        if (separator < 0) {
          reject(new Error('图片读取失败'));
          return;
        }
        resolve(result.slice(separator + 1));
      },
      { once: true },
    );
    reader.addEventListener('error', () => reject(reader.error ?? new Error('图片读取失败')), {
      once: true,
    });
    reader.readAsDataURL(file);
  });
}

function imageToken(): string {
  const value =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return value.replace(/[^a-z0-9]/gi, '').slice(0, 12) || String(Date.now());
}

function imageAltText(fileName: string): string {
  return (
    fileName
      .replace(/\.[^.]+$/, '')
      .replace(/[\[\]\r\n]+/g, ' ')
      .trim() || '图片'
  );
}

function imageFileNameOf(repoPath: string): string {
  return repoPath.split('/').pop() ?? repoPath;
}

function imageDataUrl(fileName: string, base64: string): string | null {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  const mime = IMAGE_MIME_TYPES.get(extension);
  return mime ? `data:${mime};base64,${base64}` : null;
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
  const categorySelect = byId<HTMLSelectElement>('admin-editor-category-select');
  const categoryHint = byId<HTMLElement>('admin-editor-category-hint');
  const categoryAdd = byId<HTMLButtonElement>('admin-editor-category-add');
  const filename = byId<HTMLInputElement>('admin-editor-filename');
  const pathHint = byId<HTMLElement>('admin-editor-path-hint');
  const title = byId<HTMLInputElement>('admin-editor-title');
  const date = byId<HTMLInputElement>('admin-editor-date');
  const image = byId<HTMLInputElement>('admin-editor-image');
  const imageUpload = byId<HTMLButtonElement>('admin-editor-image-upload');
  const imageFile = byId<HTMLInputElement>('admin-editor-image-file');
  const description = byId<HTMLTextAreaElement>('admin-editor-description');
  const tags = byId<HTMLInputElement>('admin-editor-tags');
  const pinned = byId<HTMLInputElement>('admin-editor-pinned');
  const hidden = byId<HTMLInputElement>('admin-editor-hidden');
  const body = byId<HTMLTextAreaElement>('admin-editor-body');
  const articleImageUpload = byId<HTMLButtonElement>('admin-editor-article-image-upload');
  const articleImageFile = byId<HTMLInputElement>('admin-editor-article-image-file');
  const imageLibraryLoading = byId<HTMLElement>('admin-editor-image-loading');
  const imageLibraryEmpty = byId<HTMLElement>('admin-editor-image-empty');
  const imageLibraryList = byId<HTMLElement>('admin-editor-image-list');
  const error = byId<HTMLElement>('admin-editor-error');
  const previewTitle = byId<HTMLElement>('admin-editor-preview-title');
  const previewMeta = byId<HTMLElement>('admin-editor-preview-meta');
  const previewDescription = byId<HTMLElement>('admin-editor-preview-description');
  const previewBody = byId<HTMLElement>('admin-editor-preview-body');
  const saveButton = byId<HTMLButtonElement>('admin-editor-save');
  const deleteButton = byId<HTMLButtonElement>('admin-editor-delete');

  const categoryDialog = byId<HTMLDialogElement>('admin-editor-category-add-dialog');
  const categoryForm = byId<HTMLFormElement>('admin-editor-category-add-form');
  const categoryParent = byId<HTMLSelectElement>('admin-editor-category-add-parent');
  const categorySlug = byId<HTMLInputElement>('admin-editor-category-add-slug');
  const categorySlugHint = byId<HTMLElement>('admin-editor-category-add-slug-hint');
  const categoryName = byId<HTMLInputElement>('admin-editor-category-add-name');
  const categoryDescription = byId<HTMLTextAreaElement>('admin-editor-category-add-description');
  const categoryError = byId<HTMLElement>('admin-editor-category-add-error');
  const categorySave = byId<HTMLButtonElement>('admin-editor-category-add-save');
  const categoryCancel = byId<HTMLButtonElement>('admin-editor-category-add-cancel');
  const categoryClose = byId<HTMLButtonElement>('admin-editor-category-add-close');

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
  let isCategoryLoading = false;
  let isStagedDeletion = false;
  let isDisposed = false;
  let loadRequestId = 0;
  let categoryRequestId = 0;
  let imageLibraryRequestId = 0;
  let imageLibraryTimer: number | null = null;
  let imageLibraryTarget = '';
  let imageLibraryItems: ImageLibraryItem[] = [];
  let imageLibraryIsLoading = false;
  let imageLibraryEmptyMessage = '当前文章还没有图片';
  let hasLoadedCategories = false;
  let categories: EditorCategory[] = [];
  let remotePostPaths = new Set<string>();
  let remoteMetaSources = new Map<string, string | null>();
  let pendingImages: PendingImage[] = [];

  function categoryMetaValue(record: EditorCategory): {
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
    const effectivePaths = effectivePostPaths();
    const postDirectories = [...effectivePaths]
      .map((path) => contentAdmin.categoryPathOf(path))
      .filter(Boolean);
    const categoryPaths = new Set(contentAdmin.categoryPathsOf(postDirectories));

    for (const [metaPath] of remoteMetaSources) {
      const staged = adminStore.changeOf(metaPath);
      if (staged?.content === null) continue;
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
      .sort((a, b) => a.localeCompare(b))
      .map((path) => {
        const metaPath = metaPathOf(path);
        const staged = adminStore.changeOf(metaPath);
        const remoteSource = remoteMetaSources.get(metaPath) ?? null;
        const source = staged ? staged.content : remoteSource;
        const original = staged ? staged.original : remoteSource;
        return {
          path,
          name: categoryMetaValue({ path, name: '', source, original, metaPath }).name,
          source,
          original,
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
    const appendOptions = (
      nodes: ReturnType<typeof contentAdmin.buildCategoryTree>,
      depth: number,
    ): void => {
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

  function renderCategoryParentOptions(): void {
    if (!categoryParent) return;
    const previousValue = categoryParent.value;
    categoryParent.textContent = '';

    const rootOption = document.createElement('option');
    rootOption.value = '';
    rootOption.textContent = '根目录';
    categoryParent.appendChild(rootOption);

    const tree = contentAdmin.buildCategoryTree(
      categories.map((record) => record.path),
      categoryNames(),
    );
    const appendOptions = (
      nodes: ReturnType<typeof contentAdmin.buildCategoryTree>,
      depth: number,
    ): void => {
      for (const node of nodes) {
        const option = document.createElement('option');
        option.value = node.path;
        option.textContent = `${'\u00A0\u00A0'.repeat(depth)}${node.name}`;
        categoryParent.appendChild(option);
        appendOptions(node.children, depth + 1);
      }
    };
    appendOptions(tree, 0);
    categoryParent.value = categories.some((record) => record.path === previousValue)
      ? previousValue
      : '';
  }

  function syncPendingImageDirectories(): void {
    const target = currentTargetPath();
    if (!target) return;
    const directory = contentAdmin.imageDirectoryOfPost(target);
    for (const pending of pendingImages) {
      pending.repoPath = `${directory}/${pending.fileName}`;
    }
  }

  function mergeImageLibraryItems(...groups: ImageLibraryItem[][]): ImageLibraryItem[] {
    const merged = new Map<string, ImageLibraryItem>();
    for (const group of groups) {
      for (const item of group) {
        if (!merged.has(item.repoPath)) merged.set(item.repoPath, item);
      }
    }
    return [...merged.values()];
  }

  function pendingImageLibraryItems(directory: string): ImageLibraryItem[] {
    const prefix = `${directory}/`;
    return pendingImages
      .filter((pending) => pending.repoPath.startsWith(prefix))
      .map((pending) => ({
        repoPath: pending.repoPath,
        fileName: pending.fileName,
        source: 'pending' as const,
        sourceUrl: pending.objectUrl,
        base64: pending.base64,
      }));
  }

  function stagedImageLibraryItems(directory: string): ImageLibraryItem[] {
    const prefix = `${directory}/`;
    const items: ImageLibraryItem[] = [];
    for (const change of adminStore.state.changes) {
      if (
        !change.path.startsWith(prefix) ||
        change.content === null ||
        change.encoding !== 'base64'
      ) {
        continue;
      }
      const fileName = change.path.slice(prefix.length);
      if (!fileName || fileName.includes('/')) continue;
      const sourceUrl = imageDataUrl(fileName, change.content);
      if (!sourceUrl) continue;
      items.push({
        repoPath: change.path,
        fileName,
        source: 'staged',
        sourceUrl,
        base64: change.content,
      });
    }
    return items;
  }

  function renderImageLibrary(
    items: ImageLibraryItem[],
    loading: boolean,
    emptyMessage = '当前文章还没有图片',
  ): void {
    if (!imageLibraryList) return;
    imageLibraryItems = items;
    imageLibraryIsLoading = loading;
    imageLibraryEmptyMessage = emptyMessage;
    imageLibraryList.textContent = '';

    const referenceCounts = contentAdmin.countPostImageReferences(body?.value ?? '');
    const coverFileName = contentAdmin.imageFileNameFromReference(image?.value ?? '');
    const itemsByName = new Map(items.map((item) => [item.fileName, item] as const));
    const orderedNames = contentAdmin.orderPostImageFileNames(
      items.map((item) => item.fileName),
      referenceCounts,
      coverFileName,
    );

    for (const fileName of orderedNames) {
      const item = itemsByName.get(fileName);
      if (!item) continue;
      const referenceCount = referenceCounts.get(fileName) ?? 0;
      const isCover = fileName === coverFileName;
      const card = document.createElement('div');
      card.className = 'content-image-card';
      card.dataset.repoPath = item.repoPath;

      const preview = document.createElement('img');
      preview.className = 'content-image-card-preview';
      preview.src = item.sourceUrl;
      preview.alt = imageAltText(item.fileName);
      preview.loading = 'lazy';
      preview.decoding = 'async';

      const copy = document.createElement('div');
      copy.className = 'content-image-card-copy';
      const head = document.createElement('div');
      head.className = 'content-image-card-head';
      const name = document.createElement('span');
      name.className = 'content-image-card-name';
      name.textContent = item.fileName;
      head.appendChild(name);
      if (isCover) {
        const coverBadge = document.createElement('span');
        coverBadge.className = 'content-image-cover-badge';
        coverBadge.textContent = '本文封面';
        head.appendChild(coverBadge);
      }

      const meta = document.createElement('div');
      meta.className = 'content-image-card-meta';
      const source = document.createElement('span');
      source.className = 'content-image-card-source';
      source.textContent = IMAGE_SOURCE_LABELS[item.source];
      const references = document.createElement('span');
      references.className = 'content-image-card-references';
      references.textContent = `正文引用 ${referenceCount} 次`;
      meta.append(source, references);

      const actions = document.createElement('div');
      actions.className = 'content-image-card-actions';
      const insertButton = document.createElement('button');
      insertButton.type = 'button';
      insertButton.className = 'btn btn--sm btn--ghost';
      insertButton.dataset.imageAction = 'insert';
      insertButton.textContent = '插入正文';
      insertButton.setAttribute('aria-label', `将 ${item.fileName} 插入正文`);

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'btn btn--sm content-danger-button';
      removeButton.dataset.imageAction = 'delete';
      removeButton.textContent = '删除';
      removeButton.setAttribute('aria-label', `删除图片 ${item.fileName}`);
      const removeDisabledReason = isCover
        ? '当前作为封面，不能删除'
        : referenceCount > 0
          ? `正文仍引用 ${referenceCount} 次，不能删除`
          : adminStore.state.committing
            ? '正在提交，暂时不能删除'
            : '';
      removeButton.disabled = Boolean(removeDisabledReason);
      if (removeDisabledReason) removeButton.title = removeDisabledReason;

      actions.append(insertButton, removeButton);
      copy.append(head, meta, actions);
      card.append(preview, copy);
      imageLibraryList.appendChild(card);
    }

    imageLibraryLoading?.classList.toggle('is-hidden', !loading);
    if (imageLibraryEmpty) {
      imageLibraryEmpty.textContent = emptyMessage;
      imageLibraryEmpty.classList.toggle('is-hidden', loading || items.length > 0);
    }
  }

  function refreshImageLibrary(): void {
    renderImageLibrary(imageLibraryItems, imageLibraryIsLoading, imageLibraryEmptyMessage);
  }

  function clearImageLibraryTimer(): void {
    if (imageLibraryTimer === null) return;
    window.clearTimeout(imageLibraryTimer);
    imageLibraryTimer = null;
  }

  function invalidateImageLibrary(emptyMessage: string): void {
    imageLibraryRequestId++;
    clearImageLibraryTimer();
    imageLibraryTarget = '';
    renderImageLibrary([], false, emptyMessage);
  }

  function scheduleImageLibraryLoad(): void {
    clearImageLibraryTimer();
    imageLibraryTimer = window.setTimeout(() => {
      imageLibraryTimer = null;
      void loadImageLibrary();
    }, IMAGE_LIBRARY_REFRESH_DELAY_MS);
  }

  async function loadImageLibrary(): Promise<void> {
    clearImageLibraryTimer();
    const requestId = ++imageLibraryRequestId;
    const target = currentTargetPath();
    imageLibraryTarget = target ?? '';
    if (!target || !adminStore.state.connected) {
      renderImageLibrary(
        [],
        false,
        target ? '连接 GitHub 后显示文章图片' : '填写合法的分类和文件名后显示图片',
      );
      return;
    }

    const directory = contentAdmin.imageDirectoryOfPost(target);
    const pendingItems = pendingImageLibraryItems(directory);
    const stagedItems = stagedImageLibraryItems(directory);
    const baseItems = mergeImageLibraryItems(pendingItems, stagedItems);
    const isDeleted = adminStore.changeOf(target)?.content === null;
    if (isDeleted) {
      renderImageLibrary(baseItems, false);
      return;
    }

    renderImageLibrary(baseItems, true);
    try {
      const entries = await listPostImageFiles(directory, adminStore.state.config.branch);
      const repositoryItems = (
        await mapWithConcurrency(
          entries,
          CONTENT_READ_CONCURRENCY,
          async (entry): Promise<ImageLibraryItem | null> => {
            try {
              const base64 = await getBlobBase64ForImage(entry.sha);
              const fileName = imageFileNameOf(entry.path);
              const sourceUrl = imageDataUrl(fileName, base64);
              if (!sourceUrl) return null;
              return {
                repoPath: entry.path,
                fileName,
                source: 'repository',
                sourceUrl,
                base64,
              };
            } catch (err) {
              console.error(`[admin-editor] 图片 ${entry.path} 读取失败`, err);
              return null;
            }
          },
        )
      ).filter((item): item is ImageLibraryItem => item !== null);
      const visibleRepositoryItems = repositoryItems.filter(
        (item) => adminStore.changeOf(item.repoPath)?.content !== null,
      );
      if (requestId !== imageLibraryRequestId || isDisposed) return;
      const items = mergeImageLibraryItems(pendingItems, stagedItems, visibleRepositoryItems);
      renderImageLibrary(items, false);
    } catch (err) {
      if (requestId !== imageLibraryRequestId || isDisposed) return;
      console.error('[admin-editor] 文章图片读取失败', err);
      renderImageLibrary(baseItems, false, '文章图片读取失败，稍后重试');
    }
  }

  function syncActionState(): void {
    const busy = isLoading || isSaving || !isReady || adminStore.state.committing;
    if (saveButton) saveButton.disabled = busy;
    if (deleteButton) {
      deleteButton.disabled = busy || !currentPath || isStagedDeletion;
      deleteButton.title = isStagedDeletion ? '这篇文章已经暂存删除' : '';
    }
    if (categorySelect) {
      categorySelect.disabled =
        Boolean(currentPath) || busy || isCategoryLoading || !adminStore.state.connected;
    }
    if (categoryAdd) {
      categoryAdd.disabled =
        Boolean(currentPath) || busy || isCategoryLoading || !adminStore.state.connected;
    }
    if (categoryHint) {
      categoryHint.textContent = currentPath
        ? '已有文章的分类由文章路径决定；需要移动时请调整仓库文件。'
        : isCategoryLoading
          ? '正在加载分类，完成后可直接选择或新建。'
          : '选择现有分类；需要新目录时使用分类弹窗。';
    }
    if (articleImageUpload) articleImageUpload.disabled = busy;
    if (imageUpload) imageUpload.disabled = busy;
    if (categorySave) categorySave.disabled = adminStore.state.committing;
  }

  function setEditorLoading(loading: boolean): void {
    isLoading = loading;
    stage?.classList.toggle('is-loading', loading);
    stage?.setAttribute('aria-busy', String(loading));
    syncActionState();
  }

  function clearFieldInvalidState(): void {
    for (const field of [categorySelect, filename, title, date, image]) {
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
    return contentAdmin.buildPostPath(categorySelect?.value ?? '', filename?.value ?? '');
  }

  function syncNewPathState(): void {
    const nextTarget = currentTargetPath() ?? '';
    if (nextTarget !== imageLibraryTarget) {
      imageLibraryTarget = nextTarget;
      scheduleImageLibraryLoad();
    }
    if (currentPath) return;
    syncPendingImageDirectories();
    if (!pathHint) return;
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
    pathHint.textContent = `将创建 ${target}`;
    if (pathDisplay) pathDisplay.textContent = target;
  }

  function renderPathDisplay(): void {
    if (currentPath) {
      if (pathDisplay) pathDisplay.textContent = currentPath;
      if (categorySelect) {
        categorySelect.value = contentAdmin.categoryPathOf(currentPath);
      }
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
    if (subtitle) {
      subtitle.textContent = currentPath
        ? currentPath.slice(POSTS_PREFIX.length)
        : '填写元信息并撰写正文';
    }
  }

  function pendingImageSources(): Map<string, string> {
    return new Map(
      pendingImages.map((pending) => [pending.markdownPath, pending.objectUrl] as const),
    );
  }

  function renderPreview(): void {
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
      previewBody.innerHTML = markdown.trim()
        ? contentAdmin.renderMarkdownPreview(markdown, pendingImageSources())
        : '<p class="content-preview-empty">正文为空</p>';
    }
  }

  function formSignature(): string {
    return JSON.stringify({
      category: categorySelect?.value ?? '',
      filename: filename?.value ?? '',
      title: title?.value ?? '',
      date: date?.value ?? '',
      image: image?.value ?? '',
      description: description?.value ?? '',
      tags: tags?.value ?? '',
      pinned: pinned?.checked ?? false,
      hidden: hidden?.checked ?? false,
      body: body?.value ?? '',
      images: pendingImages.map((pending) => ({
        repoPath: pending.repoPath,
        base64: pending.base64,
      })),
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
    void loadImageLibrary();
  }

  function clearPendingImages(): void {
    for (const pending of pendingImages) URL.revokeObjectURL(pending.objectUrl);
    pendingImages = [];
  }

  function resetForDisconnected(): void {
    loadRequestId++;
    categoryRequestId++;
    currentPath = '';
    original = null;
    isReady = false;
    isCategoryLoading = false;
    isStagedDeletion = false;
    hasLoadedCategories = false;
    categories = [];
    remotePostPaths = new Set();
    remoteMetaSources = new Map();
    clearPendingImages();
    invalidateImageLibrary('连接 GitHub 后显示文章图片');
    setEditorLoading(false);
    if (heading) heading.textContent = '新建文章';
    if (subtitle) subtitle.textContent = '连接 GitHub 后即可发布或编辑文章';
    if (pathDisplay) pathDisplay.textContent = '尚未连接';
    newFields?.classList.add('is-hidden');
    renderCategoryOptions('');
    renderCategoryParentOptions();
    setFieldError(error, '');
    syncActionState();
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
      if (requestId !== categoryRequestId) return;

      remotePostPaths = new Set(postFiles.map((file) => file.path));
      remoteMetaSources = new Map(
        [...metaFiles.keys()].map((path) => [path, sources.get(path) ?? null]),
      );
      categories = [];
      rebuildCategories();
      hasLoadedCategories = true;

      const selected = currentPath
        ? contentAdmin.categoryPathOf(currentPath)
        : (categorySelect?.value ?? '');
      renderCategoryOptions(selected);
      renderCategoryParentOptions();
      retakeBaseline();
    } catch (err) {
      if (requestId !== categoryRequestId) return;
      hasLoadedCategories = false;
      categories = [];
      remotePostPaths = new Set();
      remoteMetaSources = new Map();
      renderCategoryOptions('');
      renderCategoryParentOptions();
      toast(`分类加载失败：${formatError(err)}`, 'error');
    } finally {
      if (requestId === categoryRequestId) {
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

  function stagePendingImages(): number {
    for (const pending of pendingImages) {
      const staged = adminStore.changeOf(pending.repoPath);
      adminStore.stage(pending.repoPath, pending.base64, staged?.original ?? null, 'base64');
    }
    return pendingImages.length;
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

    normalizeTagsField();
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
        tags: contentAdmin.parseTagsInput(tags?.value ?? ''),
        pinned: pinned?.checked ?? false,
        hidden: hidden?.checked ?? false,
        body: body?.value ?? '',
      });
      adminStore.stage(target, content, nextOriginal);
      const imageCount = stagePendingImages();
      currentPath = target;
      original = nextOriginal;
      isStagedDeletion = false;
      renderHeader();
      renderPathDisplay();
      takeSavedSignature();
      retakeBaseline();
      void loadImageLibrary();

      const stagedNow = adminStore.changeOf(target);
      if (stagedNow || imageCount > 0) {
        toast(
          imageCount > 0
            ? `文章已暂存，并包含 ${imageCount} 张待上传图片`
            : '文章已暂存，记得一次性提交',
        );
      } else {
        toast('内容与仓库原文一致，暂存已取消');
      }
    } catch (err) {
      setFieldError(error, formatError(err));
      toast(formatError(err), 'error');
    } finally {
      isSaving = false;
      syncActionState();
    }
  }

  function unstagePendingImages(): void {
    for (const pending of pendingImages) adminStore.unstage(pending.repoPath);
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
      unstagePendingImages();
      clearPendingImages();
      if (categorySelect) categorySelect.value = contentAdmin.categoryPathOf(currentPath);
      if (filename) filename.value = contentAdmin.fileStem(currentPath);
      currentPath = '';
      isStagedDeletion = false;
      renderHeader();
      renderPathDisplay();
      savedSignature = '';
      retakeBaseline();
      toast('新增文章暂存已取消');
    } else {
      adminStore.stage(currentPath, null, original);
      unstagePendingImages();
      isStagedDeletion = true;
      toast('文章已暂存删除');
    }

    takeSavedSignature();
    retakeBaseline();
    syncActionState();
    void loadImageLibrary();
  }

  function requireUploadTarget(): string | null {
    const target = currentTargetPath();
    if (target) return target;
    toast('请先填写合法的分类和文件名，再上传图片', 'error');
    filename?.focus();
    return null;
  }

  async function createPendingImage(file: File, target: string): Promise<PendingImage | null> {
    if (file.size > MAX_IMAGE_BYTES) {
      toast(`图片 ${file.name} 超过 10MB，未上传`, 'error');
      return null;
    }
    const fileName = contentAdmin.imageFileNameFromUpload(file.name, imageToken());
    if (!fileName) {
      toast(`不支持图片格式：${file.name}`, 'error');
      return null;
    }

    let base64 = '';
    try {
      base64 = await readFileBase64(file);
    } catch {
      toast(`图片 ${file.name} 读取失败`, 'error');
      return null;
    }
    if (isDisposed) return null;

    const pending: PendingImage = {
      fileName,
      originalName: file.name,
      repoPath: `${contentAdmin.imageDirectoryOfPost(target)}/${fileName}`,
      markdownPath: contentAdmin.imageMarkdownPath(fileName),
      base64,
      objectUrl: URL.createObjectURL(file),
    };
    pendingImages.push(pending);
    return pending;
  }

  function insertBodyImages(uploaded: PendingImage[]): void {
    if (!body || uploaded.length === 0) return;
    const markdown = uploaded
      .map((pending) => `![${imageAltText(pending.originalName)}](${pending.markdownPath})`)
      .join('\n\n');
    insertMarkdownBlock(markdown);
  }

  function insertMarkdownBlock(markdown: string): void {
    if (!body) return;
    const start = body.selectionStart;
    const end = body.selectionEnd;
    const before = body.value.slice(0, start);
    const after = body.value.slice(end);
    const leading =
      before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
    const trailing =
      after && !after.startsWith('\n\n') ? (after.startsWith('\n') ? '\n' : '\n\n') : '';
    body.setRangeText(`${leading}${markdown}${trailing}`, start, end, 'end');
    body.dispatchEvent(new Event('input', { bubbles: true }));
    body.focus();
  }

  async function handleBodyImages(files: FileList | null): Promise<void> {
    if (!files || files.length === 0) return;
    const target = requireUploadTarget();
    if (!target) return;

    const uploaded: PendingImage[] = [];
    for (const file of files) {
      const pending = await createPendingImage(file, target);
      if (pending) uploaded.push(pending);
    }
    if (isDisposed || uploaded.length === 0) return;
    insertBodyImages(uploaded);
    void loadImageLibrary();
    toast(`已插入 ${uploaded.length} 张图片，保存文章时一并暂存`);
  }

  async function handleCoverImage(files: FileList | null): Promise<void> {
    const file = files?.[0];
    if (!file) return;
    const target = requireUploadTarget();
    if (!target) return;

    const pending = await createPendingImage(file, target);
    if (!pending || isDisposed) return;
    if (image) {
      image.value = pending.markdownPath;
      image.dispatchEvent(new Event('input', { bubbles: true }));
    }
    void loadImageLibrary();
    toast('封面图片已加入暂存队列');
  }

  function syncAddPathState(): void {
    if (!categorySlug || !categorySlugHint) return;
    const value = categorySlug.value.trim();
    if (!value) {
      categorySlug.removeAttribute('aria-invalid');
      categorySlugHint.classList.remove('is-invalid');
      categorySlugHint.textContent = '仅填写当前层级的目录名，支持小写字母、数字与连字符。';
      return;
    }

    const normalized = contentAdmin.buildCategoryPath(
      categoryParent?.value ?? '',
      categorySlug.value,
    );
    if (!normalized) {
      categorySlug.setAttribute('aria-invalid', 'true');
      categorySlugHint.classList.add('is-invalid');
      categorySlugHint.textContent = '格式不正确：只能使用小写字母、数字和连字符。';
      return;
    }
    if (categories.some((record) => record.path === normalized)) {
      categorySlug.setAttribute('aria-invalid', 'true');
      categorySlugHint.classList.add('is-invalid');
      categorySlugHint.textContent = `分类 ${normalized} 已存在，请直接选择。`;
      return;
    }

    categorySlug.removeAttribute('aria-invalid');
    categorySlugHint.classList.remove('is-invalid');
    categorySlugHint.textContent = `将创建 ${metaPathOf(normalized)}。`;
  }

  function resetCategoryDialog(): void {
    categoryForm?.reset();
    renderCategoryParentOptions();
    categorySlug?.removeAttribute('aria-invalid');
    setFieldError(categoryError, '');
    syncAddPathState();
    retakeBaseline();
  }

  function openCategoryDialog(): void {
    if (currentPath) return;
    categoryForm?.reset();
    renderCategoryParentOptions();
    if (categoryParent && categorySelect?.value) categoryParent.value = categorySelect.value;
    syncAddPathState();
    setFieldError(categoryError, '');
    retakeBaseline();
    openDialog(categoryDialog);
    categorySlug?.focus();
  }

  function closeCategoryDialog(): void {
    closeDialog(categoryDialog);
  }

  function stageCategory(event: SubmitEvent): void {
    event.preventDefault();
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能暂存新分类', 'error');
      return;
    }
    const normalized = contentAdmin.buildCategoryPath(
      categoryParent?.value ?? '',
      categorySlug?.value ?? '',
    );
    if (!normalized) {
      syncAddPathState();
      toast('分类目录名格式不正确', 'error');
      return;
    }
    if (categories.some((record) => record.path === normalized)) {
      syncAddPathState();
      toast('这个分类已经存在，请直接选择', 'error');
      return;
    }

    const metaPath = metaPathOf(normalized);
    const staged = adminStore.changeOf(metaPath);
    const original = staged?.original ?? remoteMetaSources.get(metaPath) ?? null;
    const content = contentAdmin.serializeCategoryMeta(
      original,
      categoryName?.value ?? '',
      categoryDescription?.value ?? '',
    );
    if (content === null) {
      setFieldError(categoryError, '分类信息无法序列化，请检查原文件。');
      return;
    }

    adminStore.stage(metaPath, content, original);
    rebuildCategories();
    renderCategoryOptions(normalized);
    renderCategoryParentOptions();
    syncNewPathState();
    closeCategoryDialog();
    retakeBaseline();
    toast('分类已暂存，并已选中');
  }

  function onCategoryDialogBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) closeCategoryDialog();
  }

  function onEditorInput(): void {
    syncNewPathState();
    refreshImageLibrary();
    if (mode === 'preview') renderPreview();
  }

  function onTagsBlur(): void {
    normalizeTagsField();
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

  function onBodyImageUploadClick(): void {
    articleImageFile?.click();
  }

  function onCoverImageUploadClick(): void {
    imageFile?.click();
  }

  function onBodyImageChange(): void {
    const files = articleImageFile?.files ?? null;
    void handleBodyImages(files).finally(() => {
      if (articleImageFile) articleImageFile.value = '';
    });
  }

  function onCoverImageChange(): void {
    const files = imageFile?.files ?? null;
    void handleCoverImage(files).finally(() => {
      if (imageFile) imageFile.value = '';
    });
  }

  function deleteImage(repoPath: string): void {
    const item = imageLibraryItems.find((candidate) => candidate.repoPath === repoPath);
    const fileName = item?.fileName ?? imageFileNameOf(repoPath);
    if (!item || !fileName) return;
    if (adminStore.state.committing) {
      toast('正在提交，暂时不能删除图片', 'error');
      return;
    }

    const referenceCount = contentAdmin.countPostImageReferences(body?.value ?? '').get(fileName);
    const isCover = contentAdmin.imageFileNameFromReference(image?.value ?? '') === fileName;
    if (isCover) {
      toast('这张图片正在作为封面，先从封面路径移除后再删除', 'error');
      refreshImageLibrary();
      return;
    }
    if (referenceCount) {
      toast(`正文仍引用这张图片 ${referenceCount} 次，移除引用后再删除`, 'error');
      refreshImageLibrary();
      return;
    }

    const pendingIndex = pendingImages.findIndex(
      (pending) => pending.repoPath.toLowerCase() === repoPath.toLowerCase(),
    );
    const change = adminStore.changeOf(repoPath);
    let message = '图片删除已暂存';
    if (pendingIndex >= 0) {
      const pending = pendingImages[pendingIndex];
      URL.revokeObjectURL(pending.objectUrl);
      pendingImages.splice(pendingIndex, 1);
      if (change && change.content === pending.base64 && change.encoding === 'base64') {
        adminStore.unstage(repoPath);
      }
      message = '待上传图片已删除';
    } else if (change && change.content !== null) {
      if (change.original === null) {
        adminStore.unstage(repoPath);
      } else {
        adminStore.stage(repoPath, null, change.original, 'base64');
      }
    } else {
      adminStore.stage(repoPath, null, item.base64, 'base64');
    }

    imageLibraryItems = imageLibraryItems.filter((candidate) => candidate.repoPath !== repoPath);
    refreshImageLibrary();
    toast(message);
  }

  function onImageLibraryClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const action = target.closest<HTMLButtonElement>('[data-image-action]');
    if (!action || !imageLibraryList?.contains(action)) return;
    const card = action.closest<HTMLElement>('.content-image-card[data-repo-path]');
    if (!card) return;

    const repoPath = card.dataset.repoPath ?? '';
    if (action.dataset.imageAction === 'delete') {
      deleteImage(repoPath);
      return;
    }
    if (action.dataset.imageAction !== 'insert') return;

    const fileName = imageFileNameOf(card.dataset.repoPath ?? '');
    if (!fileName) return;
    insertMarkdownBlock(
      `![${imageAltText(fileName)}](${contentAdmin.imageMarkdownPath(fileName)})`,
    );
  }

  modeEdit?.addEventListener('click', onModeEditClick);
  modePreview?.addEventListener('click', onModePreviewClick);
  categorySelect?.addEventListener('change', onEditorInput);
  categoryAdd?.addEventListener('click', openCategoryDialog);
  filename?.addEventListener('input', onEditorInput);
  for (const field of [title, date, image, description, body]) {
    field?.addEventListener('input', onEditorInput);
  }
  tags?.addEventListener('input', onEditorInput);
  tags?.addEventListener('blur', onTagsBlur);
  pinned?.addEventListener('change', onEditorInput);
  hidden?.addEventListener('change', onEditorInput);
  articleImageUpload?.addEventListener('click', onBodyImageUploadClick);
  articleImageFile?.addEventListener('change', onBodyImageChange);
  imageUpload?.addEventListener('click', onCoverImageUploadClick);
  imageFile?.addEventListener('change', onCoverImageChange);
  imageLibraryList?.addEventListener('click', onImageLibraryClick);
  saveButton?.addEventListener('click', onSaveClick);
  deleteButton?.addEventListener('click', deleteArticle);
  categoryForm?.addEventListener('submit', stageCategory);
  categoryParent?.addEventListener('change', syncAddPathState);
  categorySlug?.addEventListener('input', syncAddPathState);
  categoryName?.addEventListener('input', syncAddPathState);
  categoryCancel?.addEventListener('click', closeCategoryDialog);
  categoryClose?.addEventListener('click', closeCategoryDialog);
  categoryDialog?.addEventListener('close', resetCategoryDialog);
  categoryDialog?.addEventListener('click', onCategoryDialogBackdrop);
  document.addEventListener('keydown', onKeydown);

  cleanups.push(() => {
    isDisposed = true;
    modeEdit?.removeEventListener('click', onModeEditClick);
    modePreview?.removeEventListener('click', onModePreviewClick);
    categorySelect?.removeEventListener('change', onEditorInput);
    categoryAdd?.removeEventListener('click', openCategoryDialog);
    filename?.removeEventListener('input', onEditorInput);
    for (const field of [title, date, image, description, body]) {
      field?.removeEventListener('input', onEditorInput);
    }
    tags?.removeEventListener('input', onEditorInput);
    tags?.removeEventListener('blur', onTagsBlur);
    pinned?.removeEventListener('change', onEditorInput);
    hidden?.removeEventListener('change', onEditorInput);
    articleImageUpload?.removeEventListener('click', onBodyImageUploadClick);
    articleImageFile?.removeEventListener('change', onBodyImageChange);
    imageUpload?.removeEventListener('click', onCoverImageUploadClick);
    imageFile?.removeEventListener('change', onCoverImageChange);
    imageLibraryList?.removeEventListener('click', onImageLibraryClick);
    saveButton?.removeEventListener('click', onSaveClick);
    deleteButton?.removeEventListener('click', deleteArticle);
    categoryForm?.removeEventListener('submit', stageCategory);
    categoryParent?.removeEventListener('change', syncAddPathState);
    categorySlug?.removeEventListener('input', syncAddPathState);
    categoryName?.removeEventListener('input', syncAddPathState);
    categoryCancel?.removeEventListener('click', closeCategoryDialog);
    categoryClose?.removeEventListener('click', closeCategoryDialog);
    categoryDialog?.removeEventListener('close', resetCategoryDialog);
    categoryDialog?.removeEventListener('click', onCategoryDialogBackdrop);
    document.removeEventListener('keydown', onKeydown);
    clearImageLibraryTimer();
    imageLibraryRequestId++;
    imageLibraryTarget = '';
    clearPendingImages();
  });

  cleanups.push(
    adminStore.subscribe((state) => {
      if (!state.connected) {
        resetForDisconnected();
        return;
      }
      syncActionState();
      if (hasLoadedCategories) {
        rebuildCategories();
        renderCategoryOptions();
      }
    }),
  );

  cleanups.push(
    whenConnected(async () => {
      await Promise.all([loadEditor(), loadCategories()]);
    }),
  );

  if (date && !date.value) date.value = todayIso();
  renderCategoryOptions();
  renderCategoryParentOptions();
  syncActionState();
  return () => cleanups.forEach((fn) => fn());
}
