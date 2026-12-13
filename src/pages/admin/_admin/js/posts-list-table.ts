// posts-list-table.ts — 文章语义表格、状态与行操作菜单渲染
// 用法：由 ./posts-list-page.ts 引入，图标取自 ../posts/list.astro 的页面模板。

import { postSelectionBlockedReason, type PostListEntry } from './posts-list-model.ts';

function makeElement<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function appendIcon(parent: HTMLElement, name: string): void {
  const template = document.getElementById('admin-posts-icons') as HTMLTemplateElement | null;
  const icon = template?.content.querySelector(`[data-post-icon="${name}"]`)?.firstElementChild;
  if (icon) parent.append(icon.cloneNode(true));
}

function editLink(entry: PostListEntry, className: string): HTMLAnchorElement {
  const link = makeElement('a', `${className} link-plain`);
  link.href = `/admin/posts/edit/?path=${encodeURIComponent(entry.path)}`;
  link.setAttribute('aria-label', `编辑 ${entry.title}`);
  return link;
}

function renderActions(entry: PostListEntry, isCommitting: boolean): HTMLElement {
  const actions = makeElement('div', 'posts-admin-row-actions');
  const edit = editLink(entry, 'posts-admin-edit');
  appendIcon(edit, 'edit');
  edit.append('编辑');
  const menu = makeElement('details', 'posts-admin-menu');
  menu.name = 'posts-admin-row-menu';
  const trigger = makeElement('summary', 'posts-admin-menu-trigger');
  trigger.title = `更多操作：${entry.title}`;
  trigger.setAttribute('aria-label', trigger.title);
  appendIcon(trigger, 'more');
  const panel = makeElement('div', 'posts-admin-menu-panel');
  const blockedReason = isCommitting ? '正在提交' : postSelectionBlockedReason(entry);
  const options = [
    {
      action: entry.pinned ? 'unpin' : 'pin',
      label: entry.pinned ? '取消置顶' : '置顶',
      icon: 'pin',
    },
    {
      action: entry.hidden ? 'show' : 'hide',
      label: entry.hidden ? '取消隐藏' : '隐藏',
      icon: 'hide',
    },
    { action: 'delete', label: '删除', icon: 'delete' },
  ];
  for (const option of options) {
    const button = makeElement('button', 'posts-admin-menu-item');
    button.type = 'button';
    button.dataset.postAction = option.action;
    button.dataset.postPath = entry.path;
    button.disabled = Boolean(blockedReason);
    button.title = blockedReason;
    appendIcon(button, option.icon);
    button.append(option.label);
    panel.append(button);
  }
  menu.append(trigger, panel);
  actions.append(edit, menu);
  return actions;
}

export function renderPostTable(
  list: HTMLTableSectionElement,
  entries: readonly PostListEntry[],
  names: ReadonlyMap<string, string>,
  selectedPaths: ReadonlySet<string>,
  isCommitting: boolean,
): void {
  const fragment = document.createDocumentFragment();
  for (const entry of entries) {
    const row = makeElement('tr', 'posts-admin-row');
    row.classList.toggle('is-selected', selectedPaths.has(entry.path));
    const selection = makeElement('td', 'posts-admin-select-cell');
    const checkbox = makeElement('input', 'posts-admin-checkbox');
    checkbox.type = 'checkbox';
    checkbox.dataset.postSelect = entry.path;
    checkbox.dataset.noDirty = '';
    checkbox.checked = selectedPaths.has(entry.path);
    checkbox.disabled = isCommitting || Boolean(postSelectionBlockedReason(entry));
    checkbox.title = postSelectionBlockedReason(entry);
    checkbox.setAttribute(
      'aria-label',
      `选择 ${entry.title}${checkbox.title ? `，${checkbox.title}` : ''}`,
    );
    selection.append(checkbox);

    const titleCell = makeElement('th', 'posts-admin-title-cell');
    titleCell.scope = 'row';
    const title = editLink(entry, 'posts-admin-title');
    title.textContent = entry.title;
    const path = makeElement(
      'span',
      'posts-admin-path',
      entry.path.replace(/^src\/content\/posts\//, ''),
    );
    path.title = entry.path;
    const subline = makeElement(
      'div',
      `posts-admin-subline${entry.tags.length ? ' posts-admin-subline--tagged' : ''}`,
    );
    if (entry.tags.length) {
      const tags = makeElement('div', 'posts-admin-tags');
      for (const tag of entry.tags) {
        const button = makeElement('button', 'posts-admin-tag', tag);
        button.type = 'button';
        button.dataset.filterTag = tag;
        button.title = `筛选标签：${tag}`;
        tags.append(button);
      }
      subline.append(path, tags);
    } else {
      subline.append(path);
    }
    titleCell.append(title, subline);

    const category = makeElement('td', 'posts-admin-category-cell');
    const categoryButton = makeElement(
      'button',
      'posts-admin-category',
      entry.category
        ? names.get(entry.category) || entry.category.split('/').pop() || entry.category
        : '根目录',
    );
    categoryButton.type = 'button';
    categoryButton.title = entry.category || '根目录';
    categoryButton.dataset.filterCategory = entry.category || '__root__';
    category.append(categoryButton);

    const status = makeElement('td', 'posts-admin-status-cell');
    const badges = makeElement('div', 'posts-admin-statuses');
    const primary = entry.isLoadFailed
      ? '读取失败'
      : entry.isDeleting
        ? '待删除'
        : entry.hidden
          ? '隐藏'
          : '公开';
    badges.append(
      makeElement(
        'span',
        `posts-admin-status${entry.isLoadFailed || entry.isDeleting ? ' posts-admin-status--danger' : ''}`,
        primary,
      ),
    );
    if (entry.isStaged && !entry.isDeleting)
      badges.append(makeElement('span', 'posts-admin-status posts-admin-status--staged', '待提交'));
    if (entry.pinned)
      badges.append(makeElement('span', 'posts-admin-status posts-admin-status--pinned', '置顶'));
    status.append(badges);

    const date = makeElement('td', 'posts-admin-date-cell');
    if (entry.date) {
      const time = makeElement('time', '', entry.date);
      time.dateTime = entry.date;
      date.append(time);
    } else date.textContent = '-';
    const actionCell = makeElement('td', 'posts-admin-action-cell');
    actionCell.append(renderActions(entry, isCommitting));
    row.append(selection, titleCell, category, status, date, actionCell);
    fragment.append(row);
  }
  list.replaceChildren(fragment);
}

export function renderPostTableMessage(list: HTMLTableSectionElement, message: string): void {
  const row = makeElement('tr', '');
  const cell = makeElement('td', 'posts-admin-empty', message);
  cell.colSpan = 6;
  row.append(cell);
  list.replaceChildren(row);
}
