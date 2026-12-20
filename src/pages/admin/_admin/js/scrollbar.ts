// scrollbar.ts — 自定义悬浮滚动条（鼠标拖动 / 点击轨道 / 悬停定位）
// 用法：由 _admin/components/CustomScrollbar.astro 引入：import "../js/scrollbar"
// 前台 src/assets/js/ui/scrollbar.ts 的独立拷贝，各自维护。
(() => {
  const container = document.getElementById('custom-scrollbar');
  const track = document.getElementById('scrollbar-track');
  const thumb = document.getElementById('scrollbar-thumb');
  const main =
    document.getElementById('swup') ?? document.querySelector<HTMLElement>('.admin-main');
  if (!container || !track || !thumb || !main) return;

  let isDragging = false;
  let isHoveringEdge = false;
  let startY = 0;
  let startScrollTop = 0;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const HIDE_DELAY = 1500;
  const hoverWidth = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--page-gutter'),
  );

  const hasScroll = (): boolean => main.scrollHeight > main.clientHeight + 2;

  const showScrollbar = (): void => {
    container.classList.add('visible');
  };

  const scheduleHide = (): void => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!isDragging) container.classList.remove('visible');
    }, HIDE_DELAY);
  };

  // 滑块高度（只在尺寸变化时重算）与位移（每帧更新）分开：
  // scroll 回调经 rAF 合并到每帧一次，只探测主内容区高度并写 transform。
  let cachedScrollHeight = 0;
  let cachedViewportHeight = 0;
  let cachedTrackHeight = 0;
  let cachedThumbHeight = 30;
  let isFrameQueued = false;

  const recalcSizes = (): void => {
    cachedScrollHeight = main.scrollHeight;
    cachedViewportHeight = main.clientHeight;
    cachedTrackHeight = track.clientHeight;
    // 30px 下限：与 CustomScrollbar.astro 组件 CSS 各一份，同改
    cachedThumbHeight =
      cachedScrollHeight > 0
        ? Math.max(30, (cachedViewportHeight / cachedScrollHeight) * cachedTrackHeight)
        : 30;
    thumb.style.height = `${cachedThumbHeight}px`;
  };

  const updateScrollbar = (): void => {
    const scrollHeight = main.scrollHeight;
    const viewportHeight = main.clientHeight;
    const trackHeight = track.clientHeight;
    if (scrollHeight <= viewportHeight + 2) {
      container.classList.remove('visible');
      return;
    }

    // 内容高度、内容区高度或轨道高度变了：先重算滑块尺寸。
    if (
      scrollHeight !== cachedScrollHeight ||
      viewportHeight !== cachedViewportHeight ||
      trackHeight !== cachedTrackHeight
    ) {
      recalcSizes();
    }

    const docHeight = cachedScrollHeight - cachedViewportHeight;
    const thumbTravel = Math.max(0, cachedTrackHeight - cachedThumbHeight);
    const scrollTop = Math.min(Math.max(main.scrollTop, 0), docHeight);
    const thumbTop = docHeight > 0 ? (scrollTop / docHeight) * thumbTravel : 0;
    thumb.style.transform = `translateY(${thumbTop}px)`;

    showScrollbar();
    scheduleHide();
  };

  const queueScrollbarUpdate = (): void => {
    if (isFrameQueued) return;
    isFrameQueued = true;
    requestAnimationFrame(() => {
      isFrameQueued = false;
      updateScrollbar();
    });
  };

  const onMouseDown = (e: MouseEvent): void => {
    e.preventDefault();
    isDragging = true;
    startY = e.clientY;
    startScrollTop = main.scrollTop;
    document.body.style.userSelect = 'none';
    document.body.classList.add('is-dragging-scrollbar');
    thumb.classList.add('active');
    clearTimeout(hideTimer);
  };

  const onMouseMove = (e: MouseEvent): void => {
    if (!isDragging) {
      const isNearEdge = e.clientX >= window.innerWidth - hoverWidth;
      if (isNearEdge === isHoveringEdge) return;
      isHoveringEdge = isNearEdge;
      if (isNearEdge && hasScroll()) {
        clearTimeout(hideTimer);
        showScrollbar();
      } else scheduleHide();
      return;
    }
    const deltaY = e.clientY - startY;
    const docHeight = main.scrollHeight - main.clientHeight;
    const trackHeight = track.clientHeight;
    const thumbHeight = thumb.clientHeight;
    const thumbTravel = trackHeight - thumbHeight;
    if (docHeight <= 0 || thumbTravel <= 0) return;
    const scrollDelta = (deltaY / thumbTravel) * docHeight;
    main.scrollTo(0, Math.min(Math.max(startScrollTop + scrollDelta, 0), docHeight));
  };

  const onMouseUp = (): void => {
    if (!isDragging) return;
    isDragging = false;
    document.body.style.userSelect = '';
    document.body.classList.remove('is-dragging-scrollbar');
    thumb.classList.remove('active');
    scheduleHide();
  };

  container.addEventListener('mouseenter', () => {
    if (!isDragging) {
      clearTimeout(hideTimer);
      showScrollbar();
    }
  });

  container.addEventListener('mouseleave', () => {
    if (!isDragging) scheduleHide();
  });

  track.addEventListener('click', (e: MouseEvent) => {
    if (e.target === thumb) return;
    const rect = track.getBoundingClientRect();
    const clickY = e.clientY - rect.top;
    const trackHeight = track.clientHeight;
    const docHeight = main.scrollHeight - main.clientHeight;
    const thumbTravel = trackHeight - thumb.clientHeight;
    if (docHeight <= 0 || thumbTravel <= 0) return;
    const scrollTarget = Math.min(Math.max((clickY / trackHeight) * docHeight, 0), docHeight);
    main.scrollTo({ top: scrollTarget, behavior: 'smooth' });
  });

  thumb.addEventListener('mousedown', onMouseDown);
  document.addEventListener('mousemove', onMouseMove);
  document.addEventListener('mouseup', onMouseUp);
  // 在浏览器窗口外松开鼠标时 mouseup 不会派发，靠失焦兜底清理拖拽态
  window.addEventListener('blur', onMouseUp);

  main.addEventListener('scroll', queueScrollbarUpdate, { passive: true });
  window.addEventListener('resize', queueScrollbarUpdate, { passive: true });

  document.addEventListener('swup:content:replace', queueScrollbarUpdate);

  updateScrollbar();
  // 首屏字体与图片还在撑文档高度，布局稳定后补跑一次兜底
  setTimeout(updateScrollbar, 600);
})();
