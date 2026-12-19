// data-form-collections.ts — 集合摘要行、展开编辑与多层排序控件
// 用法：由 ./data-form-fields.ts 引入

import type { DataField } from './data-schemas';
import type { DataFileState, DataPath } from './data-form-state';
import { requestAdminConfirm } from './confirm-dialog';
import { createDataItem, moveDataItem, readDataPath, writeDataPath } from './data-form-state';
import { dataButton, dataNode } from './data-form-dom';
import { focusDataControl, renderDataFields, type DataRenderHost } from './data-form-fields';

type CollectionField = Extract<DataField, { kind: 'list' | 'record' }>;

function itemSummary(
  field: CollectionField,
  item: unknown,
  index: number,
): { title: string; detail: string } {
  const holder = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {};
  const title =
    field.summaryKey && typeof holder[field.summaryKey] === 'string'
      ? String(holder[field.summaryKey]).trim()
      : '';
  const detail = ['date', 'url', 'href', 'description', 'desc', 'from', 'fromWho']
    .map((key) => holder[key])
    .filter((value): value is string => typeof value === 'string' && !!value.trim());
  for (const subfield of field.fields) {
    if (subfield.kind !== 'list' && subfield.kind !== 'strings') continue;
    const items = holder[subfield.key];
    if (Array.isArray(items)) {
      const label = subfield.kind === 'list' ? (subfield.label ?? subfield.title) : subfield.label;
      detail.push(`${items.length} 项${label ?? ''}`);
    }
  }
  return { title: title || `新条目 ${index + 1}`, detail: detail.join(' · ') };
}

function pathKey(file: DataFileState, path: DataPath): string {
  return JSON.stringify([file.spec.path, ...path]);
}

function focusDataRow(key: string, detail = false): void {
  const row = [...document.querySelectorAll<HTMLElement>('[data-data-row-key]')].find(
    (element) => element.dataset.dataRowKey === key,
  );
  if (!row) return;
  if (!detail) {
    row.querySelector<HTMLButtonElement>('.data-row-summary')?.focus();
    return;
  }
  row.querySelector<HTMLElement>('[data-data-field-path]')?.focus();
}

function focusCollectionAdd(path: DataPath): void {
  const serializedPath = JSON.stringify(path);
  const button = [...document.querySelectorAll<HTMLButtonElement>('[data-data-add]')].find(
    (element) => element.dataset.dataAdd === serializedPath,
  );
  button?.focus();
}

function remapExpandedItems(
  file: DataFileState,
  expanded: Set<string>,
  path: DataPath,
  mapIndex: (index: number) => number | null,
): void {
  const prefix = [file.spec.path, ...path];
  const remapped: string[] = [];
  const removed: string[] = [];
  for (const key of [...expanded]) {
    let itemPath: unknown;
    try {
      itemPath = JSON.parse(key);
    } catch {
      continue;
    }
    if (!Array.isArray(itemPath) || !prefix.every((step, index) => itemPath[index] === step)) {
      continue;
    }
    const indexPosition = prefix.length;
    if (typeof itemPath[indexPosition] !== 'number') continue;
    const nextIndex = mapIndex(itemPath[indexPosition]);
    removed.push(key);
    if (nextIndex !== null) {
      itemPath[indexPosition] = nextIndex;
      remapped.push(JSON.stringify(itemPath));
    }
  }
  for (const key of removed) expanded.delete(key);
  for (const key of remapped) expanded.add(key);
}

function appendMoveButtons(
  parent: HTMLElement,
  value: unknown,
  index: number,
  count: number,
  write: (next: unknown, target: number) => void,
  host: DataRenderHost,
): void {
  for (const [offset, label, icon] of [
    [-1, '上移', 'up'],
    [1, '下移', 'down'],
  ] as const) {
    const button = dataButton(
      label,
      icon,
      () => write(moveDataItem(value, index, offset), index + offset),
      host.signal,
      true,
    );
    button.disabled = index + offset < 0 || index + offset >= count;
    parent.appendChild(button);
  }
}

export function renderDataCollection(
  file: DataFileState,
  field: CollectionField,
  path: DataPath,
  host: DataRenderHost,
): HTMLElement {
  const collectionPath = [...path, field.key];
  const value = readDataPath(file.working, collectionPath);
  const items =
    field.kind === 'list'
      ? (Array.isArray(value) ? value : []).map((item, index) => ({ id: index, value: item }))
      : value !== null && typeof value === 'object'
        ? Object.entries(value).map(([id, item]) => ({ id, value: item }))
        : [];
  const section = dataNode('section', 'data-collection');
  const heading = dataNode('div', 'data-collection-heading');
  heading.appendChild(
    dataNode(
      'h2',
      'data-section-title',
      `${field.label ?? field.title ?? field.key} (${items.length})`,
    ),
  );
  if (field.kind === 'list') {
    const add = dataButton(
      field.addLabel ?? '添加条目',
      'add',
      () => {
        const entries = Array.isArray(value) ? [...value] : [];
        entries.push(createDataItem(field.fields));
        writeDataPath(file.working, collectionPath, entries);
        const newKey = pathKey(file, [...collectionPath, entries.length - 1]);
        host.expanded.add(newKey);
        host.render();
        focusDataRow(newKey, true);
      },
      host.signal,
    );
    add.dataset.dataAdd = JSON.stringify(collectionPath);
    heading.appendChild(add);
  }
  section.appendChild(heading);
  if (items.length === 0) section.appendChild(dataNode('p', 'data-empty', '暂无条目'));
  const rows = dataNode('div', 'data-rows');
  items.forEach((item, index) => {
    const itemPath = [...collectionPath, item.id];
    const key = pathKey(file, itemPath);
    const row = dataNode('div', 'data-row');
    row.dataset.dataRowKey = key;
    const header = dataNode('div', 'data-row-header');
    const summary = itemSummary(field, item.value, index);
    const isKnown = field.kind === 'list' || field.fixedKeys.includes(String(item.id));
    const isExpanded = host.expanded.has(key);
    const expand = dataButton(
      summary.title,
      isKnown ? (isExpanded ? 'up' : 'down') : 'edit',
      () => {
        if (isExpanded) host.expanded.delete(key);
        else host.expanded.add(key);
        host.render();
        focusDataRow(key, !isExpanded);
      },
      host.signal,
    );
    expand.className = 'data-row-summary';
    expand.setAttribute('aria-expanded', String(isExpanded));
    expand.title = isKnown ? (isExpanded ? '收起编辑' : '展开编辑') : '保留项';
    const detailsId = `data-details-${encodeURIComponent(key)}`;
    expand.setAttribute('aria-controls', detailsId);
    const detail = dataNode('span', 'data-row-detail', summary.detail);
    expand.appendChild(detail);
    expand.appendChild(dataNode('span', '', isKnown ? (isExpanded ? '收起' : '编辑') : '保留'));
    expand.disabled = !isKnown;
    if (!isKnown) detail.textContent = '当前配置保留项';
    header.appendChild(dataNode('span', 'data-row-index', String(index + 1).padStart(2, '0')));
    header.appendChild(expand);
    const actions = dataNode('div', 'data-row-actions');
    appendMoveButtons(
      actions,
      value,
      index,
      items.length,
      (next, target) => {
        writeDataPath(file.working, collectionPath, next);
        if (field.kind === 'list') {
          remapExpandedItems(file, host.expanded, collectionPath, (expandedIndex) => {
            if (expandedIndex === index) return target;
            if (expandedIndex === target) return index;
            return expandedIndex;
          });
        }
        host.render();
        const nextId = field.kind === 'list' ? target : item.id;
        focusDataRow(pathKey(file, [...collectionPath, nextId]));
      },
      host,
    );
    if (field.kind === 'list') {
      actions.appendChild(
        dataButton(
          '删除条目',
          'delete',
          async () => {
            const shouldDelete = await requestAdminConfirm({
              title: '删除数据条目？',
              message: `确定删除「${summary.title}」吗？删除后需要提交修改才会写入仓库。`,
              confirmLabel: '删除',
              isDanger: true,
            });
            if (!shouldDelete) return;
            const entries = Array.isArray(value) ? [...value] : [];
            entries.splice(index, 1);
            writeDataPath(file.working, collectionPath, entries);
            remapExpandedItems(file, host.expanded, collectionPath, (expandedIndex) =>
              expandedIndex === index
                ? null
                : expandedIndex > index
                  ? expandedIndex - 1
                  : expandedIndex,
            );
            host.render();
            const nextIndex = Math.min(index, entries.length - 1);
            if (nextIndex >= 0) {
              focusDataRow(pathKey(file, [...collectionPath, nextIndex]));
            } else {
              focusCollectionAdd(collectionPath);
            }
          },
          host.signal,
          true,
        ),
      );
    }
    header.appendChild(actions);
    row.appendChild(header);
    const body = dataNode('div', 'data-row-body');
    body.id = detailsId;
    body.hidden = !isExpanded || !isKnown;
    if (isExpanded && isKnown) {
      renderDataFields(file, field.fields, itemPath, body, host);
      body.addEventListener(
        'input',
        () => {
          const next = itemSummary(field, readDataPath(file.working, itemPath), index);
          const title = expand.querySelector('span');
          if (title) title.textContent = next.title;
          detail.textContent = next.detail;
        },
        { signal: host.signal },
      );
      row.appendChild(body);
    }
    if (!isExpanded || !isKnown) row.appendChild(body);
    rows.appendChild(row);
  });
  section.appendChild(rows);
  return section;
}

export function renderDataStrings(
  file: DataFileState,
  field: Extract<DataField, { kind: 'strings' }>,
  path: DataPath,
  host: DataRenderHost,
): HTMLElement {
  const valuePath = [...path, field.key];
  const value = readDataPath(file.working, valuePath);
  const entries: unknown[] = Array.isArray(value) ? value : [];
  const section = dataNode('section', 'data-collection');
  const heading = dataNode('div', 'data-collection-heading');
  heading.appendChild(dataNode('h3', 'data-section-title', `${field.label} (${entries.length})`));
  const add = dataButton(
    field.addLabel ?? '添加条目',
    'add',
    () => {
      writeDataPath(file.working, valuePath, [...entries, '']);
      host.render();
      focusDataControl([...valuePath, entries.length]);
    },
    host.signal,
  );
  add.dataset.dataAdd = JSON.stringify(valuePath);
  heading.appendChild(add);
  section.appendChild(heading);
  entries.forEach((entry, index) => {
    const row = dataNode('div', 'data-string-row');
    const input = dataNode('input', 'input');
    input.type = 'text';
    input.value = typeof entry === 'string' ? entry : '';
    input.setAttribute('aria-label', `${field.label} ${index + 1}`);
    input.dataset.dataFieldPath = JSON.stringify([...valuePath, index]);
    input.placeholder = field.placeholder ?? '';
    input.title = field.tooltip ?? '';
    input.addEventListener(
      'input',
      () => {
        writeDataPath(file.working, [...valuePath, index], input.value);
        host.markDirty();
      },
      { signal: host.signal },
    );
    row.appendChild(input);
    const actions = dataNode('div', 'data-row-actions');
    appendMoveButtons(
      actions,
      entries,
      index,
      entries.length,
      (next, target) => {
        writeDataPath(file.working, valuePath, next);
        host.render();
        focusDataControl([...valuePath, target]);
      },
      host,
    );
    actions.appendChild(
      dataButton(
        `删除${field.label}`,
        'delete',
        () => {
          writeDataPath(
            file.working,
            valuePath,
            entries.filter((_, entryIndex) => entryIndex !== index),
          );
          host.render();
          const nextIndex = Math.min(index, entries.length - 2);
          if (nextIndex >= 0) focusDataControl([...valuePath, nextIndex]);
          else focusCollectionAdd(valuePath);
        },
        host.signal,
        true,
      ),
    );
    row.appendChild(actions);
    section.appendChild(row);
  });
  return section;
}
