// data-form-state.ts — 数据表单路径操作、排序、校验与无损字面量写回
// 用法：由 ./data-form.ts 与 ./data-form-fields.ts 引入

import type { DataField, DataFileSpec } from './data-schemas';
import { extractExport, replaceLiteral } from './ts-literal.ts';

export type DataPath = (string | number)[];
export type KeyedDataField = Exclude<DataField, { kind: 'group' }>;

export interface DataFileState {
  spec: DataFileSpec;
  source: string;
  repositorySource: string;
  original: Record<string, unknown>;
  working: Record<string, unknown>;
  error: string | null;
}

function isObject(value: unknown): value is Record<string | number, unknown> {
  return value !== null && typeof value === 'object';
}

export function readDataPath(value: unknown, path: DataPath): unknown {
  let current = value;
  for (const step of path) {
    if (!isObject(current) || !Object.hasOwn(current, step)) return undefined;
    current = current[step];
  }
  return current;
}

export function writeDataPath(value: Record<string, unknown>, path: DataPath, next: unknown): void {
  if (path.length === 0) throw new Error('字段路径不能为空');
  if (path.some((step) => ['__proto__', 'constructor', 'prototype'].includes(String(step)))) {
    throw new Error('字段路径包含保留名称');
  }
  let current: Record<string | number, unknown> = value;
  for (let index = 0; index < path.length - 1; index++) {
    const step = path[index];
    const child = Object.hasOwn(current, step) ? current[step] : undefined;
    // 容器由下一段路径决定，缺失的列表项仍能按原结构写回。
    if (!isObject(child)) current[step] = typeof path[index + 1] === 'number' ? [] : {};
    current = current[step] as Record<string | number, unknown>;
  }
  current[path[path.length - 1]] = next;
}

export function moveDataItemTo(value: unknown, index: number, target: number): unknown {
  const entries = Array.isArray(value) ? [...value] : isObject(value) ? Object.entries(value) : [];
  if (!Number.isInteger(index) || !Number.isInteger(target)) return value;
  if (index < 0 || target < 0 || index >= entries.length || target >= entries.length) return value;
  const [item] = entries.splice(index, 1);
  entries.splice(target, 0, item);
  return Array.isArray(value) ? entries : Object.fromEntries(entries);
}

export function moveDataIndex(index: number, fromIndex: number, targetIndex: number): number {
  if (!Number.isInteger(index) || !Number.isInteger(fromIndex) || !Number.isInteger(targetIndex)) {
    return index;
  }
  if (index === fromIndex) return targetIndex;
  if (fromIndex < targetIndex && index > fromIndex && index <= targetIndex) return index - 1;
  if (targetIndex < fromIndex && index >= targetIndex && index < fromIndex) return index + 1;
  return index;
}

export function dataExportEntries(fields: DataField[]): KeyedDataField[] {
  return fields.flatMap((field) =>
    field.kind === 'group' ? dataExportEntries(field.fields) : [field],
  );
}

export function isDataFieldVisible(field: DataField, value: unknown): boolean {
  return (
    !field.visibleWhen || readDataPath(value, [field.visibleWhen.key]) === field.visibleWhen.value
  );
}

export function createDataItem(fields: DataField[]): Record<string, unknown> {
  const holder: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.kind === 'group') {
      Object.assign(holder, createDataItem(field.fields));
      continue;
    }
    if (field.kind === 'object') holder[field.key] = createDataItem(field.fields);
    else if (field.kind === 'record') holder[field.key] = {};
    else if (['list', 'strings', 'tags'].includes(field.kind)) holder[field.key] = [];
    else if (field.kind === 'toggle') holder[field.key] = false;
    else if (field.kind === 'number') holder[field.key] = field.min ?? 0;
    else if (field.kind === 'select') holder[field.key] = field.options[0]?.value ?? '';
    else holder[field.key] = '';
  }
  return holder;
}

function orderedEqual(first: unknown, second: unknown): boolean {
  if (Object.is(first, second)) return true;
  if (!isObject(first) || !isObject(second) || Array.isArray(first) !== Array.isArray(second)) {
    return false;
  }
  const keys = Object.keys(first);
  const otherKeys = Object.keys(second);
  return (
    keys.length === otherKeys.length &&
    keys.every((key, index) => key === otherKeys[index] && orderedEqual(first[key], second[key]))
  );
}

export function isDataFileDirty(file: DataFileState): boolean {
  return !orderedEqual(file.working, file.original);
}

export function parseDataFile(
  spec: DataFileSpec,
  source: string,
  repositorySource = source,
): DataFileState {
  const original: Record<string, unknown> = {};
  for (const field of dataExportEntries(spec.schema)) {
    const entry = extractExport(source, field.key);
    if (!entry) throw new Error(`无法读取「${spec.title}」的 ${field.key}`);
    original[field.key] = entry.value;
  }
  return {
    spec,
    source,
    repositorySource,
    original,
    working: structuredClone(original),
    error: null,
  };
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isObject(value) || Array.isArray(value)) throw new Error(`「${label}」的数据结构不是对象`);
  return value;
}

function prepareFields(
  fields: DataField[],
  holder: Record<string, unknown>,
  original: Record<string, unknown>,
): void {
  for (const field of fields) {
    if (!isDataFieldVisible(field, holder)) continue;
    if (field.kind === 'group') {
      prepareFields(field.fields, holder, original);
      continue;
    }
    const value = holder[field.key];
    const before = original[field.key];
    if ((field.kind === 'text' || field.kind === 'textarea') && field.optional && value === '') {
      delete holder[field.key];
      continue;
    }
    if (
      (field.kind === 'text' || field.kind === 'textarea') &&
      field.optional &&
      value === undefined
    ) {
      continue;
    }
    if (field.kind === 'object') {
      prepareFields(
        field.fields,
        requireRecord(value, field.title ?? field.key),
        isObject(before) ? before : {},
      );
    } else if (field.kind === 'record') {
      const record = requireRecord(value, field.title ?? field.key);
      const baseline = requireRecord(before, field.title ?? field.key);
      const keys = Object.keys(record);
      if (
        keys.length !== Object.keys(baseline).length ||
        keys.some((key) => !Object.hasOwn(baseline, key))
      ) {
        throw new Error('导航功能标识不可添加、删除或修改');
      }
      for (const [key, item] of Object.entries(record)) {
        if (!field.fixedKeys.includes(key)) continue;
        prepareFields(
          field.fields,
          requireRecord(item, key),
          isObject(baseline[key]) ? baseline[key] : {},
        );
      }
    } else if (field.kind === 'list') {
      if (!Array.isArray(value)) throw new Error(`「${field.title ?? field.label}」需要是列表`);
      value.forEach((item, index) =>
        prepareFields(
          field.fields,
          requireRecord(item, `第 ${index + 1} 项`),
          Array.isArray(before) && isObject(before[index]) ? before[index] : {},
        ),
      );
    } else if (field.kind === 'number') {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (field.min !== undefined && value < field.min) ||
        (field.max !== undefined && value > field.max)
      ) {
        throw new Error(`「${field.label}」需要填写范围内的有效数字`);
      }
    } else if (field.kind === 'strings' || field.kind === 'tags') {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
        throw new Error(`「${field.label}」不能包含空条目`);
      }
    } else if (field.kind === 'toggle') {
      if (typeof value !== 'boolean') throw new Error(`「${field.label}」需要是开关值`);
    } else if (typeof value !== 'string') {
      throw new Error(`「${field.label}」需要填写文本`);
    } else if (
      field.kind === 'select' &&
      value !== before &&
      !field.options.some((option) => option.value === value)
    ) {
      throw new Error(`「${field.label}」请选择已有选项`);
    }
  }
}

export function serializeDataFile(file: DataFileState): {
  source: string;
  working: Record<string, unknown>;
} {
  const working = structuredClone(file.working);
  prepareFields(file.spec.schema, working, file.original);
  let source = file.source;
  for (const field of dataExportEntries(file.spec.schema)) {
    const next = replaceLiteral(source, field.key, working[field.key]);
    if (next === null) throw new Error(`无法写回「${file.spec.title}」的 ${field.key}`);
    source = next;
  }
  return { source, working };
}
