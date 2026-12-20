// data-form-drag-auto-scroll.ts — 后台集合拖拽的单 rAF 边缘自动滚动控制器
// 用法：由 ./data-form-drag.ts 引入

import {
  resolveAutoScroll,
  type AutoScrollDirection,
  type AutoScrollResolution,
} from './data-form-drag-geometry.ts';

const EDGE_INSET = 12;
const HEAT_DELAY_MS = 320;
const FIRST_FRAME_SECONDS = 1 / 60;
const MAX_FRAME_SECONDS = 0.04;

interface AutoScrollOptions {
  scrollContainer: HTMLElement | null;
  getClientY: () => number;
  onPointerUpdate: () => void;
}

export interface AutoScrollController {
  start(): void;
  schedule(): void;
  stop(): void;
}

export function createAutoScrollController({
  scrollContainer,
  getClientY,
  onPointerUpdate,
}: AutoScrollOptions): AutoScrollController {
  let active = false;
  let frameId: number | null = null;
  let previousFrameTime: number | null = null;
  let direction: AutoScrollDirection = 0;
  let heatStartedAt: number | null = null;

  function resetFrameState(): void {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    previousFrameTime = null;
    direction = 0;
    heatStartedAt = null;
  }

  function resolveFrameAutoScroll(): AutoScrollResolution {
    if (!scrollContainer) return { direction: 0, speed: 0 };
    const viewportTop = scrollContainer.getBoundingClientRect().top;
    return resolveAutoScroll(
      getClientY() - viewportTop,
      scrollContainer.clientHeight,
      direction,
      EDGE_INSET,
      EDGE_INSET,
      scrollContainer.scrollTop,
      scrollContainer.scrollHeight - scrollContainer.clientHeight,
    );
  }

  function onAnimationFrame(frameTime: number): void {
    frameId = null;
    if (!active) return;
    const previousDirection = direction;
    const scroll = resolveFrameAutoScroll();
    direction = scroll.direction;
    if (direction === 0) {
      previousFrameTime = null;
      heatStartedAt = null;
      onPointerUpdate();
      return;
    }
    if (previousDirection !== direction) {
      heatStartedAt = null;
      previousFrameTime = null;
    }
    if (heatStartedAt === null) heatStartedAt = frameTime;
    if (frameTime - heatStartedAt < HEAT_DELAY_MS) {
      previousFrameTime = frameTime;
      onPointerUpdate();
      schedule();
      return;
    }
    if (!scrollContainer) return;
    const elapsed =
      previousFrameTime === null
        ? FIRST_FRAME_SECONDS
        : Math.min(Math.max((frameTime - previousFrameTime) / 1000, 0), MAX_FRAME_SECONDS);
    previousFrameTime = frameTime;
    const previousScrollTop = scrollContainer.scrollTop;
    const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
    scrollContainer.scrollTop = Math.min(
      Math.max(previousScrollTop + direction * scroll.speed * elapsed, 0),
      maxScrollTop,
    );
    const hasScrolled = Math.abs(scrollContainer.scrollTop - previousScrollTop) > 0.01;
    onPointerUpdate();
    if (hasScrolled) {
      schedule();
      return;
    }
    direction = 0;
    heatStartedAt = null;
    previousFrameTime = null;
  }

  function schedule(): void {
    if (!active || frameId !== null) return;
    frameId = requestAnimationFrame(onAnimationFrame);
  }

  function onScroll(): void {
    schedule();
  }

  function start(): void {
    if (active) return;
    active = true;
    scrollContainer?.addEventListener('scroll', onScroll, { passive: true });
    schedule();
  }

  function stop(): void {
    active = false;
    scrollContainer?.removeEventListener('scroll', onScroll);
    resetFrameState();
  }

  return { start, schedule, stop };
}
