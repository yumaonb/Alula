// data-form-drag.ts — 数据集合行的指针拖拽排序、滞回与边缘自动滚动
// 用法：由 ./data-form-collections.ts 引入 bindSortableRows

import type { AnimationPlaybackControls } from 'motion';
import { readTranslate } from './dom.ts';
import { animateLazy } from './motion.ts';

const SORT_HYSTERESIS = 12;
const SORT_HYSTERESIS_RATIO = 0.18;
const SORT_HYSTERESIS_MIN = 12;
const SORT_HYSTERESIS_MAX = 24;

const AUTO_SCROLL_EDGE_INSET = 12;
const AUTO_SCROLL_BAND_RATIO = 0.16;
const AUTO_SCROLL_BAND_MIN = 72;
const AUTO_SCROLL_BAND_MAX = 120;
const AUTO_SCROLL_HYSTERESIS = 14;
const AUTO_SCROLL_MIN_SPEED = 180;
const AUTO_SCROLL_MAX_SPEED = 720;
const AUTO_SCROLL_FIRST_FRAME = 1 / 60;
const AUTO_SCROLL_MAX_FRAME = 0.04;
const DRAG_INTENT_DISTANCE = 8;
const AUTO_SCROLL_DELAY_MS = 320;
const SCROLL_BOUNDARY_EPSILON = 1;

const SORT_DURATION = 0.18;
const SORT_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

interface RowMetrics {
  element: HTMLElement;
  top: number;
  bottom: number;
  height: number;
}

type AutoScrollDirection = -1 | 0 | 1;

interface AutoScrollResolution {
  direction: AutoScrollDirection;
  speed: number;
}

type SortCommit = (fromIndex: number, targetIndex: number) => void;

let cancelActiveDrag: (() => void) | null = null;

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  if (!Number.isFinite(index)) return 0;
  return Math.min(Math.max(Math.trunc(index), 0), length - 1);
}

export function resolveAutoScroll(
  clientY: number,
  viewportHeight: number,
  currentDirection: AutoScrollDirection = 0,
  topInset = 0,
  bottomInset = 0,
  scrollTop = Number.NaN,
  maxScrollTop = Number.NaN,
): AutoScrollResolution {
  const safeViewportHeight = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const safeTopInset = Number.isFinite(topInset) ? Math.max(0, topInset) : 0;
  const safeBottomInset = Number.isFinite(bottomInset) ? Math.max(0, bottomInset) : 0;
  const hasScrollBounds = Number.isFinite(scrollTop) && Number.isFinite(maxScrollTop);
  const safeScrollTop = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const safeMaxScrollTop = Number.isFinite(maxScrollTop)
    ? Math.max(0, maxScrollTop)
    : Number.POSITIVE_INFINITY;
  const usableHeight = safeViewportHeight - safeTopInset - safeBottomInset;
  if (!Number.isFinite(clientY) || usableHeight <= 0) return { direction: 0, speed: 0 };

  const band = Math.min(
    Math.max(usableHeight * AUTO_SCROLL_BAND_RATIO, AUTO_SCROLL_BAND_MIN),
    AUTO_SCROLL_BAND_MAX,
    usableHeight / 3,
  );
  const topLimit = safeTopInset + band;
  const bottomLimit = safeViewportHeight - safeBottomInset - band;
  let direction = currentDirection;

  if (direction === -1 && clientY > topLimit + AUTO_SCROLL_HYSTERESIS) direction = 0;
  else if (direction === 1 && clientY < bottomLimit - AUTO_SCROLL_HYSTERESIS) direction = 0;
  if (direction === 0) {
    if (clientY <= topLimit) direction = -1;
    else if (clientY >= bottomLimit) direction = 1;
  }
  if (
    hasScrollBounds &&
    ((direction === -1 && safeScrollTop <= SCROLL_BOUNDARY_EPSILON) ||
      (direction === 1 && safeScrollTop >= safeMaxScrollTop - SCROLL_BOUNDARY_EPSILON))
  ) {
    return { direction: 0, speed: 0 };
  }
  if (direction === 0) return { direction: 0, speed: 0 };

  const depth = direction === -1 ? (topLimit - clientY) / band : (clientY - bottomLimit) / band;
  const speedRatio = Math.min(Math.max(depth, 0), 1);
  return {
    direction,
    speed: AUTO_SCROLL_MIN_SPEED + speedRatio * (AUTO_SCROLL_MAX_SPEED - AUTO_SCROLL_MIN_SPEED),
  };
}

export function resolveDragRestoreOffset(
  draggedTop: number,
  sourceContentTop: number,
  viewportTop: number,
  scrollTop: number,
): number {
  return draggedTop - (viewportTop + sourceContentTop - scrollTop);
}

function sortTargetHysteresis(dragHeight: number): number {
  return Math.min(
    Math.max(dragHeight * SORT_HYSTERESIS_RATIO, SORT_HYSTERESIS_MIN),
    SORT_HYSTERESIS_MAX,
  );
}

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

export function resolveSortTarget(
  centers: readonly number[],
  pointerCenter: number,
  currentTarget: number,
  hysteresis = SORT_HYSTERESIS,
): number {
  if (centers.length === 0) return 0;
  const current = clampIndex(currentTarget, centers.length);
  let minimumGap = Number.POSITIVE_INFINITY;
  for (let index = 1; index < centers.length; index++) {
    minimumGap = Math.min(minimumGap, Math.abs(centers[index] - centers[index - 1]));
  }
  const safeHysteresis = Number.isFinite(hysteresis)
    ? Math.max(0, Math.min(hysteresis, minimumGap - 1))
    : 0;
  let target = current;
  let bestDistance = Math.abs(pointerCenter - centers[current]);
  for (let index = 0; index < centers.length; index++) {
    const distance = Math.abs(pointerCenter - centers[index]);
    if (distance + safeHysteresis < bestDistance) {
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

    const scrollContainer = findScrollableAncestor(rows[index]);
    const initialContainerRect = scrollContainer?.getBoundingClientRect();
    const initialViewportTop = initialContainerRect?.top ?? 0;
    const startScrollTop = scrollContainer?.scrollTop ?? 0;
    const metrics: RowMetrics[] = rows.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        element,
        top: rect.top - initialViewportTop + startScrollTop,
        bottom: rect.bottom - initialViewportTop + startScrollTop,
        height: rect.height,
      };
    });
    const source = metrics[index];
    const sourceRect = rows[index].getBoundingClientRect();
    const pointerId = event.pointerId;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const grabOffset = event.clientY - sourceRect.top;
    const dragHeight = source.height;
    const dragHysteresis = sortTargetHysteresis(dragHeight);
    const centers = targetCenters(metrics, index, dragHeight);
    const controls = new Map<HTMLElement, AnimationPlaybackControls>();
    const rowTargets = new Map<HTMLElement, number>(rows.map((row) => [row, 0]));
    const container = rows[index].parentElement;
    let targetIndex = index;
    let lastClientX = startClientX;
    let lastClientY = startClientY;
    let frameId: number | null = null;
    let previousFrameTime: number | null = null;
    let autoScrollDirection: AutoScrollDirection = 0;
    let autoScrollHeatStartedAt: number | null = null;
    let hasDragIntent = false;
    let placeholder: HTMLDivElement | null = null;
    const initialSourceStyle = rows[index].getAttribute('style');
    let pointerActive = true;
    let closed = false;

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
      scrollContainer?.removeEventListener('scroll', onScroll);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('keydown', onDocumentKeydown);
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
      previousFrameTime = null;
      autoScrollDirection = 0;
      autoScrollHeatStartedAt = null;
    }

    function pinDraggedRow(): void {
      if (placeholder) return;
      placeholder = document.createElement('div');
      placeholder.setAttribute('aria-hidden', 'true');
      placeholder.style.width = `${sourceRect.width}px`;
      placeholder.style.height = `${dragHeight}px`;
      placeholder.style.flex = `0 0 ${dragHeight}px`;
      rows[index].before(placeholder);
      rows[index].style.position = 'fixed';
      rows[index].style.top = `${sourceRect.top}px`;
      rows[index].style.left = `${sourceRect.left}px`;
      rows[index].style.width = `${sourceRect.width}px`;
      rows[index].style.height = `${dragHeight}px`;
      rows[index].style.margin = '0';
      rows[index].style.zIndex = '1000';
      rows[index].style.transform = 'none';
    }

    function restoreDraggedRow(offset = 0): void {
      if (!placeholder) return;
      placeholder.remove();
      placeholder = null;
      if (initialSourceStyle === null) rows[index].removeAttribute('style');
      else rows[index].setAttribute('style', initialSourceStyle);
      if (offset !== 0) rows[index].style.transform = `translate3d(0, ${offset}px, 0)`;
    }

    function removeVisualState(): void {
      for (const control of controls.values()) control.cancel();
      controls.clear();
      restoreDraggedRow();
      for (const row of rows) {
        if (row !== rows[index]) row.style.removeProperty('transform');
      }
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
      if (closed || !pointerActive || !hasDragIntent) return;
      const viewportTop = scrollContainer?.getBoundingClientRect().top ?? 0;
      const scrollTop = scrollContainer?.scrollTop ?? 0;
      const pointerContentY = lastClientY - viewportTop + scrollTop;
      rows[index].style.top = `${lastClientY - grabOffset}px`;
      const pointerCenter = pointerContentY - grabOffset + dragHeight / 2;
      applyTarget(resolveSortTarget(centers, pointerCenter, targetIndex, dragHysteresis));
    }

    function resolveFrameAutoScroll(): AutoScrollResolution {
      if (!scrollContainer) return { direction: 0, speed: 0 };
      const viewportTop = scrollContainer.getBoundingClientRect().top;
      return resolveAutoScroll(
        lastClientY - viewportTop,
        scrollContainer.clientHeight,
        autoScrollDirection,
        AUTO_SCROLL_EDGE_INSET,
        AUTO_SCROLL_EDGE_INSET,
        scrollContainer.scrollTop,
        scrollContainer.scrollHeight - scrollContainer.clientHeight,
      );
    }

    function onAnimationFrame(frameTime: number): void {
      frameId = null;
      if (closed || !pointerActive || !hasDragIntent) return;
      const previousDirection = autoScrollDirection;
      const scroll = resolveFrameAutoScroll();
      autoScrollDirection = scroll.direction;
      if (scroll.direction === 0) {
        previousFrameTime = null;
        autoScrollHeatStartedAt = null;
        applyPointer();
        return;
      }
      if (previousDirection !== scroll.direction) {
        autoScrollHeatStartedAt = null;
        previousFrameTime = null;
      }
      if (autoScrollHeatStartedAt === null) autoScrollHeatStartedAt = frameTime;
      if (frameTime - autoScrollHeatStartedAt < AUTO_SCROLL_DELAY_MS) {
        previousFrameTime = frameTime;
        applyPointer();
        schedulePointerUpdate();
        return;
      }
      if (!scrollContainer) return;
      const elapsed =
        previousFrameTime === null
          ? AUTO_SCROLL_FIRST_FRAME
          : Math.min(Math.max((frameTime - previousFrameTime) / 1000, 0), AUTO_SCROLL_MAX_FRAME);
      previousFrameTime = frameTime;
      const previousScrollTop = scrollContainer.scrollTop;
      const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
      const nextScrollTop = Math.min(
        Math.max(previousScrollTop + scroll.direction * scroll.speed * elapsed, 0),
        maxScrollTop,
      );
      scrollContainer.scrollTop = nextScrollTop;
      const hasScrolled = Math.abs(scrollContainer.scrollTop - previousScrollTop) > 0.01;
      applyPointer();
      if (hasScrolled) {
        schedulePointerUpdate();
        return;
      }
      autoScrollDirection = 0;
      autoScrollHeatStartedAt = null;
      previousFrameTime = null;
    }

    function schedulePointerUpdate(): void {
      if (closed || !pointerActive || !hasDragIntent || frameId !== null) return;
      frameId = requestAnimationFrame((frameTime) => {
        onAnimationFrame(frameTime);
      });
    }

    function beginDragIntent(): void {
      if (closed || !pointerActive || hasDragIntent) return;
      hasDragIntent = true;
      document.body.classList.add('is-dragging-data');
      container?.classList.add('is-sorting');
      rows[index].classList.add('is-dragging');
      handle.classList.add('is-dragging');
      pinDraggedRow();
      scrollContainer?.addEventListener('scroll', onScroll, { passive: true });
      applyPointer();
      schedulePointerUpdate();
    }

    function settle(shouldCommit: boolean): void {
      if (!pointerActive) return;
      stopPointerListeners();
      const viewportTop = scrollContainer?.getBoundingClientRect().top ?? 0;
      const scrollTop = scrollContainer?.scrollTop ?? 0;
      const startOffset = resolveDragRestoreOffset(
        lastClientY - grabOffset,
        source.top,
        viewportTop,
        scrollTop,
      );
      restoreDraggedRow(startOffset);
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

    function cancelDrag(): void {
      if (!pointerActive) return;
      if (!hasDragIntent) {
        closeDrag();
        return;
      }
      settle(false);
    }

    function onPointerMove(moveEvent: PointerEvent): void {
      if (moveEvent.pointerId !== pointerId || !pointerActive) return;
      lastClientX = moveEvent.clientX;
      lastClientY = moveEvent.clientY;
      if (!hasDragIntent) {
        const distance = Math.hypot(lastClientX - startClientX, lastClientY - startClientY);
        if (distance < DRAG_INTENT_DISTANCE) return;
        beginDragIntent();
        return;
      }
      schedulePointerUpdate();
    }

    function onPointerUp(upEvent: PointerEvent): void {
      if (upEvent.pointerId !== pointerId || !pointerActive) return;
      lastClientX = upEvent.clientX;
      lastClientY = upEvent.clientY;
      if (!hasDragIntent) {
        closeDrag();
        return;
      }
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
      previousFrameTime = null;
      autoScrollDirection = 0;
      autoScrollHeatStartedAt = null;
      applyPointer();
      settle(true);
    }

    function onPointerCancel(cancelEvent: PointerEvent): void {
      if (cancelEvent.pointerId !== pointerId || !pointerActive) return;
      cancelDrag();
    }

    function onScroll(): void {
      schedulePointerUpdate();
    }

    function onWindowBlur(): void {
      cancelDrag();
    }

    function onDocumentKeydown(keyEvent: KeyboardEvent): void {
      if (keyEvent.key !== 'Escape' || !pointerActive) return;
      keyEvent.preventDefault();
      cancelDrag();
    }

    function onLostPointerCapture(lostEvent: Event): void {
      if (!(lostEvent instanceof PointerEvent) || lostEvent.pointerId !== pointerId) return;
      cancelDrag();
    }

    cancelActiveDrag = abortImmediate;
    signal.addEventListener('abort', abortImmediate, { once: true });
    handle.addEventListener('lostpointercapture', onLostPointerCapture);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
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
