// data-form.ts — 后台站点数据页的读取、编辑与暂存控制器
// 用法：由 pages.ts 的 boot() 分发：import { initDataForm } from './data-form'

import { DATA_PAGE_SPECS } from './data-schemas';
import { dataNode } from './data-form-dom';
import { renderDataFields } from './data-form-fields';
import {
  isDataFileDirty,
  parseDataFile,
  serializeDataFile,
  type DataFileState,
} from './data-form-state';
import { getFileTextOrNull } from './github';
import { retakeBaseline } from './dirty-guard';
import { adminStore } from './store';
import { toast } from './toast';

type WhenConnected = (run: () => Promise<void>) => () => void;
type Cleanup = () => void;

interface LoadedDataFile {
  file: DataFileState;
  repositorySource: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createDirtyControl(root: HTMLElement): HTMLInputElement {
  const control = dataNode('input', 'data-dirty-control');
  control.type = 'text';
  control.value = 'clean';
  control.autocomplete = 'off';
  control.tabIndex = -1;
  control.setAttribute('aria-hidden', 'true');
  control.style.display = 'none';
  root.appendChild(control);
  return control;
}

function emptyFile(
  spec: (typeof DATA_PAGE_SPECS)[string]['files'][number],
  message: string,
): DataFileState {
  return {
    spec,
    source: '',
    repositorySource: '',
    original: {},
    working: {},
    error: message,
  };
}

export function isDataFormDirty(files: DataFileState[]): boolean {
  return files.some(isDataFileDirty);
}

export function initDataForm(whenConnected: WhenConnected): Cleanup {
  const root = document.querySelector<HTMLElement>('[data-admin-page]');
  const pageName = root?.dataset.adminPage ?? '';
  const page = DATA_PAGE_SPECS[pageName];
  const form = document.getElementById('admin-data-form');
  const fileList = document.getElementById('admin-data-files');
  if (!root || !page || !form) return () => {};
  const dataForm = form;

  const dirtyControl = createDirtyControl(root);
  const filesByPath = new Map<string, string | null>();
  const expanded = new Set<string>();
  const cleanups: Cleanup[] = [];
  let files: DataFileState[] = [];
  let activeFileIndex = 0;
  let renderController: AbortController | null = null;
  let connectionEpoch = 0;
  let wasConnected = adminStore.state.connected;

  function syncDirtyState(): void {
    dirtyControl.value = isDataFormDirty(files) ? 'dirty' : 'clean';
    refreshStateUi();
  }

  function renderFileSkeleton(): void {
    if (!fileList) return;
    fileList.textContent = '';
    for (let index = 0; index < page.files.length; index++) {
      const row = dataNode('li', 'admin-skeleton-row');
      row.appendChild(dataNode('span', 'admin-skeleton-line'));
      fileList.appendChild(row);
    }
  }

  function renderFormSkeleton(): void {
    dataForm.setAttribute('aria-busy', 'true');
    dataForm.textContent = '';
    const skeleton = dataNode('div', 'admin-skeleton');
    for (let index = 0; index < 5; index++) {
      const row = dataNode('div', 'admin-skeleton-field');
      row.append(
        dataNode('span', 'admin-skeleton-line admin-skeleton-line--medium'),
        dataNode('span', 'admin-skeleton-line'),
      );
      skeleton.appendChild(row);
    }
    dataForm.appendChild(skeleton);
    renderFileSkeleton();
  }

  function renderLoadError(message: string): void {
    dataForm.removeAttribute('aria-busy');
    dataForm.textContent = '';
    dataForm.appendChild(dataNode('div', 'form-error', message));
    if (fileList) {
      fileList.textContent = '';
      fileList.appendChild(dataNode('li', 'empty', '文件列表加载失败'));
    }
    syncDirtyState();
  }

  function fileIsDirty(file: DataFileState | undefined): boolean {
    return file ? isDataFileDirty(file) : false;
  }

  function refreshStateUi(): void {
    for (const row of fileList?.querySelectorAll<HTMLElement>('.file-row') ?? []) {
      const path = row.dataset.filePath ?? '';
      const staged = adminStore.changeOf(path);
      const dirty = fileIsDirty(files.find((file) => file.spec.path === path));
      let badge = row.querySelector<HTMLElement>('.badge');
      if (!dirty && !staged) {
        badge?.remove();
        continue;
      }
      if (!badge) {
        badge = dataNode('span', 'badge');
        row.appendChild(badge);
      }
      if (dirty) {
        badge.textContent = '未暂存';
        badge.className = 'badge is-dirty';
      } else {
        badge.textContent = staged?.content === null ? '待删除' : '待提交';
        badge.className = staged?.content === null ? 'badge is-delete' : 'badge is-staged';
      }
    }

    const file = files[activeFileIndex];
    const save = dataForm.querySelector<HTMLButtonElement>('#admin-data-save');
    if (save)
      save.disabled = !fileIsDirty(file) || Boolean(file?.error) || adminStore.state.committing;
    const status = dataForm.querySelector<HTMLElement>('.data-save-state');
    if (!status || !file) return;
    const staged = adminStore.changeOf(file.spec.path);
    status.textContent = fileIsDirty(file) ? '未暂存改动' : staged ? '待提交' : '无改动';
    status.classList.toggle('is-dirty', fileIsDirty(file));
    status.classList.toggle('is-staged', !fileIsDirty(file) && Boolean(staged));
  }

  function renderFileList(signal: AbortSignal): void {
    if (!fileList) return;
    fileList.textContent = '';
    files.forEach((file, index) => {
      const row = dataNode('li', 'file-row');
      row.dataset.filePath = file.spec.path;
      if (index === activeFileIndex) row.classList.add('is-active');
      const button = dataNode('button', 'file-link file-link--label', file.spec.title);
      button.type = 'button';
      button.setAttribute('aria-current', index === activeFileIndex ? 'page' : 'false');
      button.addEventListener(
        'click',
        () => {
          if (index === activeFileIndex) return;
          activeFileIndex = index;
          render();
        },
        { signal },
      );
      row.appendChild(button);
      fileList.appendChild(row);
    });
    refreshStateUi();
  }

  function render(): void {
    renderController?.abort();
    renderController = new AbortController();
    const signal = renderController.signal;
    dataForm.removeAttribute('aria-busy');
    dataForm.textContent = '';
    const file = files[activeFileIndex];
    if (!file) {
      syncDirtyState();
      return;
    }

    if (file.error) {
      const message = dataNode('div', 'form-error');
      message.textContent = `${file.error}。可以稍后重试；如果文件结构已被手动修改，请先恢复成表单可识别的结构。`;
      dataForm.appendChild(message);
      renderFileList(signal);
      syncDirtyState();
      return;
    }

    const host = {
      signal,
      expanded,
      render,
      markDirty: syncDirtyState,
    };
    const actions = dataNode('div', 'data-actions');
    actions.appendChild(dataNode('span', 'data-save-state', ''));
    const save = dataNode('button', 'btn btn--primary', '暂存改动');
    save.type = 'button';
    save.id = 'admin-data-save';
    save.addEventListener('click', saveCurrent, { signal });
    actions.appendChild(save);
    dataForm.appendChild(actions);
    renderDataFields(file, file.spec.schema, [], dataForm, host);
    renderFileList(signal);
    syncDirtyState();
  }

  async function loadFile(spec: (typeof page.files)[number]): Promise<LoadedDataFile> {
    const staged = adminStore.changeOf(spec.path);
    let source: string | null;
    let repositorySource: string | null;
    if (staged) {
      repositorySource = staged.original;
      source = staged.content ?? staged.original;
    } else {
      const remote = await getFileTextOrNull(spec.path, adminStore.state.config.branch);
      source = remote?.text ?? null;
      repositorySource = source;
    }
    if (source === null) {
      return { file: emptyFile(spec, `${spec.title}不存在`), repositorySource };
    }

    try {
      return {
        file: parseDataFile(spec, source, repositorySource ?? source),
        repositorySource,
      };
    } catch (error) {
      return {
        file: {
          spec,
          source,
          repositorySource: repositorySource ?? source,
          original: {},
          working: {},
          error: errorMessage(error),
        },
        repositorySource,
      };
    }
  }

  function saveCurrent(): void {
    if (adminStore.state.committing) return;
    const file = files[activeFileIndex];
    if (!file || file.error || Object.keys(file.working).length === 0) {
      toast('表单尚未加载完成，请检查 GitHub 连接后重试', 'error');
      return;
    }
    if (!isDataFileDirty(file)) {
      toast('没有检测到改动，不用暂存');
      return;
    }

    try {
      const serialized = serializeDataFile(file);
      const repositorySource = filesByPath.has(file.spec.path)
        ? (filesByPath.get(file.spec.path) ?? null)
        : file.repositorySource;
      adminStore.stage(file.spec.path, serialized.source, repositorySource);
      file.source = serialized.source;
      file.original = structuredClone(serialized.working);
      file.working = structuredClone(serialized.working);
      toast('已暂存，记得在右下角一次性提交');
      render();
      retakeBaseline();
    } catch (error) {
      toast(`暂存失败：${errorMessage(error)}`, 'error');
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveCurrent();
    }
  }

  cleanups.push(
    adminStore.subscribe((state) => {
      if (state.connected !== wasConnected) {
        wasConnected = state.connected;
        connectionEpoch++;
        if (!state.connected) {
          renderController?.abort();
          renderController = null;
          files = [];
          filesByPath.clear();
          activeFileIndex = 0;
          dataForm.textContent = '';
          if (fileList) fileList.textContent = '';
        }
      }
      syncDirtyState();
    }),
  );

  cleanups.push(
    whenConnected(async () => {
      const requestEpoch = connectionEpoch;
      renderFormSkeleton();
      try {
        const loadedFiles = await Promise.all(page.files.map(loadFile));
        if (requestEpoch !== connectionEpoch || !adminStore.state.connected) return;
        files = loadedFiles.map((loaded) => loaded.file);
        for (const loaded of loadedFiles) {
          filesByPath.set(loaded.file.spec.path, loaded.repositorySource);
        }
        activeFileIndex = 0;
        render();
      } catch (error) {
        if (requestEpoch !== connectionEpoch || !adminStore.state.connected) return;
        files = [];
        renderLoadError(`加载失败：${errorMessage(error)}`);
        throw error;
      }
    }),
  );

  document.addEventListener('keydown', onKeydown);
  cleanups.push(() => document.removeEventListener('keydown', onKeydown));

  return () => {
    renderController?.abort();
    for (const cleanup of cleanups) cleanup();
    dirtyControl.remove();
  };
}
