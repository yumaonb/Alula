// data-form-fields.ts — 数据字段、条件分区与范围控件的渲染
// 用法：由 ./data-form.ts 引入 renderDataFields

import type { DataField } from './data-schemas';
import type { DataFileState, DataPath } from './data-form-state';
import { isDataFieldVisible, readDataPath, writeDataPath } from './data-form-state';
import { dataNode } from './data-form-dom';
import { renderDataCollection, renderDataStrings } from './data-form-collections';

export interface DataRenderHost {
  signal: AbortSignal;
  expanded: Set<string>;
  render: () => void;
  markDirty: () => void;
}

export function focusDataControl(path: DataPath): void {
  const serializedPath = JSON.stringify(path);
  const control = [...document.querySelectorAll<HTMLElement>('[data-data-field-path]')].find(
    (element) => element.dataset.dataFieldPath === serializedPath,
  );
  control?.focus();
}

type ScalarField = Extract<
  DataField,
  {
    kind: 'text' | 'textarea' | 'number' | 'date' | 'toggle' | 'select' | 'tags';
  }
>;

function renderScalar(
  file: DataFileState,
  field: ScalarField,
  path: DataPath,
  host: DataRenderHost,
): HTMLElement {
  const valuePath = [...path, field.key];
  const current = readDataPath(file.working, valuePath);
  const wrapper = dataNode(
    'label',
    `data-field${field.kind === 'textarea' ? ' data-field--wide' : ''}`,
  );
  const label = 'optional' in field && field.optional ? `${field.label}（可选）` : field.label;
  wrapper.appendChild(dataNode('span', 'data-field-label', label));
  if (field.kind === 'toggle') {
    wrapper.className = 'data-toggle';
    const checkbox = dataNode('input', 'switch');
    checkbox.type = 'checkbox';
    checkbox.checked = current === true;
    checkbox.dataset.dataFieldPath = JSON.stringify(valuePath);
    if (field.tooltip) checkbox.title = field.tooltip;
    checkbox.addEventListener(
      'change',
      () => {
        writeDataPath(file.working, valuePath, checkbox.checked);
        host.markDirty();
      },
      { signal: host.signal },
    );
    wrapper.appendChild(checkbox);
    return wrapper;
  }

  let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  if (field.kind === 'textarea') {
    input = dataNode('textarea', 'input');
    input.rows = field.rows ?? 3;
    input.value = typeof current === 'string' ? current : '';
    input.placeholder = field.placeholder ?? '';
  } else if (field.kind === 'select') {
    input = dataNode('select', 'input');
    const options = [...field.options];
    if (typeof current === 'string' && !options.some((option) => option.value === current)) {
      options.unshift({ value: current, label: `${current}（当前值）` });
    }
    for (const option of options) {
      const node = dataNode('option', '', option.label);
      node.value = option.value;
      input.appendChild(node);
    }
    input.value = typeof current === 'string' ? current : '';
  } else {
    input = dataNode('input', 'input');
    input.type = field.kind === 'date' ? 'date' : field.kind === 'number' ? 'number' : 'text';
    input.value =
      field.kind === 'tags' && Array.isArray(current)
        ? current.join(', ')
        : typeof current === 'number' || typeof current === 'string'
          ? String(current)
          : '';
    if ('placeholder' in field) input.placeholder = field.placeholder ?? '';
    if (field.kind === 'number') {
      if (field.min !== undefined) input.min = String(field.min);
      if (field.max !== undefined) input.max = String(field.max);
      if (field.step !== undefined) input.step = String(field.step);
    }
  }
  input.autocomplete = 'off';
  input.dataset.dataFieldPath = JSON.stringify(valuePath);
  if (field.tooltip) input.title = field.tooltip;
  const saveValue = () => {
    const next =
      field.kind === 'number'
        ? input.value.trim() === ''
          ? NaN
          : Number(input.value)
        : field.kind === 'tags'
          ? input.value
              .split(/[,，]/)
              .map((item) => item.trim())
              .filter(Boolean)
          : input.value;
    writeDataPath(file.working, valuePath, next);
    host.markDirty();
    if (field.rerenderOnChange) {
      host.render();
      focusDataControl(valuePath);
    }
  };
  input.addEventListener(field.kind === 'select' ? 'change' : 'input', saveValue, {
    signal: host.signal,
  });
  if (field.kind === 'number' && field.slider) {
    const range = dataNode('input', 'data-range');
    range.type = 'range';
    range.min = String(field.min ?? 0);
    range.max = String(field.max ?? 1);
    range.step = String(field.step ?? 0.05);
    range.value = input.value;
    range.setAttribute('aria-label', field.label);
    range.dataset.dataFieldPath = JSON.stringify(valuePath);
    range.dataset.noDirty = '';
    const controls = dataNode('span', 'data-range-controls');
    range.addEventListener(
      'input',
      () => {
        input.value = range.value;
        saveValue();
      },
      { signal: host.signal },
    );
    input.addEventListener(
      'input',
      () => {
        range.value = input.value;
      },
      { signal: host.signal },
    );
    controls.append(range, input);
    wrapper.appendChild(controls);
  } else wrapper.appendChild(input);
  return wrapper;
}

export function renderDataFields(
  file: DataFileState,
  fields: DataField[],
  path: DataPath,
  container: HTMLElement,
  host: DataRenderHost,
): void {
  let grid: HTMLElement | null = null;
  const holder = readDataPath(file.working, path);
  for (const field of fields) {
    if (!isDataFieldVisible(field, holder)) continue;
    if (field.kind === 'group' || field.kind === 'object') {
      grid = null;
      const section = dataNode('section', field.title ? 'data-section' : 'data-fields');
      if (field.title) section.appendChild(dataNode('h2', 'data-section-title', field.title));
      if (field.tooltip) section.title = field.tooltip;
      const body = dataNode('div', 'data-fields');
      renderDataFields(
        file,
        field.fields,
        field.kind === 'object' ? [...path, field.key] : path,
        body,
        host,
      );
      section.appendChild(body);
      container.appendChild(section);
    } else if (field.kind === 'list' || field.kind === 'record' || field.kind === 'strings') {
      grid = null;
      container.appendChild(
        field.kind === 'strings'
          ? renderDataStrings(file, field, path, host)
          : renderDataCollection(file, field, path, host),
      );
    } else {
      if (!grid) {
        grid = dataNode('div', 'data-field-grid');
        container.appendChild(grid);
      }
      grid.appendChild(renderScalar(file, field, path, host));
    }
  }
}
