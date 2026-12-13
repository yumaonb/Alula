// data-schemas.ts — 后台数据页的表单字段声明（页面 → src/data 文件 + 字段）
// 用法：import { DATA_PAGE_SPECS } from './data-schemas'
//
// 字段由 data-form.ts 渲染成表单控件，值经 ts-literal.ts 写回文件。
// 这里声明的字段对应配置字段；文件里未声明的字段原样保留，
// 配置新增字段不需要改页面，也不会被表单丢掉。

export interface DataFieldBase {
  tooltip?: string;
  visibleWhen?: { key: string; value: string };
  rerenderOnChange?: boolean;
}

export type DataField =
  | (DataFieldBase & { kind: 'group'; title?: string; fields: DataField[] })
  | (DataFieldBase & { kind: 'object'; key: string; title?: string; fields: DataField[] })
  | (DataFieldBase & {
      kind: 'record';
      key: string;
      title?: string;
      /** 嵌套在条目内时显示的字段名（默认取 title） */
      label?: string;
      fixedKeys: string[];
      summaryKey?: string;
      fields: DataField[];
    })
  | (DataFieldBase & {
      kind: 'list';
      key: string;
      title?: string;
      /** 嵌套在条目内时显示的字段名（默认取 title） */
      label?: string;
      addLabel?: string;
      summaryKey?: string;
      fields: DataField[];
    })
  | (DataFieldBase & {
      kind: 'text';
      key: string;
      label: string;
      placeholder?: string;
      optional?: boolean;
    })
  | (DataFieldBase & {
      kind: 'textarea';
      key: string;
      label: string;
      rows?: number;
      placeholder?: string;
      optional?: boolean;
    })
  | (DataFieldBase & {
      kind: 'number';
      key: string;
      label: string;
      min?: number;
      max?: number;
      step?: number;
      slider?: boolean;
    })
  | (DataFieldBase & {
      kind: 'strings';
      key: string;
      label: string;
      addLabel?: string;
      placeholder?: string;
    })
  | (DataFieldBase & { kind: 'date'; key: string; label: string })
  | (DataFieldBase & { kind: 'toggle'; key: string; label: string })
  | (DataFieldBase & {
      kind: 'select';
      key: string;
      label: string;
      options: Array<{ value: string; label: string }>;
    })
  | (DataFieldBase & { kind: 'tags'; key: string; label: string; placeholder?: string });

export interface DataFileSpec {
  path: string;
  title: string;
  schema: DataField[];
}

export interface DataPageSpec {
  files: DataFileSpec[];
}

export const DATA_PAGE_SPECS: Record<string, DataPageSpec> = {
  /* ---- 系统设置 ---- */

  'settings-features': {
    files: [
      {
        path: 'src/data/config.ts',
        title: '功能配置',
        schema: [
          {
            kind: 'object',
            key: 'features',
            fields: [
              {
                kind: 'object',
                key: 'pages',
                title: '页面',
                fields: [
                  { kind: 'toggle', key: 'about', label: '关于' },
                  { kind: 'toggle', key: 'projects', label: '项目' },
                  { kind: 'toggle', key: 'posts', label: '文章' },
                  { kind: 'toggle', key: 'tools', label: '工具' },
                  { kind: 'toggle', key: 'friends', label: '友链' },
                  { kind: 'toggle', key: 'sponsor', label: '赞助' },
                ],
              },
              {
                kind: 'object',
                key: 'endpoints',
                title: '端点',
                fields: [
                  { kind: 'toggle', key: 'sitemap', label: '站点地图（sitemap）' },
                  { kind: 'toggle', key: 'postsRss', label: '文章 RSS' },
                ],
              },
            ],
          },
        ],
      },
    ],
  },

  'settings-nav': {
    files: [
      {
        path: 'src/data/nav.ts',
        title: '导航项',
        schema: [
          {
            kind: 'record',
            key: 'navConfig',
            title: '导航条目',
            fixedKeys: ['home', 'about', 'projects', 'posts', 'tools', 'friends', 'sponsor'],
            summaryKey: 'label',
            fields: [
              { kind: 'text', key: 'label', label: '名称' },
              { kind: 'text', key: 'icon', label: '图标', placeholder: 'la:home' },
            ],
          },
        ],
      },
    ],
  },

  'settings-background': {
    files: [
      {
        path: 'src/data/background.ts',
        title: '背景设置',
        schema: [
          {
            kind: 'object',
            key: 'background',
            title: '背景方案',
            fields: [
              {
                kind: 'select',
                key: 'type',
                label: '背景类型',
                rerenderOnChange: true,
                options: [
                  { value: 'css', label: 'CSS 预设' },
                  { value: 'image', label: '图片背景' },
                ],
              },
              {
                kind: 'select',
                key: 'path',
                label: '背景预设',
                visibleWhen: { key: 'type', value: 'css' },
                options: [
                  { value: 'wave-dots.css', label: 'wave-dots.css' },
                  { value: 'ocean.css', label: 'ocean.css' },
                  { value: 'honeycomb.css', label: 'honeycomb.css' },
                  { value: 'blueprint.css', label: 'blueprint.css' },
                  { value: 'aurora.css', label: 'aurora.css' },
                ],
              },
              {
                kind: 'select',
                key: 'path',
                label: '背景图片',
                visibleWhen: { key: 'type', value: 'image' },
                options: [
                  { value: 'bj.jpg', label: 'bj.jpg' },
                  { value: 'background.jpg', label: 'background.jpg' },
                ],
              },
              {
                kind: 'number',
                key: 'scrim',
                label: '压暗强度',
                min: 0,
                max: 1,
                step: 0.05,
                slider: true,
                visibleWhen: { key: 'type', value: 'image' },
              },
            ],
          },
        ],
      },
    ],
  },

  'settings-integrations': {
    files: [
      {
        path: 'src/data/github.ts',
        title: '第三方服务',
        schema: [
          {
            kind: 'group',
            title: '评论（giscus）',
            fields: [
              {
                kind: 'text',
                key: 'giscusRepo',
                label: '数据仓库',
                placeholder: 'owner/repo',
              },
              {
                kind: 'text',
                key: 'giscusRepoId',
                label: '仓库 id',
                placeholder: 'R_kg…',
                tooltip: '更换数据仓库时，仓库 id 与讨论区 id 需要一起重配。',
              },
              {
                kind: 'text',
                key: 'giscusCategoryId',
                label: '讨论区 id',
                placeholder: 'DIC_…',
                tooltip: '更换数据仓库时，仓库 id 与讨论区 id 需要一起重配。',
              },
              { kind: 'text', key: 'giscusCategory', label: '讨论区名', placeholder: 'Comments' },
            ],
          },
          {
            kind: 'group',
            title: '项目展示',
            fields: [
              {
                kind: 'text',
                key: 'projectOwner',
                label: '仓库账号',
                placeholder: 'GitHub 用户名',
              },
            ],
          },
          {
            kind: 'group',
            title: '后台默认仓库',
            fields: [
              {
                kind: 'text',
                key: 'adminRepo',
                label: '默认连接的仓库',
                placeholder: 'owner/repo',
              },
            ],
          },
        ],
      },
    ],
  },

  /* ---- 网站信息 ---- */

  'info-site': {
    files: [
      {
        path: 'src/data/site.ts',
        title: '站点信息',
        schema: [
          {
            kind: 'object',
            key: 'site',
            fields: [
              {
                kind: 'group',
                title: '基本站点',
                fields: [
                  { kind: 'text', key: 'name', label: '站点名称' },
                  { kind: 'text', key: 'domain', label: '域名', placeholder: 'example.com' },
                  {
                    kind: 'text',
                    key: 'url',
                    label: '站点绝对地址',
                    placeholder: 'https://example.com',
                  },
                ],
              },
              {
                kind: 'group',
                title: 'SEO 与语言',
                fields: [
                  { kind: 'textarea', key: 'description', label: '站点描述', rows: 2 },
                  { kind: 'text', key: 'lang', label: '语言', placeholder: 'zh-CN' },
                ],
              },
              {
                kind: 'group',
                title: '页脚与许可',
                fields: [
                  { kind: 'text', key: 'footerCopyright', label: '页脚版权' },
                  {
                    kind: 'object',
                    key: 'contentLicense',
                    title: '内容许可',
                    fields: [
                      {
                        kind: 'text',
                        key: 'name',
                        label: '许可名称',
                        placeholder: 'CC BY-NC-SA 4.0',
                      },
                      { kind: 'text', key: 'url', label: '许可全文链接' },
                    ],
                  },
                  { kind: 'textarea', key: 'footerNote', label: '页脚说明', rows: 2 },
                ],
              },
            ],
          },
        ],
      },
    ],
  },

  'info-sponsor': {
    files: [
      {
        path: 'src/data/sponsor.ts',
        title: '赞助信息',
        schema: [
          {
            kind: 'group',
            title: '赞助入口',
            fields: [
              {
                kind: 'object',
                key: 'sponsorLink',
                title: '主赞助入口',
                fields: [
                  { kind: 'text', key: 'name', label: '名称', placeholder: '爱发电' },
                  { kind: 'text', key: 'href', label: '链接' },
                  { kind: 'textarea', key: 'desc', label: '说明', rows: 2 },
                  { kind: 'text', key: 'icon', label: '图标', placeholder: 'la:heart' },
                ],
              },
              {
                kind: 'object',
                key: 'sponsorList',
                title: '赞助名单入口',
                fields: [
                  { kind: 'text', key: 'icon', label: '图标', placeholder: 'la:users' },
                  { kind: 'text', key: 'title', label: '标题' },
                  { kind: 'textarea', key: 'desc', label: '说明', rows: 2 },
                  { kind: 'text', key: 'href', label: '链接' },
                  { kind: 'text', key: 'target', label: '打开方式', placeholder: '_blank' },
                ],
              },
            ],
          },
          {
            kind: 'list',
            key: 'supportActions',
            title: '其它支持方式',
            addLabel: '添加支持方式',
            summaryKey: 'title',
            fields: [
              { kind: 'text', key: 'icon', label: '图标', placeholder: 'la:star' },
              { kind: 'text', key: 'title', label: '标题' },
              { kind: 'textarea', key: 'desc', label: '说明', rows: 2 },
              { kind: 'text', key: 'href', label: '链接（可留空）', optional: true },
              {
                kind: 'text',
                key: 'target',
                label: '打开方式（可留空）',
                optional: true,
                placeholder: '_blank',
              },
            ],
          },
        ],
      },
    ],
  },

  'info-quotes': {
    files: [
      {
        path: 'src/data/quotes.ts',
        title: '随机一言',
        schema: [
          {
            kind: 'list',
            key: 'quotes',
            title: '一言条目',
            addLabel: '添加一言',
            summaryKey: 'text',
            fields: [
              { kind: 'textarea', key: 'text', label: '内容', rows: 3 },
              {
                kind: 'text',
                key: 'from',
                label: '效应 / 名称',
                optional: true,
                placeholder: '可留空',
              },
              {
                kind: 'text',
                key: 'fromWho',
                label: '出处',
                optional: true,
                placeholder: '可留空',
              },
            ],
          },
        ],
      },
    ],
  },

  /* ---- 个人信息 ---- */

  'profile-base': {
    files: [
      {
        path: 'src/data/profile.ts',
        title: '个人资料',
        schema: [
          {
            kind: 'group',
            title: '基本资料',
            fields: [
              { kind: 'text', key: 'nickname', label: '昵称' },
              { kind: 'text', key: 'motto', label: '座右铭' },
              {
                kind: 'textarea',
                key: 'intro',
                label: '首页自我介绍',
                rows: 6,
                tooltip: '支持 HTML，换行用 <br>。',
              },
            ],
          },
        ],
      },
      {
        path: 'src/data/dayscounter.ts',
        title: '计日信息',
        schema: [
          {
            kind: 'object',
            key: 'daysCounterConfig',
            title: '计日设置',
            fields: [
              { kind: 'text', key: 'label', label: '统计标签', placeholder: '入坑全栈' },
              { kind: 'date', key: 'startDate', label: '起始日期' },
            ],
          },
        ],
      },
    ],
  },

  'profile-social': {
    files: [
      {
        path: 'src/data/social-links.ts',
        title: '社交链接',
        schema: [
          {
            kind: 'list',
            key: 'socialLinks',
            title: '联系方式',
            addLabel: '添加联系方式',
            summaryKey: 'label',
            fields: [
              { kind: 'text', key: 'icon', label: '图标', placeholder: 'simple-icons:github' },
              { kind: 'text', key: 'label', label: '名称' },
              { kind: 'text', key: 'url', label: '链接' },
            ],
          },
        ],
      },
    ],
  },

  'profile-timeline': {
    files: [
      {
        path: 'src/data/timeline.ts',
        title: '时间线',
        schema: [
          {
            kind: 'list',
            key: 'timeline',
            title: '历程条目',
            addLabel: '添加条目',
            summaryKey: 'title',
            fields: [
              { kind: 'date', key: 'date', label: '日期' },
              { kind: 'text', key: 'title', label: '标题' },
              { kind: 'textarea', key: 'description', label: '描述', rows: 3 },
            ],
          },
        ],
      },
    ],
  },

  'profile-techstack': {
    files: [
      {
        path: 'src/data/techstack.ts',
        title: '技术栈',
        schema: [
          {
            kind: 'list',
            key: 'techStack',
            title: '技术类别',
            addLabel: '添加类别',
            summaryKey: 'category',
            fields: [
              { kind: 'text', key: 'category', label: '类别' },
              {
                kind: 'strings',
                key: 'items',
                label: '技术',
                addLabel: '添加技术',
                placeholder: '例如 JavaScript',
              },
            ],
          },
        ],
      },
    ],
  },

  /* ---- 友情链接 / 工具管理 ---- */

  friends: {
    files: [
      {
        path: 'src/data/friends.ts',
        title: '友情链接',
        schema: [
          {
            kind: 'list',
            key: 'friends',
            title: '友链',
            addLabel: '添加友链',
            summaryKey: 'name',
            fields: [
              { kind: 'text', key: 'name', label: '名称' },
              {
                kind: 'text',
                key: 'avatar',
                label: '头像地址',
                placeholder: 'https://example.com/avatar.webp',
              },
              { kind: 'textarea', key: 'desc', label: '描述', rows: 2 },
              { kind: 'text', key: 'url', label: '链接' },
            ],
          },
        ],
      },
    ],
  },

  tools: {
    files: [
      {
        path: 'src/data/tools.ts',
        title: '工具分类',
        schema: [
          {
            kind: 'list',
            key: 'toolCategories',
            title: '工具分类',
            addLabel: '添加分类',
            summaryKey: 'title',
            fields: [
              { kind: 'text', key: 'title', label: '分类名' },
              {
                kind: 'list',
                key: 'tools',
                label: '工具',
                addLabel: '添加工具',
                summaryKey: 'title',
                fields: [
                  { kind: 'text', key: 'title', label: '名称' },
                  { kind: 'textarea', key: 'desc', label: '描述', rows: 2 },
                  { kind: 'text', key: 'url', label: '链接' },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
};
