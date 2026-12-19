// admin-save-bridge.ts — 后台常驻保存按钮与当前页保存处理器的状态桥
// 用法：文章、分类与数据页控制器登记处理器并同步禁用状态；AdminChanges.svelte 订阅并触发保存

export interface AdminSaveState {
  available: boolean;
  disabled: boolean;
}

type Listener = (state: AdminSaveState) => void;
type SaveHandler = () => void;

const listeners = new Set<Listener>();
let state: AdminSaveState = { available: false, disabled: true };
let saveHandler: SaveHandler | null = null;

export function subscribeAdminSave(listener: Listener): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

export function registerAdminSave(handler: SaveHandler): () => void {
  saveHandler = handler;
  updateAdminSaveState({ available: true, disabled: true });
  return () => {
    if (saveHandler !== handler) return;
    saveHandler = null;
    updateAdminSaveState({ available: false, disabled: true });
  };
}

export function updateAdminSaveState(partial: Partial<AdminSaveState>): void {
  const next = { ...state, ...partial };
  if (next.available === state.available && next.disabled === state.disabled) return;
  state = next;
  for (const listener of listeners) listener(state);
}

export function requestAdminSave(): void {
  if (!saveHandler || !state.available || state.disabled) return;
  saveHandler();
}
