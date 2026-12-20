// data-form-drag.ts — 后台集合行的指针拖拽排序与生命周期控制
// 用法：由 ./data-form-collections.ts 引入 bindSortableRows

import type { AnimationPlaybackControls } from 'motion';

import {
  createAutoScrollController,
  type AutoScrollController,
} from './data-form-drag-auto-scroll.ts';
import {
  draggedFinalOffset,
  peerOffset,
  resolveDragRestoreOffset,
  resolveSortTarget,
  sortTargetHysteresis,
  targetCenters,
  type RowMetrics,
} from './data-form-drag-geometry.ts';
import { readTranslate } from './dom.ts';
import { animateLazy } from './motion.ts';

const SORT_DURATION = 0.18;
const SORT_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];
const DRAG_INTENT_DISTANCE = 8;

type SortCommit = (fromIndex: number, targetIndex: number) => void;

let cancelActiveDrag: (() => void) | null = null;

function findScrollableAncestor(row: HTMLElement): HTMLElement | null {
  let current = row.parentElement;
  while (current) {
    const { overflowY } = getComputedStyle(current);
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      current.scrollHeight > current.clientHeight + 2
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function setHandleLabel(handle: HTMLButtonElement, index: number, count: number): void {
  const canSort = count > 1;
  handle.disabled = !canSort;
  handle.title = canSort ? '拖动排序，也可用方向键' : '至少需要两项才能排序';
  handle.setAttribute(
    'aria-label',
    canSort ? `拖动排序，当前第 ${index + 1} 项，共 ${count} 项` : '当前仅有一项，无需排序',
  );
  handle.setAttribute('aria-keyshortcuts', canSort ? 'ArrowUp ArrowDown Home End' : '');
}

class SortableRowDrag {
  private readonly rows: readonly HTMLElement[];
  private readonly index: number;
  private readonly handle: HTMLButtonElement;
  private readonly signal: AbortSignal;
  private readonly onCommit: SortCommit;
  private readonly scrollContainer: HTMLElement | null;
  private readonly metrics: readonly RowMetrics[];
  private readonly sourceTop: number;
  private readonly sourceRect: DOMRect;
  private readonly pointerId: number;
  private readonly startClientX: number;
  private readonly startClientY: number;
  private readonly grabOffset: number;
  private readonly dragHeight: number;
  private readonly dragHysteresis: number;
  private readonly centers: number[];
  private readonly controls = new Map<HTMLElement, AnimationPlaybackControls>();
  private readonly rowTargets: Map<HTMLElement, number>;
  private readonly container: HTMLElement | null;
  private readonly initialSourceStyle: string | null;
  private readonly autoScroll: AutoScrollController;

  private targetIndex: number;
  private lastClientX: number;
  private lastClientY: number;
  private hasDragIntent = false;
  private placeholder: HTMLDivElement | null = null;
  private pointerActive = true;
  private closed = false;

  constructor(
    rows: readonly HTMLElement[],
    index: number,
    handle: HTMLButtonElement,
    event: PointerEvent,
    signal: AbortSignal,
    onCommit: SortCommit,
  ) {
    this.rows = rows;
    this.index = index;
    this.handle = handle;
    this.signal = signal;
    this.onCommit = onCommit;
    this.scrollContainer = findScrollableAncestor(rows[index]);
    const initialContainerRect = this.scrollContainer?.getBoundingClientRect();
    const initialViewportTop = initialContainerRect?.top ?? 0;
    const startScrollTop = this.scrollContainer?.scrollTop ?? 0;
    this.metrics = rows.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        element,
        top: rect.top - initialViewportTop + startScrollTop,
        bottom: rect.bottom - initialViewportTop + startScrollTop,
        height: rect.height,
      };
    });
    const source = this.metrics[index];

    this.sourceTop = source.top;
    this.sourceRect = rows[index].getBoundingClientRect();
    this.pointerId = event.pointerId;
    this.startClientX = event.clientX;
    this.startClientY = event.clientY;
    this.grabOffset = event.clientY - this.sourceRect.top;
    this.dragHeight = source.height;
    this.dragHysteresis = sortTargetHysteresis(this.dragHeight);
    this.centers = targetCenters(this.metrics, index, this.dragHeight);
    this.rowTargets = new Map(rows.map((row) => [row, 0]));
    this.container = rows[index].parentElement;
    this.initialSourceStyle = rows[index].getAttribute('style');
    this.targetIndex = index;
    this.lastClientX = this.startClientX;
    this.lastClientY = this.startClientY;
    this.autoScroll = createAutoScrollController({
      scrollContainer: this.scrollContainer,
      getClientY: () => this.lastClientY,
      onPointerUpdate: () => this.applyPointer(),
    });
  }

  start(): void {
    try {
      this.handle.setPointerCapture(this.pointerId);
    } catch {
      // 指针捕获失败时仍由 window 监听完成排序。
    }
    cancelActiveDrag = this.abort;
    this.signal.addEventListener('abort', this.abort, { once: true });
    this.handle.addEventListener('lostpointercapture', this.onLostPointerCapture);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('keydown', this.onDocumentKeydown);
  }

  private readonly abort = (): void => {
    this.close();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId || !this.pointerActive) return;
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    if (!this.hasDragIntent) {
      const distance = Math.hypot(
        this.lastClientX - this.startClientX,
        this.lastClientY - this.startClientY,
      );
      if (distance < DRAG_INTENT_DISTANCE) return;
      this.beginDragIntent();
      return;
    }
    this.autoScroll.schedule();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId || !this.pointerActive) return;
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    if (!this.hasDragIntent) {
      this.close();
      return;
    }
    this.applyPointer();
    this.settle(true);
  };

  private readonly onPointerCancel = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId || !this.pointerActive) return;
    this.cancelDrag();
  };

  private readonly onWindowBlur = (): void => {
    this.cancelDrag();
  };

  private readonly onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this.pointerActive) return;
    event.preventDefault();
    this.cancelDrag();
  };

  private readonly onLostPointerCapture = (event: Event): void => {
    if (!(event instanceof PointerEvent) || event.pointerId !== this.pointerId) return;
    this.cancelDrag();
  };

  private stopPointerLifecycle(): void {
    if (!this.pointerActive) return;
    this.pointerActive = false;
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerCancel);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('keydown', this.onDocumentKeydown);
    this.autoScroll.stop();
  }

  private pinDraggedRow(): void {
    if (this.placeholder) return;
    this.placeholder = document.createElement('div');
    this.placeholder.setAttribute('aria-hidden', 'true');
    this.placeholder.style.width = `${this.sourceRect.width}px`;
    this.placeholder.style.height = `${this.dragHeight}px`;
    this.placeholder.style.flex = `0 0 ${this.dragHeight}px`;
    this.rows[this.index].before(this.placeholder);
    this.rows[this.index].style.position = 'fixed';
    this.rows[this.index].style.top = `${this.sourceRect.top}px`;
    this.rows[this.index].style.left = `${this.sourceRect.left}px`;
    this.rows[this.index].style.width = `${this.sourceRect.width}px`;
    this.rows[this.index].style.height = `${this.dragHeight}px`;
    this.rows[this.index].style.margin = '0';
    this.rows[this.index].style.zIndex = '1000';
    this.rows[this.index].style.transform = 'none';
  }

  private restoreSourceStyle(): void {
    if (this.initialSourceStyle === null) this.rows[this.index].removeAttribute('style');
    else this.rows[this.index].setAttribute('style', this.initialSourceStyle);
  }

  private restoreDraggedRow(offset = 0): void {
    if (!this.placeholder) return;
    this.placeholder.remove();
    this.placeholder = null;
    this.restoreSourceStyle();
    if (offset !== 0) this.rows[this.index].style.transform = `translate3d(0, ${offset}px, 0)`;
  }

  private removeVisualState(): void {
    for (const control of this.controls.values()) control.cancel();
    this.controls.clear();
    if (this.placeholder) this.restoreDraggedRow();
    else this.restoreSourceStyle();
    for (const row of this.rows) {
      if (row !== this.rows[this.index]) row.style.removeProperty('transform');
    }
    this.container?.classList.remove('is-sorting');
    this.rows[this.index].classList.remove('is-dragging');
    this.handle.classList.remove('is-dragging');
    document.body.classList.remove('is-dragging-data');
    if (this.handle.hasPointerCapture(this.pointerId)) {
      this.handle.releasePointerCapture(this.pointerId);
    }
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopPointerLifecycle();
    this.signal.removeEventListener('abort', this.abort);
    this.handle.removeEventListener('lostpointercapture', this.onLostPointerCapture);
    this.removeVisualState();
    if (cancelActiveDrag === this.abort) cancelActiveDrag = null;
  }

  private animateRow(row: HTMLElement, offset: number): void {
    const current = readTranslate(row).y;
    this.controls.get(row)?.cancel();
    const control = animateLazy(
      row,
      { y: [current, offset] },
      { duration: SORT_DURATION, ease: SORT_EASE },
    );
    this.controls.set(row, control);
  }

  private applyTarget(nextTarget: number): void {
    if (nextTarget === this.targetIndex) return;
    this.targetIndex = nextTarget;
    this.rows.forEach((row, rowIndex) => {
      if (rowIndex === this.index) return;
      const nextOffset = peerOffset(rowIndex, this.index, this.targetIndex, this.dragHeight);
      if (this.rowTargets.get(row) === nextOffset) return;
      this.rowTargets.set(row, nextOffset);
      this.animateRow(row, nextOffset);
    });
  }

  private applyPointer(): void {
    if (this.closed || !this.pointerActive || !this.hasDragIntent) return;
    const viewportTop = this.scrollContainer?.getBoundingClientRect().top ?? 0;
    const scrollTop = this.scrollContainer?.scrollTop ?? 0;
    const pointerContentY = this.lastClientY - viewportTop + scrollTop;
    this.rows[this.index].style.top = `${this.lastClientY - this.grabOffset}px`;
    const pointerCenter = pointerContentY - this.grabOffset + this.dragHeight / 2;
    this.applyTarget(
      resolveSortTarget(
        this.centers,
        pointerCenter,
        this.targetIndex,
        this.dragHysteresis,
      ),
    );
  }

  private beginDragIntent(): void {
    if (this.closed || !this.pointerActive || this.hasDragIntent) return;
    this.hasDragIntent = true;
    document.body.classList.add('is-dragging-data');
    this.container?.classList.add('is-sorting');
    this.rows[this.index].classList.add('is-dragging');
    this.handle.classList.add('is-dragging');
    this.pinDraggedRow();
    this.autoScroll.start();
    this.applyPointer();
  }

  private settle(shouldCommit: boolean): void {
    if (!this.pointerActive) return;
    this.stopPointerLifecycle();
    const viewportTop = this.scrollContainer?.getBoundingClientRect().top ?? 0;
    const scrollTop = this.scrollContainer?.scrollTop ?? 0;
    const startOffset = resolveDragRestoreOffset(
      this.lastClientY - this.grabOffset,
      this.sourceTop,
      viewportTop,
      scrollTop,
    );
    this.restoreDraggedRow(startOffset);
    if (shouldCommit && this.targetIndex !== this.index) {
      const finalOffset = draggedFinalOffset(
        this.metrics,
        this.index,
        this.targetIndex,
        this.dragHeight,
      );
      this.animateRow(this.rows[this.index], finalOffset);
    } else {
      this.targetIndex = this.index;
      this.rows.forEach((row, rowIndex) => {
        if (rowIndex === this.index) return;
        this.rowTargets.set(row, 0);
        this.animateRow(row, 0);
      });
      this.animateRow(this.rows[this.index], 0);
    }

    const done = [...this.controls.values()].map((control) =>
      control.finished.catch(() => undefined),
    );
    void Promise.all(done).then(() => {
      if (this.closed) return;
      const commitTarget = this.targetIndex;
      const canCommit = shouldCommit && commitTarget !== this.index;
      this.close();
      if (canCommit) this.onCommit(this.index, commitTarget);
    });
  }

  private cancelDrag(): void {
    if (!this.pointerActive) return;
    if (!this.hasDragIntent) {
      this.close();
      return;
    }
    this.settle(false);
  }
}

export function bindSortableRows(
  rows: readonly HTMLElement[],
  signal: AbortSignal,
  onCommit: SortCommit,
): void {
  if (signal.aborted) return;

  function startDrag(index: number, event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || rows.length < 2) return;
    const target = event.currentTarget;
    if (!(target instanceof HTMLButtonElement) || !rows.every((row) => row.isConnected)) return;

    event.preventDefault();
    target.focus({ preventScroll: true });
    cancelActiveDrag?.();
    new SortableRowDrag(rows, index, target, event, signal, onCommit).start();
  }

  rows.forEach((row, index) => {
    const handle = row.querySelector<HTMLButtonElement>('[data-data-drag-handle]');
    if (!handle) return;
    setHandleLabel(handle, index, rows.length);
    handle.addEventListener('pointerdown', (event) => startDrag(index, event), { signal });
    handle.addEventListener(
      'keydown',
      (event) => {
        let target = index;
        if (event.key === 'ArrowUp') target = index - 1;
        else if (event.key === 'ArrowDown') target = index + 1;
        else if (event.key === 'Home') target = 0;
        else if (event.key === 'End') target = rows.length - 1;
        else return;
        event.preventDefault();
        if (target < 0 || target >= rows.length || target === index) return;
        onCommit(index, target);
      },
      { signal },
    );
  });
}
