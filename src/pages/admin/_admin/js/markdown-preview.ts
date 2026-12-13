// markdown-preview.ts — 后台文章编辑器的安全 Markdown 预览
// 用法：编辑器控制器引入：import { renderMarkdownPreview } from './markdown-preview'

import MarkdownIt, { type Env, type Token } from 'markdown-it';
import markdownItFootnote from 'markdown-it-footnote';
import markdownItTaskLists from 'markdown-it-task-lists';

interface PreviewEnvironment extends Env {
  imageSources: ReadonlyMap<string, string>;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const previewMarkdown = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: false,
  breaks: true,
});

previewMarkdown.enable('strikethrough');
previewMarkdown.use(markdownItFootnote);
previewMarkdown.use(markdownItTaskLists, {
  enabled: false,
  label: false,
  labelAfter: false,
});

function sourceRangeAttributes(token: Token): string {
  if (!token.map) return '';
  return ` data-source-start="${token.map[0]}" data-source-end="${token.map[1]}"`;
}

previewMarkdown.renderer.rules.link_open = (tokens, index, options, _env, self) => {
  const token = tokens[index];
  const href = String(token.attrGet('href') ?? '');
  if (/^(?:https?:)?\/\//i.test(href)) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noreferrer');
  }
  return self.renderToken(tokens, index, options);
};

previewMarkdown.renderer.rules.image = (tokens, index, _options, env, _self) => {
  const token = tokens[index];
  const source = String(token.attrGet('src') ?? '');
  const alt = token.content;
  const localSource = (env as PreviewEnvironment).imageSources.get(source);
  if (localSource) {
    return `<img src="${escapeHtml(localSource)}" alt="${escapeHtml(alt)}" class="content-preview-local-image">`;
  }
  return `<span class="content-preview-image-ref">[图片：${escapeHtml(alt || '未命名')}]</span>`;
};

previewMarkdown.renderer.rules.fence = (tokens, index) => {
  const token = tokens[index];
  const info = token.info ? previewMarkdown.utils.unescapeAll(token.info).trim() : '';
  const language = info.split(/\s+/)[0] ?? '';
  const languageAttribute = language ? ` class="language-${escapeHtml(language)}"` : '';
  return `<pre${sourceRangeAttributes(token)}><code${languageAttribute}>${escapeHtml(token.content)}</code></pre>`;
};

previewMarkdown.renderer.rules.code_block = (tokens, index) => {
  const token = tokens[index];
  return `<pre${sourceRangeAttributes(token)}><code>${escapeHtml(token.content)}</code></pre>`;
};

export function renderMarkdownPreview(
  markdown: string,
  imageSources: ReadonlyMap<string, string> = new Map(),
): string {
  const env: PreviewEnvironment = { imageSources };
  const tokens = previewMarkdown.parse(markdown, env);
  for (const token of tokens) {
    if (!token.map) continue;
    token.attrSet('data-source-start', String(token.map[0]));
    token.attrSet('data-source-end', String(token.map[1]));
  }
  return previewMarkdown.renderer.render(tokens, previewMarkdown.options, env);
}
