// posts-list-filters.ts — 文章列表的分类树与标签筛选草稿弹窗
// 用法：由 ./posts-list-page.ts 创建，关闭弹窗丢弃未应用的筛选。

import { contentAdmin } from './content-admin.ts';
import type { PostListQuery } from './posts-list-query.ts';

export function createPostListFilters(onApply: (categories: string[], tags: string[]) => void) {
  const dialog = document.getElementById('admin-posts-filter-dialog') as HTMLDialogElement | null;
  const categoryTree = document.getElementById('admin-posts-category-tree');
  const tagList = document.getElementById('admin-posts-tag-filter');
  const controller = new AbortController();
  let categories = new Set<string>();
  let tags = new Set<string>();

  function checkbox(value: string, label: string, kind: 'category' | 'tag'): HTMLLabelElement {
    const option = document.createElement('label');
    option.className = kind === 'tag' ? 'posts-admin-filter-tag' : 'posts-admin-filter-option';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = value;
    input.dataset.filterKind = kind;
    input.dataset.noDirty = '';
    input.checked = (kind === 'category' ? categories : tags).has(value);
    const text = document.createElement('span');
    text.textContent = label;
    option.append(input, text);
    return option;
  }

  function renderCategories(paths: Set<string>, names: ReadonlyMap<string, string>): void {
    if (!categoryTree) return;
    categoryTree.replaceChildren(checkbox('__root__', '根目录', 'category'));
    const tree = contentAdmin.buildCategoryTree(paths, new Map(names));
    function appendNodes(nodes: typeof tree, parent: HTMLElement): void {
      for (const node of nodes) {
        const item = document.createElement('div');
        item.className = 'posts-admin-filter-node';
        const option = checkbox(node.path, node.name, 'category');
        option.title = node.path;
        if (node.children.length === 0) {
          item.append(option);
          parent.append(item);
          continue;
        }
        const branch = document.createElement('details');
        branch.className = 'posts-admin-filter-branch';
        branch.open = [...categories].some(
          (path) => path === node.path || path.startsWith(`${node.path}/`),
        );
        const summary = document.createElement('summary');
        summary.textContent = `${node.name}的子分类`;
        const children = document.createElement('div');
        children.className = 'posts-admin-filter-children';
        appendNodes(node.children, children);
        branch.append(summary, children);
        item.append(option, branch);
        parent.append(item);
      }
    }
    appendNodes(tree, categoryTree);
  }

  function onChange(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    const selected = input.dataset.filterKind === 'category' ? categories : tags;
    if (input.checked) selected.add(input.value);
    else selected.delete(input.value);
  }

  function onClick(event: MouseEvent): void {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (button?.id === 'admin-posts-filter-apply') {
      onApply([...categories], [...tags]);
      dialog?.close();
      return;
    }
    if (button?.id === 'admin-posts-filter-clear') {
      categories.clear();
      tags.clear();
      for (const input of dialog?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ??
        [])
        input.checked = false;
      return;
    }
    if (
      button?.id === 'admin-posts-filter-close' ||
      button?.id === 'admin-posts-filter-cancel' ||
      event.target === dialog
    )
      dialog?.close();
  }

  dialog?.addEventListener('change', onChange, { signal: controller.signal });
  dialog?.addEventListener('click', onClick, { signal: controller.signal });

  return {
    open(
      state: PostListQuery,
      paths: Set<string>,
      names: ReadonlyMap<string, string>,
      availableTags: Set<string>,
    ) {
      if (!dialog || dialog.open) return;
      categories = new Set(state.categories);
      tags = new Set(state.tags);
      renderCategories(paths, names);
      tagList?.replaceChildren(
        ...[...availableTags]
          .sort((a, b) => a.localeCompare(b, 'zh-CN'))
          .map((tag) => checkbox(tag, tag, 'tag')),
      );
      if (tagList && availableTags.size === 0) tagList.textContent = '暂无标签';
      dialog.showModal();
    },
    dispose() {
      controller.abort();
      if (dialog?.open) dialog.close();
    },
  };
}
