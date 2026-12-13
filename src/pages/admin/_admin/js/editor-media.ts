// editor-media.ts — 后台文章的图片读取、上传草稿与引用保护
// 用法：由 editor-page.ts 创建：import { createEditorMedia } from './editor-media'

import { contentAdmin } from './content-admin';
import { byId, CONTENT_READ_CONCURRENCY, mapWithConcurrency } from './content-pages-utils';
import { getBlobBase64ForImage, listPostImageFiles } from './github';
import { adminStore } from './store';
import { toast } from './toast';

interface PendingImage {
  fileName: string;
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

interface EditorMediaOptions {
  targetPath(): string | null;
  isPreviewVisible(): boolean;
  onChange(): void;
  insertImage(fileName: string): void;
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
  pending: '待保存',
  staged: '待提交',
  repository: '仓库',
};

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

export function shouldLoadRemoteImageBlobs(
  isLibraryOpen: boolean,
  isPreviewVisible: boolean,
  referencedImageCount: number,
): boolean {
  return isLibraryOpen || (isPreviewVisible && referencedImageCount > 0);
}

export function selectRemoteImageEntries<T extends { path: string }>(
  entries: readonly T[],
  referenceCounts: ReadonlyMap<string, number>,
  isLibraryOpen: boolean,
): T[] {
  return isLibraryOpen
    ? [...entries]
    : entries.filter((entry) => referenceCounts.has(imageFileNameOf(entry.path)));
}

function imageDataUrl(fileName: string, base64: string): string | null {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  const mime = IMAGE_MIME_TYPES.get(extension);
  return mime ? `data:${mime};base64,${base64}` : null;
}

function readFileBase64(file: File, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const onAbort = (): void => reader.abort();
    reader.addEventListener('loadend', () => signal.removeEventListener('abort', onAbort), {
      once: true,
    });
    reader.addEventListener(
      'abort',
      () => reject(new DOMException('图片读取已取消', 'AbortError')),
      { once: true },
    );
    reader.addEventListener('error', () => reject(reader.error ?? new Error('图片读取失败')), {
      once: true,
    });
    reader.addEventListener(
      'load',
      () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const separator = result.indexOf(',');
        if (separator < 0) reject(new Error('图片读取失败'));
        else resolve(result.slice(separator + 1));
      },
      { once: true },
    );
    if (signal.aborted) {
      reject(new DOMException('图片读取已取消', 'AbortError'));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    reader.readAsDataURL(file);
  });
}

export function createEditorMedia(options: EditorMediaOptions) {
  const body = byId<HTMLTextAreaElement>('admin-editor-body');
  const cover = byId<HTMLInputElement>('admin-editor-image');
  const coverUpload = byId<HTMLButtonElement>('admin-editor-image-upload');
  const coverFile = byId<HTMLInputElement>('admin-editor-image-file');
  const bodyUpload = byId<HTMLButtonElement>('admin-editor-article-image-upload');
  const bodyFile = byId<HTMLInputElement>('admin-editor-article-image-file');
  const loading = byId<HTMLElement>('admin-editor-image-loading');
  const empty = byId<HTMLElement>('admin-editor-image-empty');
  const list = byId<HTMLElement>('admin-editor-image-list');
  const library = list?.closest<HTMLDetailsElement>('details') ?? null;
  const bindings = new AbortController();
  let uploads = new AbortController();
  let pendingImages: PendingImage[] = [];
  let items: ImageLibraryItem[] = [];
  let target = '';
  let loadRequestId = 0;
  let remoteEntriesByDirectory = new Map<string, Awaited<ReturnType<typeof listPostImageFiles>>>();
  let remoteEntriesSnapshotKey = '';
  let loadTimer: number | null = null;
  let isDisposed = false;
  let isLoading = false;
  let uploadCount = 0;
  let emptyMessage = '当前文章还没有图片';

  function clearTimer(): void {
    if (loadTimer === null) return;
    window.clearTimeout(loadTimer);
    loadTimer = null;
  }

  function localItems(directory: string): ImageLibraryItem[] {
    const merged = new Map<string, ImageLibraryItem>();
    const prefix = `${directory}/`;
    for (const pending of pendingImages) {
      if (!pending.repoPath.startsWith(prefix)) continue;
      merged.set(pending.repoPath, {
        ...pending,
        source:
          adminStore.changeOf(pending.repoPath)?.content === pending.base64 ? 'staged' : 'pending',
        sourceUrl: pending.objectUrl,
      });
    }
    for (const change of adminStore.state.changes) {
      if (
        !change.path.startsWith(prefix) ||
        change.content === null ||
        change.encoding !== 'base64'
      )
        continue;
      const fileName = change.path.slice(prefix.length);
      if (!fileName || fileName.includes('/') || merged.has(change.path)) continue;
      const sourceUrl = imageDataUrl(fileName, change.content);
      if (!sourceUrl) continue;
      merged.set(change.path, {
        repoPath: change.path,
        fileName,
        source: 'staged',
        sourceUrl,
        base64: change.content,
      });
    }
    return [...merged.values()];
  }

  function render(referenceCounts?: ReadonlyMap<string, number>): void {
    if (!list || !library?.open || isDisposed) return;
    const references = referenceCounts ?? contentAdmin.countPostImageReferences(body?.value ?? '');
    list.textContent = '';
    const coverFileName = contentAdmin.imageFileNameFromReference(cover?.value ?? '');
    const itemsByName = new Map(items.map((item) => [item.fileName, item] as const));
    const orderedNames = contentAdmin.orderPostImageFileNames(
      items.map((item) => item.fileName),
      references,
      coverFileName,
    );
    for (const fileName of orderedNames) {
      const item = itemsByName.get(fileName);
      if (!item) continue;
      const referenceCount = references.get(fileName) ?? 0;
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
        const badge = document.createElement('span');
        badge.className = 'content-image-cover-badge';
        badge.textContent = '本文封面';
        head.appendChild(badge);
      }
      const meta = document.createElement('div');
      meta.className = 'content-image-card-meta';
      const source = document.createElement('span');
      source.className = 'content-image-card-source';
      source.textContent = IMAGE_SOURCE_LABELS[item.source];
      const referenceLabel = document.createElement('span');
      referenceLabel.className = 'content-image-card-references';
      referenceLabel.textContent = `正文引用 ${referenceCount} 次`;
      meta.append(source, referenceLabel);
      const actions = document.createElement('div');
      actions.className = 'content-image-card-actions';
      const insertButton = document.createElement('button');
      insertButton.type = 'button';
      insertButton.className = 'btn btn--sm btn--ghost';
      insertButton.dataset.imageAction = 'insert';
      insertButton.textContent = '插入正文';
      insertButton.setAttribute('aria-label', `将 ${item.fileName} 插入正文`);
      insertButton.disabled = Boolean(body?.readOnly);
      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'btn btn--sm content-danger-button';
      removeButton.dataset.imageAction = 'delete';
      removeButton.textContent = '删除';
      removeButton.setAttribute('aria-label', `删除图片 ${item.fileName}`);
      const blockedReason = isCover
        ? '当前作为封面，不能删除'
        : referenceCount > 0
          ? `正文仍引用 ${referenceCount} 次，不能删除`
          : adminStore.state.committing || body?.readOnly
            ? '当前暂时不能删除'
            : '';
      removeButton.disabled = Boolean(blockedReason);
      removeButton.title = blockedReason;
      actions.append(insertButton, removeButton);
      copy.append(head, meta, actions);
      card.append(preview, copy);
      list.appendChild(card);
    }
    loading?.classList.toggle('is-hidden', !isLoading);
    if (empty) {
      empty.textContent = emptyMessage;
      empty.classList.toggle('is-hidden', isLoading || items.length > 0);
    }
  }

  async function load(): Promise<void> {
    clearTimer();
    const requestId = ++loadRequestId;
    const previousTarget = target;
    const previousItems = items;
    const nextTarget = options.targetPath();
    target = nextTarget ?? '';
    if (!nextTarget || !adminStore.state.connected) {
      items = [];
      isLoading = false;
      emptyMessage = nextTarget ? '连接 GitHub 后显示文章图片' : '填写合法的分类和文件名后显示图片';
      render();
      return;
    }
    const directory = contentAdmin.imageDirectoryOfPost(nextTarget);
    const isLibraryOpen = Boolean(library?.open);
    const snapshotKey = adminStore.state.config.branch + ':' + (adminStore.state.head ?? '');
    if (snapshotKey !== remoteEntriesSnapshotKey) {
      remoteEntriesByDirectory.clear();
      remoteEntriesSnapshotKey = snapshotKey;
    }
    const referenceCounts = contentAdmin.countPostImageReferences(body?.value ?? '');
    const local = localItems(directory);
    const localPaths = new Set(local.map((item) => item.repoPath));
    const retainedRemote =
      previousTarget === nextTarget
        ? previousItems.filter(
            (item) =>
              item.source === 'repository' &&
              !localPaths.has(item.repoPath) &&
              (isLibraryOpen || referenceCounts.has(item.fileName)) &&
              adminStore.changeOf(item.repoPath)?.content !== null,
          )
        : [];
    items = [...local, ...retainedRemote];
    const loadedNames = new Set(items.map((item) => item.fileName));
    const missingReferenceCount = [...referenceCounts.keys()].filter(
      (fileName) => !loadedNames.has(fileName),
    ).length;
    isLoading =
      shouldLoadRemoteImageBlobs(
        isLibraryOpen,
        options.isPreviewVisible(),
        missingReferenceCount,
      ) && adminStore.changeOf(nextTarget)?.content !== null;
    emptyMessage = '当前文章还没有图片';
    render(referenceCounts);
    if (!isLoading) return;
    try {
      let entries = remoteEntriesByDirectory.get(directory);
      if (!entries) {
        entries = await listPostImageFiles(directory, adminStore.state.config.branch);
        if (requestId !== loadRequestId || isDisposed) return;
        remoteEntriesByDirectory.set(directory, entries);
      }
      const visibleEntries = selectRemoteImageEntries(entries, referenceCounts, isLibraryOpen);
      const existingPaths = new Set(items.map((item) => item.repoPath));
      const repositoryItems = await mapWithConcurrency(
        visibleEntries.filter((entry) => !existingPaths.has(entry.path)),
        CONTENT_READ_CONCURRENCY,
        async (entry): Promise<ImageLibraryItem | null> => {
          if (requestId !== loadRequestId || isDisposed) return null;
          try {
            const base64 = await getBlobBase64ForImage(entry.sha);
            const fileName = imageFileNameOf(entry.path);
            const sourceUrl = imageDataUrl(fileName, base64);
            return sourceUrl
              ? { repoPath: entry.path, fileName, source: 'repository', sourceUrl, base64 }
              : null;
          } catch (err) {
            if (!isDisposed) console.error(`[admin-editor] 图片 ${entry.path} 读取失败`, err);
            return null;
          }
        },
      );
      if (requestId !== loadRequestId || isDisposed) return;
      const merged = new Map(
        items.filter((item) => item.source === 'repository').map((item) => [item.repoPath, item]),
      );
      for (const item of localItems(directory)) merged.set(item.repoPath, item);
      for (const item of repositoryItems) {
        if (
          !item ||
          merged.has(item.repoPath) ||
          adminStore.changeOf(item.repoPath)?.content === null
        )
          continue;
        merged.set(item.repoPath, item);
      }
      items = [...merged.values()];
    } catch (err) {
      if (requestId !== loadRequestId || isDisposed) return;
      console.error('[admin-editor] 文章图片读取失败', err);
      emptyMessage = '文章图片读取失败，可重新展开图片库重试';
    } finally {
      if (requestId === loadRequestId && !isDisposed) {
        isLoading = false;
        render();
        options.onChange();
      }
    }
  }

  function syncTarget(): void {
    const nextTarget = options.targetPath() ?? '';
    if (nextTarget) {
      const directory = contentAdmin.imageDirectoryOfPost(nextTarget);
      for (const pending of pendingImages) pending.repoPath = `${directory}/${pending.fileName}`;
    }
    if (nextTarget === target) return;
    target = nextTarget;
    loadRequestId++;
    clearTimer();
    items = [];
    isLoading = false;
    if (!nextTarget || (!library?.open && !options.isPreviewVisible())) {
      render();
      return;
    }
    loadTimer = window.setTimeout(() => {
      loadTimer = null;
      void load();
    }, IMAGE_LIBRARY_REFRESH_DELAY_MS);
  }

  function clearPending(): void {
    for (const pending of pendingImages) URL.revokeObjectURL(pending.objectUrl);
    pendingImages = [];
  }

  function reset(): void {
    uploads.abort();
    uploads = new AbortController();
    uploadCount = 0;
    loadRequestId++;
    clearTimer();
    clearPending();
    target = '';
    items = [];
    remoteEntriesByDirectory.clear();
    remoteEntriesSnapshotKey = '';
    isLoading = false;
    emptyMessage = '连接 GitHub 后显示文章图片';
    render();
  }

  async function createPendingImage(file: File, signal: AbortSignal): Promise<PendingImage | null> {
    if (file.size > MAX_IMAGE_BYTES) {
      toast(`图片 ${file.name} 超过 10MB，未上传`, 'error');
      return null;
    }
    const token =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const fileName = contentAdmin.imageFileNameFromUpload(
      file.name,
      token.replace(/[^a-z0-9]/gi, '').slice(0, 12),
    );
    if (!fileName) {
      toast(`不支持图片格式：${file.name}`, 'error');
      return null;
    }
    let base64: string;
    try {
      base64 = await readFileBase64(file, signal);
    } catch {
      if (!signal.aborted) toast(`图片 ${file.name} 读取失败`, 'error');
      return null;
    }
    const nextTarget = options.targetPath();
    if (signal.aborted || isDisposed || !nextTarget) return null;
    const pending: PendingImage = {
      fileName,
      base64,
      repoPath: `${contentAdmin.imageDirectoryOfPost(nextTarget)}/${fileName}`,
      markdownPath: contentAdmin.imageMarkdownPath(fileName),
      objectUrl: URL.createObjectURL(file),
    };
    pendingImages.push(pending);
    return pending;
  }

  function insertBodyImages(markdown: string): void {
    if (!body || !markdown) return;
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

  async function uploadBodyImages(): Promise<void> {
    const files = Array.from(bodyFile?.files ?? []);
    if (!files.length || !options.targetPath() || body?.readOnly) return;
    const signal = uploads.signal;
    uploadCount++;
    options.onChange();
    const markdown: string[] = [];
    try {
      for (const file of files) {
        if (signal.aborted) break;
        const pending = await createPendingImage(file, signal);
        if (pending) markdown.push(`![${imageAltText(file.name)}](${pending.markdownPath})`);
      }
      if (signal.aborted || isDisposed) return;
      insertBodyImages(markdown.join('\n\n'));
      if (markdown.length) toast(`已插入 ${markdown.length} 张图片，保存草稿时一并加入待提交队列`);
      void load();
    } finally {
      if (!signal.aborted && !isDisposed) {
        uploadCount--;
        if (bodyFile) bodyFile.value = '';
        options.onChange();
      }
    }
  }

  async function uploadCover(): Promise<void> {
    const file = coverFile?.files?.[0];
    if (!file || !options.targetPath() || body?.readOnly) return;
    const signal = uploads.signal;
    uploadCount++;
    options.onChange();
    try {
      const pending = await createPendingImage(file, signal);
      if (!pending || signal.aborted || isDisposed) return;
      if (cover) {
        cover.value = pending.markdownPath;
        cover.dispatchEvent(new Event('input', { bubbles: true }));
      }
      void load();
      toast('封面图片已选择，保存草稿后加入待提交队列');
    } finally {
      if (!signal.aborted && !isDisposed) {
        uploadCount--;
        if (coverFile) coverFile.value = '';
        options.onChange();
      }
    }
  }

  function openFile(input: HTMLInputElement | null): void {
    if (body?.readOnly) return;
    if (!options.targetPath()) {
      toast('请先填写合法的分类和文件名，再上传图片', 'error');
      byId<HTMLInputElement>('admin-editor-filename')?.focus();
      return;
    }
    input?.click();
  }

  function deleteImage(repoPath: string): void {
    const item = items.find((candidate) => candidate.repoPath === repoPath);
    if (!item || adminStore.state.committing || body?.readOnly) return;
    const count = contentAdmin.countPostImageReferences(body?.value ?? '').get(item.fileName) ?? 0;
    const isCover = contentAdmin.imageFileNameFromReference(cover?.value ?? '') === item.fileName;
    if (count || isCover) {
      toast('图片仍被正文或封面引用，移除引用后再删除', 'error');
      render();
      return;
    }
    const index = pendingImages.findIndex((pending) => pending.repoPath === repoPath);
    const change = adminStore.changeOf(repoPath);
    if (index >= 0) {
      const pending = pendingImages[index];
      URL.revokeObjectURL(pending.objectUrl);
      pendingImages.splice(index, 1);
      if (change?.content === pending.base64 && change.encoding === 'base64')
        adminStore.unstage(repoPath);
    } else if (change?.content !== null && change) {
      if (change.original === null) adminStore.unstage(repoPath);
      else adminStore.stage(repoPath, null, change.original, 'base64');
    } else {
      adminStore.stage(repoPath, null, item.base64, 'base64');
    }
    items = items.filter((candidate) => candidate.repoPath !== repoPath);
    render();
    options.onChange();
    toast(index >= 0 ? '待上传图片已移除' : '图片删除已加入待提交队列');
  }

  function onLibraryClick(event: MouseEvent): void {
    if (!(event.target instanceof Element)) return;
    const action = event.target.closest<HTMLButtonElement>('[data-image-action]');
    if (!action || action.disabled || !list?.contains(action)) return;
    const repoPath = action.closest<HTMLElement>('[data-repo-path]')?.dataset.repoPath ?? '';
    if (action.dataset.imageAction === 'delete') deleteImage(repoPath);
    else if (action.dataset.imageAction === 'insert')
      options.insertImage(imageFileNameOf(repoPath));
  }

  coverUpload?.addEventListener('click', () => openFile(coverFile), { signal: bindings.signal });
  bodyUpload?.addEventListener('click', () => openFile(bodyFile), { signal: bindings.signal });
  coverFile?.addEventListener('change', () => void uploadCover(), { signal: bindings.signal });
  bodyFile?.addEventListener('change', () => void uploadBodyImages(), { signal: bindings.signal });
  list?.addEventListener('click', onLibraryClick, { signal: bindings.signal });
  list
    ?.closest('details')
    ?.addEventListener('toggle', () => void load(), { signal: bindings.signal });

  return {
    get isUploading() {
      return uploadCount > 0;
    },
    load,
    render,
    syncTarget,
    reset,
    signature() {
      return pendingImages.map(({ repoPath, base64 }) => ({ repoPath, base64 }));
    },
    previewSources(): Map<string, string> {
      const sources = new Map(
        items.map((item) => [contentAdmin.imageMarkdownPath(item.fileName), item.sourceUrl]),
      );
      for (const pending of pendingImages) sources.set(pending.markdownPath, pending.objectUrl);
      return sources;
    },
    stage(): number {
      for (const pending of pendingImages) {
        const staged = adminStore.changeOf(pending.repoPath);
        adminStore.stage(pending.repoPath, pending.base64, staged?.original ?? null, 'base64');
      }
      return pendingImages.length;
    },
    unstagePending(): void {
      for (const pending of pendingImages) adminStore.unstage(pending.repoPath);
    },
    clearPending,
    cleanup(): void {
      isDisposed = true;
      bindings.abort();
      reset();
    },
  };
}
