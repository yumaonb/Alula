// content-admin.ts — 后台内容页共用的解析、序列化、筛选与安全预览工具
// 用法：由页面控制器引入：import { contentAdmin } from "./content-admin"

const POSTS_PREFIX = 'src/content/posts/';
const ROOT_CATEGORY_FILTER = '__root__';
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] as const;

export interface ParsedFrontmatter {
  title: string;
  date: string;
  description: string;
  image: string;
  tags: string[];
  pinned: boolean;
  hidden: boolean;
  body: string;
}

export interface CategoryMetaResult {
  data: Record<string, unknown>;
  isValid: boolean;
}

export interface PostFilterInput {
  query: string;
  categories: readonly string[];
  tags: readonly string[];
}

export interface FilterablePost {
  path: string;
  title: string;
  description: string;
  category: string;
  tags: string[];
  bodyText: string;
}

export interface CategoryTreeNode {
  path: string;
  name: string;
  children: CategoryTreeNode[];
}

export interface PostDraft {
  title: string;
  date: string;
  description: string;
  image: string;
  tags: string[];
  pinned: boolean;
  hidden: boolean;
  body: string;
}

function unquoteValue(value: string): string {
  const text = value.trim();
  if (text.startsWith('"') && text.endsWith('"')) {
    try {
      return String(JSON.parse(text));
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}

/** 只拆分 frontmatter 里常见的行内数组；引号里的逗号保留在同一个元素里。 */
function parseInlineArray(value: string): string[] {
  const text = value.trim();
  if (!text.startsWith('[') || !text.endsWith(']')) return [];

  const items: string[] = [];
  const inner = text.slice(1, -1);
  let start = 0;
  let quote = '';
  let escaped = false;

  for (let index = 0; index < inner.length; index++) {
    const char = inner[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\' && quote === '"') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ',') {
      items.push(unquoteValue(inner.slice(start, index)));
      start = index + 1;
    }
  }

  const tail = unquoteValue(inner.slice(start));
  if (tail) items.push(tail);
  return items.filter(Boolean);
}

function normalizeDate(value: string): string {
  const text = unquoteValue(value);
  if (!text) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? text : parsed.toISOString().slice(0, 10);
}

function parseBoolean(value: string): boolean {
  return unquoteValue(value).toLowerCase() === 'true';
}

function frontmatterFields(source: string): { fields: Map<string, string>; body: string } {
  const normalized = source.replace(/^\uFEFF/, '');
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n)?/);
  if (!match) return { fields: new Map(), body: normalized };

  const fields = new Map<string, string>();
  const lines = match[1].split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const separator = line.indexOf(':');
    if (separator < 0) continue;

    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!key) continue;

    if (value) {
      fields.set(key, value);
      continue;
    }

    const values: string[] = [];
    while (index + 1 < lines.length) {
      const next = lines[index + 1].trim();
      if (!next.startsWith('- ')) break;
      values.push(unquoteValue(next.slice(2)));
      index++;
    }
    if (values.length > 0)
      fields.set(key, `[${values.map((item) => JSON.stringify(item)).join(',')}]`);
  }

  return { fields, body: normalized.slice(match[0].length) };
}

function parseFrontmatter(source: string): ParsedFrontmatter {
  const { fields, body } = frontmatterFields(source);
  const tagsValue = fields.get('tags') ?? '';
  return {
    title: unquoteValue(fields.get('title') ?? ''),
    date: normalizeDate(fields.get('date') ?? ''),
    description: unquoteValue(fields.get('description') ?? ''),
    image: unquoteValue(fields.get('image') ?? ''),
    tags: parseInlineArray(tagsValue),
    pinned: parseBoolean(fields.get('pinned') ?? 'false'),
    hidden: parseBoolean(fields.get('hidden') ?? 'false'),
    body,
  };
}

function parseCategoryMeta(source: string | null): CategoryMetaResult {
  const text = (source ?? '').trim();
  if (!text) return { data: {}, isValid: true };

  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { data: parsed as Record<string, unknown>, isValid: true };
    }
    return { data: {}, isValid: false };
  } catch {
    return { data: {}, isValid: false };
  }
}

function serializeCategoryMeta(
  source: string | null,
  name: string,
  description: string,
): string | null {
  const parsed = parseCategoryMeta(source);
  if (!parsed.isValid) return null;

  const data = { ...parsed.data };
  const nextName = name.trim();
  const nextDescription = description.trim();
  if (nextName) data.name = nextName;
  else delete data.name;
  if (nextDescription) data.description = nextDescription;
  else delete data.description;
  return `${JSON.stringify(data, null, 2)}\n`;
}

function normalizeCategoryPath(value: string): string | null {
  const path = value.trim().replace(/^\/+|\/+$/g, '');
  if (!path) return null;

  const segments = path.split('/');
  if (segments.some((segment) => !/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)$/.test(segment))) return null;
  return segments.join('/');
}

function categoryFilterFromSearch(search: string): string | null {
  const category = new URLSearchParams(search).get('category');
  return category ? normalizeCategoryPath(category) : null;
}

function buildCategoryPath(parentPath: string, directoryName: string): string | null {
  const normalizedDirectory = normalizeCategoryPath(directoryName);
  if (!normalizedDirectory || normalizedDirectory.includes('/')) return null;

  const parentText = parentPath.trim().replace(/^\/+|\/+$/g, '');
  const normalizedParent = parentText ? normalizeCategoryPath(parentText) : '';
  if (normalizedParent === null) return null;
  return normalizedParent ? `${normalizedParent}/${normalizedDirectory}` : normalizedDirectory;
}

function categoryPathOf(postPath: string): string {
  if (!postPath.startsWith(POSTS_PREFIX)) return '';
  const relativePath = postPath.slice(POSTS_PREFIX.length);
  const separator = relativePath.lastIndexOf('/');
  return separator < 0 ? '' : relativePath.slice(0, separator);
}

function fileStem(postPath: string): string {
  const name = postPath.split('/').pop() ?? postPath;
  return name.replace(/\.[^.]+$/, '');
}

function categoryPathsOf(categories: string[]): string[] {
  const paths = new Set<string>();
  for (const category of categories) {
    const segments = category.split('/').filter(Boolean);
    for (let index = 1; index <= segments.length; index++) {
      paths.add(segments.slice(0, index).join('/'));
    }
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}

function buildCategoryTree(
  paths: Iterable<string>,
  namesByPath: ReadonlyMap<string, string>,
): CategoryTreeNode[] {
  const nodes = new Map<string, CategoryTreeNode>();
  for (const categoryPath of paths) {
    const segments = categoryPath.split('/').filter(Boolean);
    for (let index = 1; index <= segments.length; index++) {
      const path = segments.slice(0, index).join('/');
      if (!nodes.has(path)) nodes.set(path, { path, name: '', children: [] });
    }
  }

  const roots: CategoryTreeNode[] = [];
  for (const node of nodes.values()) {
    const fallbackName = node.path.split('/').pop() ?? node.path;
    node.name = namesByPath.get(node.path)?.trim() || fallbackName;
    const parentPath = node.path.slice(0, node.path.lastIndexOf('/'));
    const parent = parentPath ? nodes.get(parentPath) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  const sortNodes = (items: CategoryTreeNode[]): void => {
    items.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
    for (const item of items) sortNodes(item.children);
  };
  sortNodes(roots);
  return roots;
}

function markdownToPlainText(markdown: string): string {
  const lines = markdown
    .replace(/\r\n/g, '\n')
    .replace(/```(?:[^\n]*)\n?/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .split('\n')
    .map((line) => {
      if (/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*$/.test(line)) return '';
      return line
        .replace(/^\s*(?:#{1,6}|>|[-*+]|(?:\d+\.))\s+/, '')
        .replace(/^\s*\[[ xX]\]\s+/, '')
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/<[^>]+>/g, '')
        .replace(/\|/g, ' ')
        .trimEnd();
    });

  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function excerpt(text: string, maxLength = 180): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, maxLength).trimEnd()}…`;
}

function matchesCategory(postCategory: string, filter: string): boolean {
  if (!filter) return true;
  if (filter === ROOT_CATEGORY_FILTER) return postCategory === '';
  return postCategory === filter || postCategory.startsWith(`${filter}/`);
}

function filterPosts<T extends FilterablePost>(posts: T[], filters: PostFilterInput): T[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return posts.filter((post) => {
    if (
      filters.categories.length > 0 &&
      !filters.categories.some((category) => matchesCategory(post.category, category))
    ) {
      return false;
    }
    if (filters.tags.length > 0 && !filters.tags.some((tag) => post.tags.includes(tag))) {
      return false;
    }
    if (!query) return true;

    const haystack = [post.title, post.path, post.description, post.tags.join(' '), post.bodyText]
      .join('\n')
      .toLocaleLowerCase();
    return haystack.includes(query);
  });
}

function normalizePostFileName(value: string): string | null {
  const name = value.trim().replace(/\.md$/i, '');
  if (!name || name.includes('/') || !/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)$/.test(name)) {
    return null;
  }
  return name;
}

function normalizeTag(value: string): string {
  return value
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 标签输入以中英文逗号、分号或换行分隔；大小写不同但文字相同的标签只保留首次写法。 */
function parseTagsInput(value: string): string[] {
  const unique = new Map<string, string>();
  for (const item of value.split(/[,，;；\n]/)) {
    const tag = normalizeTag(item);
    if (!tag) continue;
    const key = tag.toLocaleLowerCase();
    if (!unique.has(key)) unique.set(key, tag);
  }
  return [...unique.values()];
}

function formatTagsInput(value: string): string {
  return parseTagsInput(value).join(', ');
}

function imageExtensionOf(fileName: string): (typeof IMAGE_EXTENSIONS)[number] | null {
  const match = fileName.trim().match(/\.([^.]+)$/);
  if (!match) return null;
  const extension = match[1].toLowerCase();
  return IMAGE_EXTENSIONS.find((item) => item === extension) ?? null;
}

/**
 * 上传图片用稳定的安全文件名，避免中文、空格与同名覆盖。
 * uniqueToken 由调用方提供，测试可传固定值。
 */
function imageFileNameFromUpload(fileName: string, uniqueToken: string): string | null {
  const extension = imageExtensionOf(fileName);
  if (!extension) return null;
  const originalStem = fileName.trim().slice(0, -(extension.length + 1));
  const safeStem =
    originalStem
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'image';
  const safeToken =
    uniqueToken
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'upload';
  return `${safeStem}-${safeToken}.${extension}`;
}

function imageDirectoryOfPost(postPath: string): string {
  const separator = postPath.lastIndexOf('/');
  return separator < 0 ? POSTS_PREFIX + 'images' : `${postPath.slice(0, separator)}/images`;
}

function imageMarkdownPath(imageFileName: string): string {
  return `./images/${imageFileName}`;
}

function imageFileNameFromReference(value: string): string | null {
  let candidate = value.trim();
  if (candidate.startsWith('<') && candidate.endsWith('>')) {
    candidate = candidate.slice(1, -1).trim();
  }
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    return null;
  }

  const suffixIndex = candidate.search(/[?#]/);
  if (suffixIndex >= 0) candidate = candidate.slice(0, suffixIndex);
  if (
    !candidate ||
    candidate.includes('\\') ||
    candidate.startsWith('//') ||
    /^[a-z][a-z0-9+.-]*:/i.test(candidate)
  ) {
    return null;
  }

  candidate = candidate.replace(/^\.\//, '').replace(/^\/+/, '');
  if (!candidate.startsWith('images/')) return null;

  const fileName = candidate.slice('images/'.length);
  if (!fileName || fileName.includes('/') || !imageExtensionOf(fileName)) return null;
  return fileName;
}

function countPostImageReferences(body: string): Map<string, number> {
  const counts = new Map<string, number>();
  const pattern =
    /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
  for (const match of body.matchAll(pattern)) {
    const fileName = imageFileNameFromReference(match[1] ?? match[2] ?? '');
    if (!fileName) continue;
    counts.set(fileName, (counts.get(fileName) ?? 0) + 1);
  }
  return counts;
}

function orderPostImageFileNames(
  fileNames: string[],
  referenceCounts: ReadonlyMap<string, number>,
  coverFileName: string | null,
): string[] {
  return [...fileNames].sort((left, right) => {
    const coverOrder = Number(right === coverFileName) - Number(left === coverFileName);
    if (coverOrder !== 0) return coverOrder;

    const referenceOrder = (referenceCounts.get(right) ?? 0) - (referenceCounts.get(left) ?? 0);
    if (referenceOrder !== 0) return referenceOrder;
    return left.localeCompare(right, 'en', { numeric: true, sensitivity: 'base' });
  });
}

function buildPostPath(category: string, fileName: string): string | null {
  const normalizedFileName = normalizePostFileName(fileName);
  if (!normalizedFileName) return null;

  const categoryText = category.trim().replace(/^\/+|\/+$/g, '');
  const normalizedCategory = categoryText ? normalizeCategoryPath(categoryText) : '';
  if (normalizedCategory === null) return null;
  return `${POSTS_PREFIX}${normalizedCategory ? `${normalizedCategory}/` : ''}${normalizedFileName}.md`;
}

function serializePostMarkdown(draft: PostDraft): string {
  const tags = new Map<string, string>();
  for (const item of draft.tags) {
    const tag = normalizeTag(item);
    const key = tag.toLocaleLowerCase();
    if (tag && !tags.has(key)) tags.set(key, tag);
  }
  const lines = [
    `title: ${JSON.stringify(draft.title.trim())}`,
    `date: ${JSON.stringify(draft.date.trim())}`,
    `description: ${JSON.stringify(draft.description.trim())}`,
    `image: ${JSON.stringify(draft.image.trim())}`,
    tags.size === 0
      ? 'tags: []'
      : `tags:\n${[...tags.values()].map((tag) => `  - ${JSON.stringify(tag)}`).join('\n')}`,
    `pinned: ${draft.pinned ? 'true' : 'false'}`,
    `hidden: ${draft.hidden ? 'true' : 'false'}`,
  ];
  const body = draft.body.replace(/\r\n/g, '\n').replace(/^\n+/, '').trimEnd();
  return `---\n${lines.join('\n')}\n---\n\n${body}${body ? '\n' : ''}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdown(
  value: string,
  imageSources: ReadonlyMap<string, string> = new Map(),
): string {
  const codeTokens: string[] = [];
  const withCodeTokens = value.replace(/`([^`]+)`/g, (_, code: string) => {
    const index = codeTokens.push(`<code>${escapeHtml(code)}</code>`) - 1;
    return `@@INLINE_CODE_${index}@@`;
  });
  let html = escapeHtml(withCodeTokens);

  html = html.replace(
    /!\[([^\]]*)\]\(((?:https?:\/\/[^)\s]+|mailto:[^)\s]+|\.\/[^)\s]+|\/[^)\s]*|#[a-z0-9_-]+))\)/gi,
    (_, alt: string, src: string) => {
      const localSource = imageSources.get(src);
      if (localSource) {
        return `<img src="${escapeHtml(localSource)}" alt="${alt}" class="content-preview-local-image">`;
      }
      return `<span class="content-preview-image-ref">[图片：${alt}]</span>`;
    },
  );
  html = html.replace(
    /\[([^\]]+)\]\(((?:https?:\/\/[^)\s]+|mailto:[^)\s]+|\.\/[^)\s]+|\/[^)\s]*|#[a-z0-9_-]+))\)/gi,
    '<a href="$2" target="_blank" rel="noreferrer">$1</a>',
  );
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  html = html.replace(
    /@@INLINE_CODE_(\d+)@@/g,
    (_, index: string) => codeTokens[Number(index)] ?? '',
  );
  return html;
}

function renderMarkdownPreview(
  markdown: string,
  imageSources: ReadonlyMap<string, string> = new Map(),
): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const output: string[] = [];
  let paragraph: string[] = [];
  let listType: 'ol' | 'ul' | null = null;
  let listItems: string[] = [];

  function flushParagraph(): void {
    if (paragraph.length === 0) return;
    output.push(`<p>${renderInlineMarkdown(paragraph.join(' '), imageSources)}</p>`);
    paragraph = [];
  }

  function flushList(): void {
    if (!listType || listItems.length === 0) return;
    output.push(
      `<${listType}>${listItems
        .map((item) => `<li>${renderInlineMarkdown(item, imageSources)}</li>`)
        .join('')}</${listType}>`,
    );
    listType = null;
    listItems = [];
  }

  function flushBlocks(): void {
    flushParagraph();
    flushList();
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      flushBlocks();
      continue;
    }

    const fence = trimmed.match(/^```([a-z0-9_-]*)$/i);
    if (fence) {
      flushBlocks();
      const code: string[] = [];
      while (++index < lines.length && !lines[index].trim().startsWith('```')) {
        code.push(lines[index]);
      }
      const language = fence[1] ? ` class="language-${escapeHtml(fence[1].toLowerCase())}"` : '';
      output.push(`<pre><code${language}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushBlocks();
      const level = heading[1].length;
      output.push(`<h${level}>${renderInlineMarkdown(heading[2], imageSources)}</h${level}>`);
      continue;
    }

    if (/^(?:---|___|\*\*\*)$/.test(trimmed)) {
      flushBlocks();
      output.push('<hr>');
      continue;
    }

    const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
    if (unordered) {
      flushParagraph();
      if (listType === 'ol') flushList();
      listType = 'ul';
      listItems.push(unordered[1]);
      continue;
    }

    const ordered = line.match(/^\s*\d+\.\s+(.+)$/);
    if (ordered) {
      flushParagraph();
      if (listType === 'ul') flushList();
      listType = 'ol';
      listItems.push(ordered[1]);
      continue;
    }

    const quote = line.match(/^\s*>\s+(.+)$/);
    if (quote) {
      flushBlocks();
      const quoteLines = [quote[1]];
      while (index + 1 < lines.length) {
        const nextQuote = lines[index + 1].match(/^\s*>\s+(.+)$/);
        if (!nextQuote) break;
        quoteLines.push(nextQuote[1]);
        index++;
      }
      output.push(
        `<blockquote>${quoteLines
          .map((quoteLine) => `<p>${renderInlineMarkdown(quoteLine, imageSources)}</p>`)
          .join('')}</blockquote>`,
      );
      continue;
    }

    flushList();
    paragraph.push(trimmed);
  }

  flushBlocks();
  return output.join('\n');
}

export const contentAdmin = {
  POSTS_PREFIX,
  ROOT_CATEGORY_FILTER,
  parseFrontmatter,
  parseCategoryMeta,
  serializeCategoryMeta,
  normalizeCategoryPath,
  categoryFilterFromSearch,
  buildCategoryPath,
  categoryPathOf,
  fileStem,
  categoryPathsOf,
  buildCategoryTree,
  normalizePostFileName,
  parseTagsInput,
  formatTagsInput,
  imageFileNameFromUpload,
  imageDirectoryOfPost,
  imageMarkdownPath,
  imageFileNameFromReference,
  countPostImageReferences,
  orderPostImageFileNames,
  buildPostPath,
  serializePostMarkdown,
  markdownToPlainText,
  renderMarkdownPreview,
  excerpt,
  matchesCategory,
  filterPosts,
};
