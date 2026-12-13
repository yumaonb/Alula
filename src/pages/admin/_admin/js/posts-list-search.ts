// posts-list-search.ts — 合并文章列表搜索输入并支持生命周期清理
// 用法：由 ./posts-list-page.ts 创建搜索延迟器。

export function createPostsListSearchDebounce(render: () => void, delay = 160) {
  let timer: ReturnType<typeof setTimeout> | null = null;

  function cancel(): void {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  }

  return {
    schedule(): void {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        render();
      }, delay);
    },
    flush(): void {
      if (timer === null) return;
      cancel();
      render();
    },
    cancel,
  };
}
