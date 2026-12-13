// markdown-it-plugins.d.ts — 后台 Markdown 预览插件的本地类型声明
// 用法：由 content-admin.ts 的插件 import 自动加载，无需显式引用

declare module 'markdown-it-footnote' {
  import type MarkdownIt from 'markdown-it';

  export default function footnotePlugin(markdown: MarkdownIt): void;
}

declare module 'markdown-it-task-lists' {
  import type MarkdownIt from 'markdown-it';

  interface TaskListOptions {
    enabled?: boolean;
    label?: boolean;
    labelAfter?: boolean;
  }

  export default function taskListPlugin(markdown: MarkdownIt, options?: TaskListOptions): void;
}
