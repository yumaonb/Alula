// data-form-drag.ts — 数据集合行的指针拖拽排序与滞回防抖
// 用法：由 ./data-form-collections.ts 引入 bindSortableRows

import type { AnimationPlaybackControls } from 'motion';
import { readTranslate } from './dom.ts';
import { animateLazy } from './motion.ts';

const SORT_HYSTERESIS = 6;

const SORT_DURATION = 0.18;
const SORT_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

interface RowMetrics {
  element: HTMLElement;
  top: number;
  bottom: number;
  height: number;
}

type SortCommit = (fromIndex: number, targetIndex: number) => void;

let cancelActiveDrag: (() => void) | null = null;

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  if (!Number.isFinite(index)) return 0;
  return Math.min(Math.max(Math.trunc(index), 0), length - 1);
}

export function resolveSortTarget(
  centers: readonly number[],
  pointerCenter: number,
  currentTarget: number,
  hysteresis = SORT_HYSTERESIS,
): number {
  if (centers.length === 0) return 0;
  const current = clampIndex(currentTarget, centers.length);
  let target = current;
  let bestDistance = Math.abs(pointerCenter - centers[current]);
  for (let index = 0; index < centers.length; index++) {
    const distance = Math.abs(pointerCenter - centers[index]);
    if (distance + hysteresis * 2 < bestDistance) {
      target = index;
      bestDistance = distance;
    }
  }
  return target;
}

function targetCenters(metrics: RowMetrics[], fromIndex: number, dragHeight: number): number[] {
  return metrics.map((metric, index) => {
    const top = index <= fromIndex ? metric.top : metric.bottom - dragHeight;
    return top + dragHeight / 2;
  });
}

function draggedFinalOffset(
  metrics: RowMetrics[],
  fromIndex: number,
  targetIndex: number,
  dragHeight: number,
): number {
  if (targetIndex === fromIndex) return 0;
  const targetTop =
    targetIndex < fromIndex ? metrics[targetIndex].top : metrics[targetIndex].bottom - dragHeight;
  return targetTop - metrics[fromIndex].top;
}

function peerOffset(
  index: number,
  fromIndex: number,
  targetIndex: number,
  dragHeight: number,
): number {
  if (targetIndex > fromIndex && index > fromIndex && index <= targetIndex) return -dragHeight;
  if (targetIndex < fromIndex && index >= targetIndex && index < fromIndex) return dragHeight;
  return 0;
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
    const handle: HTMLButtonElement = target;

    event.preventDefault();
    handle.focus({ preventScroll: true });
    cancelActiveDrag?.();

    const scrollY = window.scrollY;
    const metrics: RowMetrics[] = rows.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        element,
        top: rect.top + scrollY,
        bottom: rect.bottom + scrollY,
        height: rect.height,
      };
    });
    const source = metrics[index];
    const sourceRect = rows[index].getBoundingClientRect();
    const pointerId = event.pointerId;
    const startPointerDocumentY = event.clientY + scrollY;
    const grabOffset = event.clientY - sourceRect.top;
    const dragHeight = source.height;
    const centers = targetCenters(metrics, index, dragHeight);
    const controls = new Map<HTMLElement, AnimationPlaybackControls>();
    const rowTargets = new Map<HTMLElement, number>(rows.map((row) => [row, 0]));
    const container = rows[index].parentElement;
    let targetIndex = index;
    let lastClientY = event.clientY;
    let frameId: number | null = null;
    let pointerActive = true;
    let closed = false;

    document.body.classList.add('is-dragging-data');
    container?.classList.add('is-sorting');
    rows[index].classList.add('is-dragging');
    handle.classList.add('is-dragging');
    try {
      handle.setPointerCapture(pointerId);
    } catch {
      // 指针捕获失败时仍由 window 监听完成排序。
    }

    function stopPointerListeners(): void {
      pointerActive = false;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('keydown', onDocumentKeydown);
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
    }

    function removeVisualState(): void {
      for (const control of controls.values()) control.cancel();
      controls.clear();
      for (const row of rows) row.style.removeProperty('transform');
      container?.classList.remove('is-sorting');
      rows[index].classList.remove('is-dragging');
      handle.classList.remove('is-dragging');
      document.body.classList.remove('is-dragging-data');
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    }

    function closeDrag(): void {
      if (closed) return;
      closed = true;
      stopPointerListeners();
      signal.removeEventListener('abort', abortImmediate);
      handle.removeEventListener('lostpointercapture', onLostPointerCapture);
      removeVisualState();
      if (cancelActiveDrag === abortImmediate) cancelActiveDrag = null;
    }

    function abortImmediate(): void {
      closeDrag();
    }

    function animateRow(row: HTMLElement, offset: number): void {
      const current = readTranslate(row).y;
      controls.get(row)?.cancel();
      const control = animateLazy(
        row,
        { y: [current, offset] },
        { duration: SORT_DURATION, ease: SORT_EASE },
      );
      controls.set(row, control);
    }

    function applyTarget(nextTarget: number): void {
      if (nextTarget === targetIndex) return;
      targetIndex = nextTarget;
      metrics.forEach((metric, rowIndex) => {
        if (rowIndex === index) return;
        const nextOffset = peerOffset(rowIndex, index, targetIndex, dragHeight);
        if (rowTargets.get(metric.element) === nextOffset) return;
        rowTargets.set(metric.element, nextOffset);
        animateRow(metric.element, nextOffset);
      });
    }

    function applyPointer(): void {
      if (closed || !pointerActive) return;
      const pointerDocumentY = lastClientY + window.scrollY;
      const offset = pointerDocumentY - startPointerDocumentY;
      rows[index].style.transform = `translate3d(0, ${offset}px, 0)`;
      const pointerCenter = pointerDocumentY - grabOffset + dragHeight / 2;
      applyTarget(resolveSortTarget(centers, pointerCenter, targetIndex));
    }

    function schedulePointerUpdate(): void {
      if (closed || !pointerActive || frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        applyPointer();
      });
    }

    function settle(shouldCommit: boolean): void {
      if (!pointerActive) return;
      stopPointerListeners();
      if (shouldCommit && targetIndex !== index) {
        const finalOffset = draggedFinalOffset(metrics, index, targetIndex, dragHeight);
        animateRow(rows[index], finalOffset);
      } else {
        targetIndex = index;
        metrics.forEach((metric, rowIndex) => {
          if (rowIndex === index) return;
          rowTargets.set(metric.element, 0);
          animateRow(metric.element, 0);
        });
        animateRow(rows[index], 0);
      }

      const done = [...controls.values()].map((control) => control.finished.catch(() => undefined));
      void Promise.all(done).then(() => {
        if (closed) return;
        const commitTarget = targetIndex;
        const canCommit = shouldCommit && commitTarget !== index;
        closeDrag();
        if (canCommit) onCommit(index, commitTarget);
      });
    }

    function onPointerMove(moveEvent: PointerEvent): void {
      if (moveEvent.pointerId !== pointerId || !pointerActive) return;
      lastClientY = moveEvent.clientY;
      schedulePointerUpdate();
    }

    function onPointerUp(upEvent: PointerEvent): void {
      if (upEvent.pointerId !== pointerId || !pointerActive) return;
      lastClientY = upEvent.clientY;
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
      applyPointer();
      settle(true);
    }

    function onPointerCancel(cancelEvent: PointerEvent): void {
      if (cancelEvent.pointerId !== pointerId || !pointerActive) return;
      settle(false);
    }

    function onScroll(): void {
      schedulePointerUpdate();
    }

    function onWindowBlur(): void {
      settle(false);
    }

    function onDocumentKeydown(keyEvent: KeyboardEvent): void {
      if (keyEvent.key !== 'Escape' || !pointerActive) return;
      keyEvent.preventDefault();
      settle(false);
    }

    function onLostPointerCapture(lostEvent: Event): void {
      if (!(lostEvent instanceof PointerEvent) || lostEvent.pointerId !== pointerId) return;
      if (!pointerActive) return;
      settle(false);
    }

    cancelActiveDrag = abortImmediate;
    signal.addEventListener('abort', abortImmediate, { once: true });
    handle.addEventListener('lostpointercapture', onLostPointerCapture);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('keydown', onDocumentKeydown);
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
