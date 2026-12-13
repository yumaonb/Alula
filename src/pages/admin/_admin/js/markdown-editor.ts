// markdown-editor.ts — 后台 Markdown 工具栏的纯格式化转换
// 用法：由 editor-page.ts 引入：import { transformMarkdown, type MarkdownCommand } from "./markdown-editor"

export interface MarkdownEditResult {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

export type MarkdownCommand =
  | { type: 'bold' }
  | { type: 'italic' }
  | { type: 'strike' }
  | { type: 'inline-code' }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { type: 'paragraph' }
  | { type: 'quote' }
  | { type: 'unordered-list' }
  | { type: 'ordered-list' }
  | { type: 'task-list' }
  | { type: 'code-block'; language: string }
  | { type: 'link'; text: string; url: string }
  | { type: 'image'; alt: string; url: string }
  | { type: 'table'; columns: number }
  | { type: 'horizontal-rule' }
  | { type: 'footnote'; text: string };

interface LineRange {
  start: number;
  end: number;
  text: string;
}

interface InlineFormat {
  marker: string;
  placeholder: string;
}

const MAX_TABLE_COLUMNS = 8;
function clampSelection(source: string, start: number, end: number): [number, number] {
  const safeStart = Math.min(Math.max(start, 0), source.length);
  const safeEnd = Math.min(Math.max(end, safeStart), source.length);
  return [safeStart, safeEnd];
}

function lineRangeAt(source: string, start: number, end: number): LineRange {
  const lineStart = source.lastIndexOf('\n', Math.max(start - 1, 0)) + 1;
  let effectiveEnd = end;
  if (effectiveEnd > start && source[effectiveEnd - 1] === '\n') effectiveEnd--;
  const lineEndBreak = source.indexOf('\n', Math.max(effectiveEnd, lineStart));
  const lineEnd = lineEndBreak < 0 ? source.length : lineEndBreak;
  return {
    start: lineStart,
    end: lineEnd,
    text: source.slice(lineStart, lineEnd),
  };
}

function cleanInlineText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function replaceInline(
  source: string,
  start: number,
  end: number,
  replacement: string,
  innerOffset: number,
  innerLength: number,
): MarkdownEditResult {
  return {
    value: source.slice(0, start) + replacement + source.slice(end),
    selectionStart: start + innerOffset,
    selectionEnd: start + innerOffset + innerLength,
  };
}

function toggleInlineFormat(
  source: string,
  start: number,
  end: number,
  format: InlineFormat,
): MarkdownEditResult {
  const markerLength = format.marker.length;
  const selected = source.slice(start, end);

  if (
    selected.length >= markerLength * 2 &&
    selected.startsWith(format.marker) &&
    selected.endsWith(format.marker)
  ) {
    const inner = selected.slice(markerLength, -markerLength);
    return replaceInline(source, start, end, inner, 0, inner.length);
  }

  if (
    source.slice(Math.max(start - markerLength, 0), start) === format.marker &&
    source.slice(end, end + markerLength) === format.marker
  ) {
    const inner = source.slice(start, end);
    const outerStart = start - markerLength;
    return replaceInline(source, outerStart, end + markerLength, inner, 0, inner.length);
  }

  const inner = selected || format.placeholder;
  const replacement = `${format.marker}${inner}${format.marker}`;
  return replaceInline(source, start, end, replacement, markerLength, inner.length);
}

function normalizeBlockLines(range: LineRange): string[] {
  return range.text.split('\n');
}

function stripBlockPrefix(line: string): string {
  return line.replace(/^\s*(?:#{1,6}\s+|>\s+|(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?)/, '');
}

function applyHeading(
  source: string,
  start: number,
  end: number,
  level: 1 | 2 | 3 | 4 | 5 | 6,
): MarkdownEditResult {
  const range = lineRangeAt(source, start, end);
  const lines = normalizeBlockLines(range);
  const prefix = `${'#'.repeat(level)} `;
  const nonEmpty = lines.filter((line) => line.trim());
  const isSameHeading =
    nonEmpty.length > 0 &&
    nonEmpty.every(
      (line) => /^#{1,6}\s+/.test(line) && line.match(/^#{1,6}/)?.[0] === '#'.repeat(level),
    );
  const isSingleEmpty = lines.length === 1 && !lines[0].trim();

  let transformed: string[];
  let selectedText = '';
  if (isSameHeading) {
    transformed = lines.map((line) => line.replace(/^#{1,6}\s+/, ''));
    selectedText = transformed.join('\n');
  } else {
    transformed = lines.map((line) => {
      const content = stripBlockPrefix(line) || (isSingleEmpty ? '标题' : '');
      return `${prefix}${content}`;
    });
    selectedText = isSingleEmpty
      ? '标题'
      : transformed.map((line) => line.slice(prefix.length)).join('\n');
  }

  const value = transformed.join('\n');
  const innerStart = isSameHeading ? 0 : prefix.length;
  return replaceInline(source, range.start, range.end, value, innerStart, selectedText.length);
}

function applyParagraph(source: string, start: number, end: number): MarkdownEditResult {
  const range = lineRangeAt(source, start, end);
  const transformed = normalizeBlockLines(range).map(stripBlockPrefix);
  const value = transformed.join('\n');
  return replaceInline(source, range.start, range.end, value, 0, value.length);
}

function applyLinePrefix(
  source: string,
  start: number,
  end: number,
  prefixForLine: (line: string, index: number) => string,
  detectPrefix: RegExp,
  placeholder: string,
): MarkdownEditResult {
  const range = lineRangeAt(source, start, end);
  const lines = normalizeBlockLines(range);
  const nonEmpty = lines.filter((line) => line.trim());
  const isActive = nonEmpty.length > 0 && nonEmpty.every((line) => detectPrefix.test(line));
  const isSingleEmpty = lines.length === 1 && !lines[0].trim();

  const transformed = lines.map((line, index) => {
    const content = line.replace(detectPrefix, '').trimStart();
    if (isActive) return content;
    const fallback = isSingleEmpty ? placeholder : content;
    return `${prefixForLine(fallback, index)}${fallback}`;
  });
  const value = transformed.join('\n');
  return replaceInline(source, range.start, range.end, value, 0, value.length);
}

function insertBlock(
  source: string,
  start: number,
  end: number,
  block: string,
  innerOffset = 0,
  innerLength = 0,
): MarkdownEditResult {
  const before = source.slice(0, start);
  const after = source.slice(end);
  const leading = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
  const trailing =
    after && !after.startsWith('\n\n') ? (after.startsWith('\n') ? '\n' : '\n\n') : '';
  const replacement = `${leading}${block}${trailing}`;
  return replaceInline(source, start, end, replacement, leading.length + innerOffset, innerLength);
}

function codeBlockResult(
  source: string,
  start: number,
  end: number,
  language: string,
): MarkdownEditResult {
  const selected = source.slice(start, end);
  const code = selected || '代码';
  const languageValue = cleanInlineText(language).replace(/[^\w-]/g, '');
  const opening = `\`\`\`${languageValue}`;
  const block = `${opening}\n${code}\n\`\`\``;
  return insertBlock(source, start, end, block, opening.length + 1, code.length);
}

function horizontalRuleResult(source: string, start: number, end: number): MarkdownEditResult {
  const range = lineRangeAt(source, start, end);
  if (/^(?:---|___|\*\*\*)$/.test(range.text.trim())) {
    const replacement = source.slice(0, range.start) + source.slice(range.end);
    return {
      value: replacement,
      selectionStart: range.start,
      selectionEnd: range.start,
    };
  }
  return insertBlock(source, start, end, '---');
}

function tableResult(
  source: string,
  start: number,
  end: number,
  columns: number,
): MarkdownEditResult {
  const normalizedColumns = Number.isFinite(columns) ? Math.trunc(columns) : 2;
  const columnCount = Math.min(Math.max(normalizedColumns, 1), MAX_TABLE_COLUMNS);
  const headers = Array.from({ length: columnCount }, (_, index) => `列 ${index + 1}`);
  const separators = Array.from({ length: columnCount }, () => '---');
  const cells = Array.from({ length: columnCount }, (_, index) => `内容 ${index + 1}`);
  const block = [
    `| ${headers.join(' | ')} |`,
    `| ${separators.join(' | ')} |`,
    `| ${cells.join(' | ')} |`,
  ].join('\n');
  return insertBlock(source, start, end, block, 2, headers[0].length);
}

function nextFootnoteNumber(source: string): number {
  let max = 0;
  for (const match of source.matchAll(/\[\^(\d+)\]/g)) {
    max = Math.max(max, Number(match[1]));
  }
  return max + 1;
}

function footnoteResult(
  source: string,
  start: number,
  end: number,
  text: string,
): MarkdownEditResult {
  const number = nextFootnoteNumber(source);
  const marker = `[^${number}]`;
  const body = cleanInlineText(text) || '脚注内容';
  const markedSource = `${source.slice(0, start)}${marker}${source.slice(end)}`;
  const separator = markedSource
    ? markedSource.endsWith('\n\n')
      ? ''
      : markedSource.endsWith('\n')
        ? '\n'
        : '\n\n'
    : '\n\n';
  const value = `${markedSource}${separator}${marker}: ${body}`;
  return {
    value,
    selectionStart: start,
    selectionEnd: start + marker.length,
  };
}

function linkOrImageResult(
  source: string,
  start: number,
  end: number,
  isImage: boolean,
  requestedText: string,
  requestedUrl: string,
): MarkdownEditResult {
  const selected = cleanInlineText(source.slice(start, end));
  const label = cleanInlineText(requestedText) || selected || (isImage ? '图片' : '链接文字');
  const url = cleanInlineText(requestedUrl) || (isImage ? './images/image.webp' : 'https://');
  const syntax = `${isImage ? '!' : ''}[${label}](${url})`;
  return replaceInline(source, start, end, syntax, isImage ? 2 : 1, label.length);
}

export function transformMarkdown(
  source: string,
  selectionStart: number,
  selectionEnd: number,
  command: MarkdownCommand,
): MarkdownEditResult {
  const [start, end] = clampSelection(source, selectionStart, selectionEnd);

  switch (command.type) {
    case 'bold':
      return toggleInlineFormat(source, start, end, { marker: '**', placeholder: '重点文字' });
    case 'italic':
      return toggleInlineFormat(source, start, end, { marker: '*', placeholder: '强调文字' });
    case 'strike':
      return toggleInlineFormat(source, start, end, { marker: '~~', placeholder: '删除文字' });
    case 'inline-code':
      return toggleInlineFormat(source, start, end, { marker: '`', placeholder: '代码' });
    case 'heading':
      return applyHeading(source, start, end, command.level);
    case 'paragraph':
      return applyParagraph(source, start, end);
    case 'quote':
      return applyLinePrefix(source, start, end, () => '> ', /^\s*>\s+/, '引用内容');
    case 'unordered-list':
      return applyLinePrefix(
        source,
        start,
        end,
        () => '- ',
        /^\s*[-*+]\s+(?!\[[ xX]\]\s+)/,
        '列表项',
      );
    case 'ordered-list':
      return applyLinePrefix(
        source,
        start,
        end,
        (_, index) => `${index + 1}. `,
        /^\s*\d+\.\s+/,
        '列表项',
      );
    case 'task-list':
      return applyLinePrefix(
        source,
        start,
        end,
        () => '- [ ] ',
        /^\s*[-*+]\s+\[[ xX]\]\s+/,
        '待办事项',
      );
    case 'code-block':
      return codeBlockResult(source, start, end, command.language);
    case 'link':
      return linkOrImageResult(source, start, end, false, command.text, command.url);
    case 'image':
      return linkOrImageResult(source, start, end, true, command.alt, command.url);
    case 'table':
      return tableResult(source, start, end, command.columns);
    case 'horizontal-rule':
      return horizontalRuleResult(source, start, end);
    case 'footnote':
      return footnoteResult(source, start, end, command.text);
  }
}
