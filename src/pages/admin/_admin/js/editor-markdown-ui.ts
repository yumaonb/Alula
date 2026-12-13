// editor-markdown-ui.ts — 后台文章编辑器的 Markdown 工作台交互
// 用法：由 editor-page.ts 创建：import { createEditorMarkdownUi } from './editor-markdown-ui'

import { byId } from './content-pages-utils';
import {
  transformMarkdown,
  type MarkdownCommand,
  type MarkdownEditResult,
} from './markdown-editor';

export type EditorMode = 'split' | 'edit' | 'preview';
type MarkdownDialogType = Extract<
  MarkdownCommand,
  { type: 'code-block' | 'link' | 'image' | 'table' | 'footnote' }
>['type'];

interface PendingMarkdownInsertion {
  start: number;
  end: number;
  type: MarkdownDialogType;
}

interface EditorMarkdownUiOptions {
  onRenderPreview: () => void;
  onSave: () => void;
  canEdit: () => boolean;
}

export interface EditorMarkdownUi {
  readonly mode: EditorMode;
  setMode(mode: EditorMode): void;
  syncCurrentLine(): void;
  executeCommand(command: MarkdownCommand): void;
  cleanup(): void;
}

const MARKDOWN_DIALOG_FIELDS: Record<MarkdownDialogType, string[]> = {
  'code-block': ['language'],
  link: ['text', 'url'],
  image: ['text', 'url'],
  table: ['columns'],
  footnote: ['footnote'],
};

function closeDialog(dialog: HTMLDialogElement | null): void {
  if (dialog?.open) dialog.close();
}

export function createEditorMarkdownUi(options: EditorMarkdownUiOptions): EditorMarkdownUi {
  const modeSplit = byId<HTMLButtonElement>('admin-editor-mode-split');
  const modeEdit = byId<HTMLButtonElement>('admin-editor-mode-edit');
  const modePreview = byId<HTMLButtonElement>('admin-editor-mode-preview');
  const markdownToolbar = byId<HTMLElement>('admin-editor-markdown-toolbar');
  const editorWorkbench = byId<HTMLElement>('admin-editor-workbench');
  const lineNumber = byId<HTMLElement>('admin-editor-line-number');
  const lineText = byId<HTMLElement>('admin-editor-line-text');
  const editorLocation = lineNumber?.closest<HTMLElement>('.content-editor-location') ?? null;
  const sourcePanel = byId<HTMLElement>('admin-editor-source-panel');
  const previewPanel = byId<HTMLElement>('admin-editor-preview-panel');
  const body = byId<HTMLTextAreaElement>('admin-editor-body');
  const previewBody = byId<HTMLElement>('admin-editor-preview-body');
  const markdownDialog = byId<HTMLDialogElement>('admin-editor-markdown-dialog');
  const markdownForm = byId<HTMLFormElement>('admin-editor-markdown-form');
  const markdownDialogHint = byId<HTMLElement>('admin-editor-markdown-dialog-hint');
  const markdownTextLabel = byId<HTMLElement>('admin-editor-markdown-text-label');
  const markdownText = byId<HTMLInputElement>('admin-editor-markdown-text');
  const markdownUrl = byId<HTMLInputElement>('admin-editor-markdown-url');
  const markdownLanguage = byId<HTMLInputElement>('admin-editor-markdown-language');
  const markdownColumns = byId<HTMLInputElement>('admin-editor-markdown-columns');
  const markdownFootnote = byId<HTMLTextAreaElement>('admin-editor-markdown-footnote');
  const markdownClose = byId<HTMLButtonElement>('admin-editor-markdown-close');
  const markdownCancel = byId<HTMLButtonElement>('admin-editor-markdown-cancel');
  const compactEditorQuery = window.matchMedia('(max-width: 1100px)');
  let mode: EditorMode = compactEditorQuery.matches ? 'edit' : 'split';
  let pendingMarkdownInsertion: PendingMarkdownInsertion | null = null;

  function sourceOffsetAtLine(source: string, lineIndex: number): number {
    if (lineIndex <= 0) return 0;
    let offset = 0;
    let currentLine = 0;
    while (currentLine < lineIndex) {
      const nextBreak = source.indexOf('\n', offset);
      if (nextBreak < 0) return source.length;
      offset = nextBreak + 1;
      currentLine++;
    }
    return offset;
  }

  function syncCurrentLine(): void {
    if (!body) return;
    const caret = Math.min(body.selectionStart, body.value.length);
    const lineStart = body.value.lastIndexOf('\n', Math.max(caret - 1, 0)) + 1;
    const nextBreak = body.value.indexOf('\n', caret);
    const lineEnd = nextBreak < 0 ? body.value.length : nextBreak;
    const currentLineIndex = body.value.slice(0, lineStart).split('\n').length - 1;
    const currentLineText = body.value.slice(lineStart, lineEnd).trim();
    if (lineNumber) lineNumber.textContent = String(currentLineIndex + 1);
    if (lineText) lineText.textContent = currentLineText || '空行';

    if (!previewBody) return;
    const blocks = previewBody.querySelectorAll<HTMLElement>('[data-source-start]');
    blocks.forEach((block) => block.classList.remove('is-source-active'));
    const matches: { block: HTMLElement; start: number; end: number }[] = [];
    blocks.forEach((block) => {
      const start = Number(block.dataset.sourceStart);
      const end = Number(block.dataset.sourceEnd);
      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start <= currentLineIndex &&
        currentLineIndex < end
      ) {
        matches.push({ block, start, end });
      }
    });
    matches.sort((left, right) => {
      const spanOrder = left.end - left.start - (right.end - right.start);
      return spanOrder || right.start - left.start;
    });
    matches[0]?.block.classList.add('is-source-active');
  }

  function setMode(nextMode: EditorMode): void {
    if (nextMode === 'split' && compactEditorQuery.matches) nextMode = 'edit';
    mode = nextMode;
    const isSplit = mode === 'split';
    const isEdit = mode === 'edit';
    const isPreview = mode === 'preview';
    modeSplit?.classList.toggle('is-active', isSplit);
    modeEdit?.classList.toggle('is-active', isEdit);
    modePreview?.classList.toggle('is-active', isPreview);
    modeSplit?.setAttribute('aria-selected', String(isSplit));
    modeEdit?.setAttribute('aria-selected', String(isEdit));
    modePreview?.setAttribute('aria-selected', String(isPreview));
    sourcePanel?.classList.toggle('is-hidden', isPreview);
    previewPanel?.classList.toggle('is-hidden', isEdit);
    markdownToolbar?.classList.toggle('is-hidden', isPreview);
    editorLocation?.classList.toggle('is-hidden', isPreview);
    editorWorkbench?.classList.toggle('is-split', isSplit);
    sourcePanel?.setAttribute(
      'aria-labelledby',
      isSplit ? 'admin-editor-mode-split' : 'admin-editor-mode-edit',
    );
    if (isSplit || isPreview) options.onRenderPreview();
    syncCurrentLine();
  }

  function applyMarkdownResult(result: MarkdownEditResult): void {
    if (!body) return;
    body.value = result.value;
    body.setSelectionRange(result.selectionStart, result.selectionEnd);
    body.dispatchEvent(new Event('input', { bubbles: true }));
    body.focus();
    syncCurrentLine();
  }

  function executeCommand(command: MarkdownCommand): void {
    if (!body || !options.canEdit()) return;
    applyMarkdownResult(
      transformMarkdown(body.value, body.selectionStart, body.selectionEnd, command),
    );
  }

  function commandFromToolbarButton(button: HTMLButtonElement): MarkdownCommand | null {
    const type = button.dataset.markdownCommand;
    switch (type) {
      case 'bold':
      case 'italic':
      case 'strike':
      case 'inline-code':
      case 'paragraph':
      case 'quote':
      case 'unordered-list':
      case 'ordered-list':
      case 'task-list':
      case 'horizontal-rule':
        return { type };
      case 'heading': {
        const level = Number(button.dataset.markdownLevel);
        if (!Number.isInteger(level) || level < 1 || level > 6) return null;
        return { type, level: level as 1 | 2 | 3 | 4 | 5 | 6 };
      }
      case 'code-block':
      case 'link':
      case 'image':
      case 'table':
      case 'footnote':
      default:
        return null;
    }
  }

  function markdownCommandFromDialog(type: MarkdownDialogType): MarkdownCommand {
    switch (type) {
      case 'code-block':
        return { type, language: markdownLanguage?.value ?? '' };
      case 'link':
        return { type, text: markdownText?.value ?? '', url: markdownUrl?.value ?? '' };
      case 'image':
        return { type, alt: markdownText?.value ?? '', url: markdownUrl?.value ?? '' };
      case 'table':
        return { type, columns: Number(markdownColumns?.value ?? 3) };
      case 'footnote':
        return { type, text: markdownFootnote?.value ?? '' };
    }
  }

  function restoreMarkdownSelection(): void {
    if (!pendingMarkdownInsertion || !body) return;
    body.focus({ preventScroll: true });
    body.setSelectionRange(pendingMarkdownInsertion.start, pendingMarkdownInsertion.end);
    pendingMarkdownInsertion = null;
    syncCurrentLine();
  }

  function openMarkdownDialog(type: MarkdownDialogType): void {
    if (!body || !markdownDialog || !options.canEdit()) return;
    const selectedText = body.value.slice(body.selectionStart, body.selectionEnd);
    pendingMarkdownInsertion = {
      start: body.selectionStart,
      end: body.selectionEnd,
      type,
    };
    markdownForm?.reset();
    const visibleFields = new Set(MARKDOWN_DIALOG_FIELDS[type]);
    for (const field of markdownDialog.querySelectorAll<HTMLElement>('[data-markdown-field]')) {
      field.classList.toggle('is-hidden', !visibleFields.has(field.dataset.markdownField ?? ''));
    }
    if (markdownText) {
      markdownText.value = selectedText.replace(/[\r\n]+/g, ' ').trim();
      markdownText.placeholder = type === 'image' ? '图片说明' : '链接文字';
    }
    if (markdownTextLabel)
      markdownTextLabel.textContent = type === 'image' ? '图片说明' : '链接文字';
    if (markdownUrl) {
      markdownUrl.placeholder = type === 'image' ? './images/image.webp' : 'https://example.com';
    }
    if (markdownFootnote) markdownFootnote.value = selectedText.trim();
    if (markdownColumns) markdownColumns.value = '3';
    if (markdownDialogHint) {
      markdownDialogHint.textContent =
        type === 'code-block'
          ? '可先选中文字，再填写代码语言。'
          : type === 'table'
            ? '在当前光标位置插入一张可继续编辑的表格。'
            : type === 'footnote'
              ? '在光标处插入脚注标记，并在文末添加定义。'
              : '选中的文字会自动带入对应字段。';
    }
    markdownDialog.showModal();
    const focusTarget =
      type === 'code-block'
        ? markdownLanguage
        : type === 'table'
          ? markdownColumns
          : type === 'footnote'
            ? markdownFootnote
            : markdownText;
    focusTarget?.focus();
  }

  function onToolbarClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element) || !markdownToolbar?.contains(target)) return;
    const button = target.closest<HTMLButtonElement>('[data-markdown-command]');
    if (!button || button.disabled || !markdownToolbar.contains(button)) return;
    const command = commandFromToolbarButton(button);
    if (command) {
      executeCommand(command);
      return;
    }
    const type = button.dataset.markdownCommand;
    if (
      type === 'code-block' ||
      type === 'link' ||
      type === 'image' ||
      type === 'table' ||
      type === 'footnote'
    ) {
      openMarkdownDialog(type);
    }
  }

  function onDialogSubmit(event: SubmitEvent): void {
    event.preventDefault();
    const pending = pendingMarkdownInsertion;
    if (!pending || !body || !options.canEdit()) return;
    const result = transformMarkdown(
      body.value,
      pending.start,
      pending.end,
      markdownCommandFromDialog(pending.type),
    );
    pendingMarkdownInsertion = null;
    closeDialog(markdownDialog);
    applyMarkdownResult(result);
  }

  function onDialogBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) closeDialog(markdownDialog);
  }

  function selectPreviewSource(startLine: number, endLine: number): void {
    if (!body) return;
    if (mode === 'preview') setMode(compactEditorQuery.matches ? 'edit' : 'split');
    const start = sourceOffsetAtLine(body.value, startLine);
    const end = sourceOffsetAtLine(body.value, Math.max(startLine + 1, endLine));
    body.focus({ preventScroll: true });
    body.setSelectionRange(start, end);
    const computedLineHeight = Number.parseFloat(getComputedStyle(body).lineHeight);
    if (Number.isFinite(computedLineHeight)) {
      body.scrollTop = Math.max(0, startLine * computedLineHeight - body.clientHeight / 3);
    }
    syncCurrentLine();
  }

  function onPreviewClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const block = target.closest<HTMLElement>('[data-source-start]');
    if (!block || !previewBody?.contains(block)) return;
    event.preventDefault();
    const start = Number(block.dataset.sourceStart);
    const end = Number(block.dataset.sourceEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) return;
    selectPreviewSource(start, end);
  }

  function onCompactChange(): void {
    const isCompact = compactEditorQuery.matches;
    if (modeSplit) {
      modeSplit.disabled = isCompact;
      modeSplit.classList.toggle('is-hidden', isCompact);
    }
    if (isCompact && mode === 'split') setMode('edit');
  }

  function onKeydown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      options.onSave();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && document.activeElement === body) {
      const key = event.key.toLowerCase();
      if (key === 'b' && !event.shiftKey) {
        event.preventDefault();
        executeCommand({ type: 'bold' });
      } else if (key === 'i' && !event.shiftKey) {
        event.preventDefault();
        executeCommand({ type: 'italic' });
      } else if (key === 'k' && event.shiftKey) {
        event.preventDefault();
        executeCommand({ type: 'strike' });
      }
    }
  }

  const onSplitClick = (): void => setMode('split');
  const onEditClick = (): void => setMode('edit');
  const onPreviewModeClick = (): void => setMode('preview');
  const onSelectionChange = (): void => syncCurrentLine();
  const onDialogClose = (): void => restoreMarkdownSelection();
  const onDialogDismiss = (): void => closeDialog(markdownDialog);

  modeSplit?.addEventListener('click', onSplitClick);
  modeEdit?.addEventListener('click', onEditClick);
  modePreview?.addEventListener('click', onPreviewModeClick);
  markdownToolbar?.addEventListener('click', onToolbarClick);
  previewBody?.addEventListener('click', onPreviewClick);
  body?.addEventListener('keyup', onSelectionChange);
  body?.addEventListener('mouseup', onSelectionChange);
  body?.addEventListener('select', onSelectionChange);
  markdownForm?.addEventListener('submit', onDialogSubmit);
  markdownClose?.addEventListener('click', onDialogDismiss);
  markdownCancel?.addEventListener('click', onDialogDismiss);
  markdownDialog?.addEventListener('close', onDialogClose);
  markdownDialog?.addEventListener('click', onDialogBackdrop);
  compactEditorQuery.addEventListener('change', onCompactChange);
  document.addEventListener('keydown', onKeydown);
  onCompactChange();
  setMode(mode);

  return {
    get mode() {
      return mode;
    },
    setMode,
    syncCurrentLine,
    executeCommand,
    cleanup() {
      modeSplit?.removeEventListener('click', onSplitClick);
      modeEdit?.removeEventListener('click', onEditClick);
      modePreview?.removeEventListener('click', onPreviewModeClick);
      markdownToolbar?.removeEventListener('click', onToolbarClick);
      previewBody?.removeEventListener('click', onPreviewClick);
      body?.removeEventListener('keyup', onSelectionChange);
      body?.removeEventListener('mouseup', onSelectionChange);
      body?.removeEventListener('select', onSelectionChange);
      markdownForm?.removeEventListener('submit', onDialogSubmit);
      markdownClose?.removeEventListener('click', onDialogDismiss);
      markdownCancel?.removeEventListener('click', onDialogDismiss);
      markdownDialog?.removeEventListener('close', onDialogClose);
      markdownDialog?.removeEventListener('click', onDialogBackdrop);
      compactEditorQuery.removeEventListener('change', onCompactChange);
      document.removeEventListener('keydown', onKeydown);
    },
  };
}
