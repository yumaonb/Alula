// confirm-dialog.ts — 后台统一的自定义确认弹窗
// 用法：import { requestAdminConfirm } from './confirm-dialog'

export interface AdminConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isDanger?: boolean;
}

type ConfirmResolver = (confirmed: boolean) => void;

let confirmResolver: ConfirmResolver | null = null;
let previousFocus: HTMLElement | null = null;

function getDialogElements(): {
  dialog: HTMLDialogElement;
  title: HTMLElement;
  message: HTMLElement;
  confirm: HTMLButtonElement;
  cancel: HTMLButtonElement;
  close: HTMLButtonElement;
} | null {
  const dialog = document.getElementById('admin-confirm-dialog');
  const title = document.getElementById('admin-confirm-title');
  const message = document.getElementById('admin-confirm-message');
  const confirm = document.getElementById('admin-confirm-accept');
  const cancel = document.getElementById('admin-confirm-cancel');
  const close = document.getElementById('admin-confirm-cancel-close');
  if (
    !(dialog instanceof HTMLDialogElement) ||
    !title ||
    !message ||
    !(confirm instanceof HTMLButtonElement) ||
    !(cancel instanceof HTMLButtonElement) ||
    !(close instanceof HTMLButtonElement)
  ) {
    return null;
  }
  return { dialog, title, message, confirm, cancel, close };
}

function finishConfirm(confirmed: boolean): void {
  const resolver = confirmResolver;
  confirmResolver = null;
  const focusTarget = previousFocus;
  previousFocus = null;
  const dialog = document.getElementById('admin-confirm-dialog');
  if (dialog instanceof HTMLDialogElement && dialog.open) dialog.close();
  resolver?.(confirmed);
  focusTarget?.focus();
}

function bindDialog(elements: ReturnType<typeof getDialogElements>): void {
  if (!elements || elements.dialog.dataset.confirmBound === 'true') return;
  elements.dialog.dataset.confirmBound = 'true';
  elements.confirm.addEventListener('click', () => finishConfirm(true));
  elements.cancel.addEventListener('click', () => finishConfirm(false));
  elements.close.addEventListener('click', () => finishConfirm(false));
  elements.dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    finishConfirm(false);
  });
  elements.dialog.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) finishConfirm(false);
  });
}

export function requestAdminConfirm(options: AdminConfirmOptions): Promise<boolean> {
  const elements = getDialogElements();
  if (!elements) {
    console.error('[admin-confirm] 自定义确认弹窗缺失');
    return Promise.resolve(false);
  }
  bindDialog(elements);
  if (confirmResolver) finishConfirm(false);
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  elements.title.textContent = options.title;
  elements.message.textContent = options.message;
  elements.confirm.textContent = options.confirmLabel ?? '确定';
  elements.cancel.textContent = options.cancelLabel ?? '取消';
  elements.close.setAttribute('aria-label', options.cancelLabel ?? '取消');
  elements.confirm.classList.toggle('admin-confirm-danger', options.isDanger === true);
  elements.dialog.showModal();
  const result = new Promise<boolean>((resolve) => {
    confirmResolver = resolve;
  });
  elements.confirm.focus();
  return result;
}
