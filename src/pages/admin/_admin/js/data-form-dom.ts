// data-form-dom.ts — 数据页节点与静态图标模板的创建工具
// 用法：由 ./data-form-fields.ts、./data-form-collections.ts 与 ./data-form.ts 引入

export function dataNode<T extends keyof HTMLElementTagNameMap>(
  tag: T,
  className = '',
  text?: string,
): HTMLElementTagNameMap[T] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function dataButton(
  label: string,
  icon: string,
  onClick: () => void,
  signal: AbortSignal,
  iconOnly = false,
): HTMLButtonElement {
  const button = dataNode('button', iconOnly ? 'btn btn--ghost data-icon-button' : 'btn btn--sm');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  const template = document.querySelector<HTMLTemplateElement>(`[data-data-icon="${icon}"]`);
  if (template) button.appendChild(template.content.cloneNode(true));
  if (!iconOnly) button.appendChild(dataNode('span', '', label));
  button.addEventListener('click', onClick, { signal });
  return button;
}
