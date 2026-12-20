// data-form-drag-geometry.ts — 后台集合拖拽的几何与滚动计算
// 用法：由 ./data-form-drag.ts 与 ./data-form-drag-auto-scroll.ts 引入

const SORT_HYSTERESIS_BASE = 12;
const SORT_HYSTERESIS_RATIO = 0.18;
const SORT_HYSTERESIS_MAX = 24;

const AUTO_SCROLL_BAND_RATIO = 0.16;
const AUTO_SCROLL_BAND_MIN = 72;
const AUTO_SCROLL_BAND_MAX = 120;
const AUTO_SCROLL_HYSTERESIS = 14;
const AUTO_SCROLL_MIN_SPEED = 180;
const AUTO_SCROLL_MAX_SPEED = 720;
const SCROLL_BOUNDARY_EPSILON = 1;

export interface RowMetrics {
  element: HTMLElement;
  top: number;
  bottom: number;
  height: number;
}

export type AutoScrollDirection = -1 | 0 | 1;

export interface AutoScrollResolution {
  direction: AutoScrollDirection;
  speed: number;
}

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

export function sortTargetHysteresis(dragHeight: number): number {
  return Math.min(
    Math.max(dragHeight * SORT_HYSTERESIS_RATIO, SORT_HYSTERESIS_BASE),
    SORT_HYSTERESIS_MAX,
  );
}

export function resolveSortTarget(
  centers: readonly number[],
  pointerCenter: number,
  currentTarget: number,
  hysteresis = SORT_HYSTERESIS_BASE,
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

export function targetCenters(
  metrics: readonly RowMetrics[],
  fromIndex: number,
  dragHeight: number,
): number[] {
  return metrics.map((metric, index) => {
    const top = index <= fromIndex ? metric.top : metric.bottom - dragHeight;
    return top + dragHeight / 2;
  });
}

export function draggedFinalOffset(
  metrics: readonly RowMetrics[],
  fromIndex: number,
  targetIndex: number,
  dragHeight: number,
): number {
  if (targetIndex === fromIndex) return 0;
  const targetTop =
    targetIndex < fromIndex ? metrics[targetIndex].top : metrics[targetIndex].bottom - dragHeight;
  return targetTop - metrics[fromIndex].top;
}

export function peerOffset(
  index: number,
  fromIndex: number,
  targetIndex: number,
  dragHeight: number,
): number {
  if (targetIndex > fromIndex && index > fromIndex && index <= targetIndex) return -dragHeight;
  if (targetIndex < fromIndex && index >= targetIndex && index < fromIndex) return dragHeight;
  return 0;
}
