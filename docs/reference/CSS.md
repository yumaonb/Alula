# CSS

本文只讲**机制与规则**（样式放哪、令牌语义、为什么这么写）；**类名清单**在 `docs/REGISTRY.md`（机器生成，`pnpm registry:write` 重建），本文不逐条登记。

---

## CSS 文件结构

| 文件                          | 职责                                                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `variables.css`               | CSS 变量定义（**只放全站都在用的**；后台专属令牌在 `src/pages/admin/_admin/css/variables.css`）                                                                                                                     |
| `global.css`                  | 重置 + 页面基础结构（含全站背景容器 `.bg`），引入 `variables` / `utilities`                                                                                                                                         |
| `backgrounds/`                | 全站背景方案预设（`css/` 纯 CSS 绘制、`images/` 图片），由 `src/data/background.ts` 选择，见下文                                                                                                                    |
| `utilities.css`               | 可复用的**元件级**类（玻璃拟态、悬停、页面标题等）；页面内容排版（描述/座右铭）不在这，写各页或页面组共享文件；页面结构（`.page`/`.page-main`）在 `global.css`                                                      |
| `src/assets/css/shared/`      | 共享骨架屏、通用图片降级，以及文章和关于页共用的 `markdown.css`；高亮令牌由 Markdown 样式引入 `variables.css`                                                                                                       |
| `src/features/posts/styles/`  | 文章常驻行与转场 `shell.css`、元件 `elements.css`、列表 `posts-listing.css`、灯箱、抽屉、图片降级及专属令牌                                                                                                         |
| `src/pages/admin/_admin/css/` | 后台自包含样式：外壳基础 / 元件 / 布局 / 令牌；`data-admin.css` 由 `AdminLayout` 引入，负责个人资料页签与结构化数据表单布局；工作台、分类管理、文章列表各有页面专属样式，文章列表与文章编辑共用 `content-admin.css` |

> 公共基础和元件样式位于 `src/assets/css/`，跨功能的组件样式位于 `src/assets/css/shared/`；文章专属样式位于 `src/features/posts/styles/`，后台样式自包含于 `src/pages/admin/_admin/css/`。目录归属约束见 `AGENTS.md` 第 5、14 节。

> 全局样式文件由页面或布局 import（例如 `BaseLayout` 引入 `global.css`、`shared/skeleton.css`、`shared/image-fallback.css`；`PostsRow` 引入 `src/features/posts/styles/shell.css` 与 `src/features/posts/styles/variables.css`；`PostsShell` 额外引入 `src/features/posts/styles/posts-listing.css`，文章详情页额外引入 `shared/markdown.css`）。背景预设**不在**这里 import，由 `virtual:background` 虚拟模块按 `src/data/background.ts` 的选择引入。

> **不许打开 CSS 压缩**：`astro.config.ts` 里 `compress()` 的 `CSS` 必须保持 `false`，否则 lightningcss 会删掉不带前缀的 `backdrop-filter`，全站玻璃模糊失效。原因见 [TROUBLESHOOTING.md](./TROUBLESHOOTING.md#1-全站毛玻璃模糊失效firefox-尤其明显)。

> `src/features/posts/assets/giscus.css` 是评论 iframe 的主题源码，由 `src/integrations/feature-assets.ts` 按配置生成 `css/giscus.css`；使用选择器权重覆盖第三方样式，不使用 `!important` 或质检豁免。启停见 `docs/reference/FEATURES.md`。

---

文章专属令牌由 `src/features/posts/styles/variables.css` 定义；入口与共享边界见 `docs/reference/FEATURES.md`。

文章专属元件 `.chip`、`.hover-brighten`、`.glass-tall`、`.thin-scroll` 与 `.panel-title` 定义在 `src/features/posts/styles/elements.css`。

## 令牌（variables.css）

下表包含共享令牌与文章专属令牌；`--page-edge-blur` 在 `src/features/posts/styles/variables.css`，`--astro-code-*` 在 `src/assets/css/shared/variables.css`。

全站令牌写在 `variables.css` 的 `:root` 里，顺序即文件内顺序：**几何 → 文字与图标 → 状态反馈（白透明度阶梯 0.03 → 0.24）→ 遮罩 → 投影 → 动效：悬停过渡 → 动效：页面转场**。

| 变量                                                                   | 值                                 | 用途                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **几何**                                                               |                                    |                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--radius`                                                             | `10px`                             | 卡片、按钮的圆角（大元件）                                                                                                                                                                                                                                                                                                                                                                                      |
| `--radius-sm`                                                          | `6px`                              | 小标签 / chip 的圆角                                                                                                                                                                                                                                                                                                                                                                                            |
| `--blur`                                                               | `6px`                              | 全站磨砂模糊半径（`.glass` 的磨砂与 `.glass-tall` 的 sticky 磨砂伪元素共用）                                                                                                                                                                                                                                                                                                                                    |
| `--page-gutter`                                                        | `56px`                             | 桌面端页面与导航左右各留的空白                                                                                                                                                                                                                                                                                                                                                                                  |
| `--page-gutter-mobile`                                                 | `16px`                             | 移动端（≤768px）页面与导航左右各留的空白                                                                                                                                                                                                                                                                                                                                                                        |
| `--card-gap`                                                           | `16px`                             | 卡片与卡片之间的间隙：卡片栅格、纵向堆叠的卡片、上一篇/下一篇卡，以及卡片面板之间的列间隙（文章区左栏 ↔ 内容列、内容列 ↔ 右侧目录、首页两栏），桌面与手机同值；标题→内容、分隔线 / 小节字→卡、元件内部微间距不走它                                                                                                                                                                                              |
| **文字与图标**（同一套两级规则，见本节下方）                           |                                    |                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--ink`                                                                | `rgba(255, 255, 255, 0.88)`        | 正文文字与常规图标的静止色（文章正文、列表文字、导航链接、搜索 / 时钟 / 列表箭头 / 面板标题图标等）；原 0.45–0.9 的中间白值已统一收敛到这里；故意压暗的图标（CC 徽标 0.05）与图上白图标不走它，各自取值                                                                                                                                                                                                         |
| `--white`                                                              | `#fff`                             | 纯白：悬停、选中、激活态的提亮色（图标和文字都用）；恒定全白的静止文字（标题、粗体、品牌名、输入框文字）与无状态恒定全白图标（图上占位图标、卡片箭头、品牌 logo 的房子等，压暗走各自 opacity）共用                                                                                                                                                                                                              |
| **状态反馈**（白透明度阶梯 0.03 → 0.08 → 0.24：静止 → 悬停 → 选中）    |                                    |                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--rest-bg`                                                            | `rgba(255, 255, 255, 0.03)`        | 静止态填底，比悬停白底淡一档。用在标签云 chip 的底色、关于页介绍卡的渐变底、时间轴节点的光环                                                                                                                                                                                                                                                                                                                    |
| `--ring`                                                               | `rgba(255, 255, 255, 0.08)`        | 静止态描边（玻璃卡片/按钮/标签的边，搜索框共用；与悬停填底 `--hover-bg` 同为 0.08 一档）                                                                                                                                                                                                                                                                                                                        |
| `--hover-bg`                                                           | `rgba(255, 255, 255, 0.08)`        | 悬停白底                                                                                                                                                                                                                                                                                                                                                                                                        |
| `--hover-line`                                                         | `rgba(255, 255, 255, 0.2)`         | 悬停 / 聚焦描边：输入框聚焦、搜索容器 focus-within 也提亮到这一档，不再另设聚焦令牌                                                                                                                                                                                                                                                                                                                             |
| `--active-bg`                                                          | `rgba(255, 255, 255, 0.24)`        | 选中白底（chip / psd-item 的选中态）。**不是按下态**——按下反馈见下方「按钮按下标准」                                                                                                                                                                                                                                                                                                                            |
| **遮罩**                                                               |                                    |                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--mask`                                                               | `rgba(0, 0, 0, 0.5)`               | 页面级黑色遮罩（以手机端汉堡菜单遮罩为准）                                                                                                                                                                                                                                                                                                                                                                      |
| **投影**（抬升感的唯一来源）                                           |                                    |                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--shadow`                                                             | `0 8px 32px rgba(0, 0, 0, 0.35)`   | box-shadow（玻璃卡片 / 前台弹窗 / 按钮 / 搜索胶囊）与 text-shadow（页标题）共用一个值                                                                                                                                                                                                                                                                                                                           |
| **动效：悬停过渡**（悬停提亮时长的全站唯一来源）                       |                                    |                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--t-hover`                                                            | `0.2s ease`                        | 「鼠标移入 → 提亮 / 淡入」的过渡时长：文字 / 图标颜色提亮、卡片 / 按钮 / 标签的填底与描边变亮、全站链接悬停下划线淡出（见「全站链接与 .link-plain」）、表格行高亮、滚动条滑块提亮、封面悬停遮罩淡入——悬停时变过去一律用 `var(--t-hover)`，全站悬停提亮同一速度、缓慢渐变过去而不是瞬间跳变。位移 / 开合 / 显隐 / 图片缩放这类动效不走它（各自定时长）。要整体调快 / 调慢悬停提亮，只改 `variables.css` 这一个值 |
| **动效：页面转场**（swup 切页；时长同时是 swup 等待时长）              |                                    |                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--t-page-exit`                                                        | `0.15s cubic-bezier(0.4, 0, 1, 1)` | 退出（旧页下移渐隐）时长与缓动；时长同时是 swup 的等待目标（`animationClass` 机制按 `animationDuration` 等播完才替换 DOM）                                                                                                                                                                                                                                                                                      |
| `--t-page-enter`                                                       | `0.15s cubic-bezier(0, 0, 0.2, 1)` | 进入（新页上移）时长与缓动；等播完才收尾（见「切页转场」节）                                                                                                                                                                                                                                                                                                                                                    |
| `--page-shift`                                                         | `24px`                             | 退 / 进位移量（同值：退出向下移、进入从下方移入）                                                                                                                                                                                                                                                                                                                                                               |
| `--page-veil`                                                          | `rgba(255, 255, 255, 0.02)`        | 玻璃平铺（veil）填底色：转场窗口内替换磨砂的那层不透明白，比 `--active-bg` 淡得多，转场中玻璃只是「变平」而不是变亮                                                                                                                                                                                                                                                                                             |
| `--page-edge-blur`                                                     | `6px`                              | 区内切换时左缘条车道（页头 / 面包屑深克隆）等新页落地后渐模糊再去模糊的模糊半径（车道是单条小栏不是栅格，逐帧 blur 代价可接受）                                                                                                                                                                                                                                                                                 |
| **代码高亮色板**（Shiki 的 `css-variables` 主题，见「Markdown 正文」） |                                    |                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--astro-code-background`                                              | `rgba(0, 0, 0, 0.45)`              | 代码块底色。半透明实色，让身后的站点背景透出来一点——不再用不透明的主题底色（那是 GitHub 代码页的观感，与毛玻璃风格不搭）                                                                                                                                                                                                                                                                                        |
| `--astro-code-foreground`                                              | `rgba(255, 255, 255, 0.82)`        | 代码正文默认色（标点、括号、普通文本）。比全站 `--ink` 略暗一档，纯文本不再刺眼                                                                                                                                                                                                                                                                                                                                 |
| `--astro-code-token-keyword`                                           | `#f08a95`                          | 关键字（`if` / `const`）、类型、存储修饰符                                                                                                                                                                                                                                                                                                                                                                      |
| `--astro-code-token-constant`                                          | `#79b8ff`                          | 常量、CSS 属性名、meta 属性名                                                                                                                                                                                                                                                                                                                                                                                   |
| `--astro-code-token-comment`                                           | `#6a737d`                          | 注释（全站最暗的一档）                                                                                                                                                                                                                                                                                                                                                                                          |
| `--astro-code-token-function`                                          | `#b392f0`                          | 函数名（`rgb()` / `var()`）、类名、实体名                                                                                                                                                                                                                                                                                                                                                                       |
| `--astro-code-token-punctuation`                                       | `rgba(255, 255, 255, 0.55)`        | 标点与括号：比正文略暗，缩进结构看得清又不抢眼                                                                                                                                                                                                                                                                                                                                                                  |
| `--astro-code-token-string`                                            | `#9ecbff`                          | 字符串                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--astro-code-token-string-expression`                                 | `#85e89d`                          | 字符串里的表达式：HTML 标签名、CSS 选择器片段                                                                                                                                                                                                                                                                                                                                                                   |

新增**全站**变量写在 `variables.css` 的 `:root` 里；后台另有一整套独立令牌（蓝白商业风：底色 / 主色蓝 / 文字 / 描边 / 遮罩 / 投影 / 圆角 / 动效 / 侧栏 `--nav-*`），全部定义在 `src/pages/admin/_admin/css/variables.css`，与前台零共用零拷贝，随后台外壳加载。

文章区局部变量（`--posts-side-w` / `--posts-side-gap` / `--posts-offset-gap` / `--posts-side-offset`）定义在 `src/features/posts/styles/shell.css` 的 `.page-main` 上（只有文章区行读它们），不进 `variables.css`，作用见下方「全局宽度规则」。

**圆角两档，按元件角色判定（不看尺寸）**：`--radius`（10px）给卡片与按钮——文章卡 / 友链卡 / 赞助卡 / 技术栈面板 / 标签面板，以及重试、筛选这类按钮；`--radius-sm`（6px）给小标签 / chip——技术栈标签、文章卡标签、标签云 chip、项目主题标签，以及时间轴滚动区的聚焦圆角。不属于这两类的各自按语义取值，不套令牌：标题竖条 accent、分类树项 / 目录项、行内代码、骨架占位条、圆形头像（50%）、完整胶囊（999px）。

**过渡时长原则上不做令牌**：动画时长按各处观感直接写死（位移 / 开合 / 显隐 / 图片缩放等，`0.18s` / `0.3s ease` / `0.34s cubic-bezier(...)` 等），不收敛、不统一。**第一个例外是悬停提亮**：「鼠标移入 → 提亮 / 淡入」的过渡时长统一令牌化为 `--t-hover`（见上表）——这一类悬停变过去一律写 `var(--t-hover)`，全站同一速度、渐变过去而不是跳变；同一规则里共用的 `:focus-visible` 随之同行，纯聚焦触发的反馈（输入框描边等）仍各自定。第二个例外是**页面转场**（共享令牌 `--t-page-exit` / `--t-page-enter` / `--page-shift` / `--page-veil` 在 `src/assets/css/variables.css`，文章左缘模糊 `--page-edge-blur` 在 `src/features/posts/styles/variables.css`）：时长同时是 swup 的等待时长（`animationDuration`），要整体调速只改一处，故立令牌。唯一要守的是媒体查询断点仍按规则第 5 条走。

**磨砂统一挂 `.glass` 类**：全站磨砂效果只在 `utilities.css` 的 `.glass` 里定义一次（透明底 + `backdrop-filter` 取 `--blur` + 1px 内描边 + 统一投影），玻璃卡、悬浮小按钮、搜索胶囊 / 下拉、抽屉都用它；组件与页面样式**不再自己写 `backdrop-filter`**，也不要硬编码模糊半径。想统一加浓/减淡全站磨砂，只改 `--blur` 这一个值。`-webkit-` 前缀那行同样用变量，两行成对（`.glass` 里已写好一份）。

例外：`src/assets/backgrounds/css/*.css` 里的 `filter: blur(56px)` / `blur(72px)` 是给色斑柔化边缘用的**背景预设自身**参数（不是玻璃采样），按预设各自的观感取值，**不接入 `--blur`**。

**文字与图标同一套两级规则**：静止色统一 `--ink`（正文文字与常规图标同值）；悬停/选中/激活态（图标和文字）走 `--white`；恒定全白的静止文字（标题、粗体、品牌名、输入框文字等）与无状态恒定全白图标（图上占位图标、卡片箭头）直接走 `--white`，压暗用各自的 `opacity` 表达。

**可点击的文字也用图标那套**：纯文字链接 / 文字按钮（自身反馈只有颜色变化的）静止走 `--ink`、悬停/选中走 `--white`——导航链接（桌面 + 手机端）、文章目录、分类项、标签 chip、正文 meta 链接、面包屑、转载来源链接等。卡片类元素（反馈是白底 + 描边，如文章卡片、上一篇/下一篇、友链卡片）内部的展示文字仍走 `--ink`，交互反馈由容器承担。原 0.45–0.9 的中间白值已全部收敛进上述规则。

**聚焦框标准**：`--hover-line` 是聚焦描边的唯一来源，搜索容器 `:focus-within`（inset 描边）都用它。**不要在外圈再加光晕/第二圈描边**：边框 + 外圈叠在一起会像"两个输入框"（原 3px `--focus-halo` 已删除）。行列表同理：整行没有独立聚焦框，提示只给行内输入框自身。

**遮罩标准**：`--mask` 是页面级黑色遮罩的唯一来源（以手机端汉堡菜单遮罩为准），手机菜单、目录弹窗、筛选弹窗、卡片封面悬停遮罩（`.cover-overlay`）都走它。

**投影标准**：黑色投影全部走令牌，不许硬编码——`--shadow`（唯一抬升：玻璃卡片 / 前台弹窗 / 按钮 / 搜索胶囊，页标题文字阴影也走它）、`--admin-shadow` / `--admin-shadow-drawer`（后台提示条 / 手机侧栏抽屉，定义在 `src/pages/admin/_admin/css/variables.css`）。新增投影先找这三个里最贴的，都不贴再按「新增 CSS 的规则」提新令牌。白色辉光类（头像光环、进度环、后台错误提示描边）不是投影体系，按各自语义留原地。

**按钮按下标准**：`:active` 按下反馈全站只有一条——`admin/elements.css` 的 `.btn:active:not(:disabled)`（背景 `var(--panel-bg)`、描边 `var(--border-strong)`）。前台按钮没有按下态；`--active-bg`（0.24）是**选中态**填底（chip / psd-item），别拿它当按下色。

**硬编码值白名单（例外）**：以下类别允许不走令牌、按文件内局部值写死，除此之外出现新的硬编码颜色先问一句「能不能并入现有令牌」：

1. **图上 / 装饰性极淡图标**：CC 徽标 0.05、图片占位图标的压暗 opacity（0.5 / 0.75）
2. **跟随文字的小图标（E 类）**：不写自己的 `color`，继承周围文字色再叠 `opacity` 0.55–0.8（面包屑 0.65、目录 0.55、meta 行 0.6 等），文字换令牌后自动跟着变
3. **机制文件（自成体系的观感值）**：骨架屏（0.06 / 0.14）、swup 进度条、首载 loading 屏（站点名 0.92 / 轨道 0.1 / 高光 0.85 + 兜底底色 `#000`）、时钟（独立仪表配色 0.15 / 0.55 / 0.7 + 自身黑投影）、阅读进度环（轨道 0.08 / 进度 0.9）、头像光环（0.9 白环 + 0.25 白辉光，4 处各自持）
4. **markdown 正文局部排版值**（按规则留在 `shared/markdown.css`）：行内代码 0.08 / 0.1、引用 0.2 / 0.03、表格 0.1 / 0.06 / 0.03（行悬停）、hr 0.1、脚注 0.1、复选框 accent 0.6。**代码块的底色与正文色已令牌化**（`--astro-code-background` / `--astro-code-foreground`），不在此列
5. **单点局部值**：内容内小滚动条（`.thin-scroll` 0.1、目录 `.toc-scroll` 0.1、搜索下拉 0.15）、搜索 mark 高亮 0.18、赞助页分隔线 0.18、图片占位底 0.06（`src/features/posts/styles/image-fallback.css` 的文章封面与正文图、`src/assets/css/shared/image-fallback.css` 的通用占位块）——单独出现、无共性，留原地
6. **纯机制值**：`disabled` 透明度、`select option` 底色、徽章状态填底（0.2）这类语义浓淡，不是设计色阶

后台侧栏层级（`--nav-*`）已令牌化，不在此列。

---

## 悬浮反馈（`--hover-*` + `.hoverable`）

**全站所有悬停效果只有一套**，底与边取自 `variables.css` 的 `--hover-bg` / `--hover-line`，文字/图标提亮色走 `--white`，提亮过渡时长走 `--t-hover`。
要实现悬停，给元素挂 `.hoverable` 即可，**不要在组件里再写 `:hover` 定颜色**：

```astro
<a class="friend-card glass hoverable" href="…">
  …
</a>{' '}
<!-- 玻璃卡片 -->
```

想整体调浓/调淡所有悬停反馈，只改 `variables.css` 里的 `--hover-bg` / `--hover-line`（提亮浓淡改 `--white`，提亮速度改 `--t-hover`）。

**hoverable 元素的静止态必须比悬停态更淡**：静止底必须比 `--hover-bg` 淡（写成同值，悬停白底就不可见）——标签用 `--rest-bg`（0.03）淡底即可，悬浮小按钮（back-to-widget）再挂 `.glass` 取磨砂，纯文字链接用 `transparent`；文字静止统一 `--ink`（0.88 白，悬停 / 选中提亮到 `--white`；两者相差 0.12，提亮偏柔和，想更明显就把 `--ink` 这一个值调低，如 0.75）；需要描边就用 `box-shadow: inset 0 0 0 1px var(--ring)`。踩坑实录见 [TROUBLESHOOTING](./TROUBLESHOOTING.md) 第 27 条。

**`.hoverable.hoverable` 为什么写两遍**：Astro 把组件 `<style>` 编译成 `.xxx[data-astro-cid-yyy]`，权重 (0,2,0) 且排在全局样式之后。只写一次 `.hoverable:hover`（也是 (0,2,0)）会被组件的静止态颜色盖掉，表现为「悬停没反应」。重复类名提到 (0,3,0) 才能稳定生效。**看到这行不要当成笔误去重**。

**挂 `.hoverable` 的元素不要再声明自己的 `transition`**：组件样式同样编译成 (0,2,0) 且排在全局样式之后，本地的 `transition` 会悄悄盖掉全站那份悬停过渡（background / box-shadow / border-color / color，时长 `var(--t-hover)`），悬停时颜色/描边直接跳变。确需过渡 transform 等额外属性，要么把共享的四个属性一并写全（时长同样走 `var(--t-hover)`），要么把过渡写到子元素上（如 PostCard 封面图缩放，位移时长各自定）。元素若还挂在全局低权重（0,1,0）基础规则里，写全四个属性也不够——`.hoverable.hoverable` 权重更高，仍整条盖掉那份 transition，基础规则要提到 (0,2,0) 靠源码顺序压过；踩坑实录见 [TROUBLESHOOTING](./TROUBLESHOOTING.md) 第 66 条。

例外（这些不是「按钮式反馈」，按各自语义取值、不挂 `.hoverable`）：正文表格行高亮、封面图缩放/遮罩、自定义滚动条滑块、只提亮文字不加背景底的链接（面包屑 `.breadcrumb-link`——36px 细左缘条里挂 `.hoverable` 的悬停底色会多出一块底，观感突兀；卡片标题/分类 `.post-card-title-link` / `.post-card-category`；分类项 `.cat-item`；转载 `.repost-url` / `.repost-license`）、常规图标的悬停/选中/激活色（走 `--white`）。只提亮文字这类统一挂 **`.hover-brighten`**（`src/features/posts/styles/elements.css` 统一定义，双类提到 (0,3,0) 的机制与 `.hoverable` 相同）：本类只负责悬停/聚焦提亮到 `--white` 与 `var(--t-hover)` 过渡，静止色仍写在各自组件；挂它的元素不要再自己写 `transition` / `:hover` 的 color。静止色本身是 (0,3,0) 的元素（目录子项 `.toc-sub .toc-link`、`.post-meta-link`）不挂——单一全站悬停色压不过组件的选中态色，悬停仍留在组件内。唯一的位移是封面图缩放（transform 各自定时长）。

---

## 全站链接与 `.link-plain`

`global.css` 默认给所有 `<a>` 统一的纯文字链接样式（`a:not(.link-plain)` 负责颜色与过渡）：静止与正文同色（`--ink`）、下划线默认显示（1px、`text-underline-offset: 2px`、颜色取 `currentColor` 与文字同步）；悬停 / 聚焦时文字提亮到 `--white`，下划线 `var(--t-hover)` 淡出，不直接跳变。纯 CSS 两条规则，无 JS 无额外节点。后台有自己的文字链接规则（主色蓝 + 悬停加深 + 下划线淡出，写在 `src/pages/admin/_admin/css/base.css`），「最新提交编号」链接走它。

自带样式的链接——按钮、卡片、导航项、标签、目录项、只变文字色的正文链接——在标记里挂 **`.link-plain`** 退出这套效果：

```astro
<a class="friend-card glass hoverable link-plain" href="...">
  …
</a>
```

- `.link-plain` 是**纯标记类**，本身不产生任何样式，只供 `global.css` 的选择器排除。
- 要下划线样式就不挂它；要退出就挂它——**不要**再去 `global.css` 里追加 `:not(.xxx)`，那会把选择器权重堆高，连组件自己的 `padding` / `display` 都可能被压掉。
- 正文链接由 markdown 渲染、加不上类名，直接沿用上面的全站链接样式，`shared/markdown.css` 不单独定义 `a`。

---

## 玻璃拟态

| 类名          | 用途                                                                                                                                                                                                                                                                       | 示例                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `.glass`      | 全站磨砂效果**唯一定义**：透明底 + 磨砂（`backdrop-filter` 取 `--blur`）+ 1px 内描边 + 统一投影 `--shadow`；凡需要磨砂观感的元素都挂它                                                                                                                                     | `<div class="glass">`                             |
| `.glass-tall` | 超高容器（内容可能超过手机 GPU 纹理上限约 4096px）的磨砂回退：容器自身不模糊，改由一屏高（100vh）的 `sticky` `::before` 承担；不支持 `overflow: clip` 的浏览器自动退回容器直接模糊。容器自身不设 padding、不自己滚动，见 `src/features/posts/styles/elements.css` 里的注释 | `<article class="post-content glass glass-tall">` |

背后是固定背景（`.bg`）还是页面内容（固定顶栏盖住滚动内容），都直接挂 `.glass`，`backdrop-filter` 实时采样绘制在背后的像素。超高卡片追加 `.glass-tall`。磨砂观感强弱取决于背景预设的高频细节，见「全站背景」节的「高频细节是磨砂感的前提」。

---

## 页面结构与全局宽度

**全局宽度规则**：宽度由 BaseLayout 的主内容行 `.page-main` 统一执行，**页面不声明外层宽度**——桌面端 `.page-main` 两侧各空 `--page-gutter`（56px），不设最大宽度；移动端（≤768px）两侧各空 `--page-gutter-mobile`（16px）。两个令牌在 `variables.css`；导航内层与页脚内层用与 `.page-main` 完全相同的公式（全站唯一的宽度机制），左右边缘与页面内容在任何宽度下对齐（导航内容 logo + 七个链接约 640px，最窄桌面视口 769px 时内容盒 657px，放得下不折行；链接 padding 10px / gap 2px 是为七个链接收窄的）。行内两列：常驻侧栏（宽 `--posts-side-w` 260px）+ `main#swup` 内容列（flex 居中）。内容列 `.page-main > .hero` 带 `align-self: stretch`——行内默认 `align-items: flex-start` 会让列高塌成内容高，拉伸后它纵向填满整行（行本身是 `.page` 列里 `flex: 1`、撑满视口高），首页 `.content-wrapper` 的 `margin: auto 0` 才靠这里的富余高度垂直居中（重构进行级布局时曾丢这条，首页贴顶，见 `TROUBLESHOOTING.md` #41）。侧栏顶偏移 `--posts-side-offset` 由 `posts-shell.ts` 实测「页锚（`data-posts-anchor` 的页头/面包屑条）高度 + `--posts-offset-gap`」写入行内联变量（侧栏 `padding-top` 带 0.4s 过渡，只在锚高变化——标题换行 / 窗口缩放——时平滑补差），CSS 里只留常见首帧的默认值（列表与文章都是 50px = 36px 锚 + 14px 间隙——两界面同值，切页时侧栏零位移；改 `.posts-page` / `.posts-article-main` 的间隙必须同步改这里，否则首帧偏移错 8px）。页面最外层元素要收窄内容列就写 `width: 100%` + `max-width`；**不要只写 `max-width` 不写 `width`**——`main#swup` 是 flex 容器，auto 宽度按内容尺寸收缩，纯中文内容的 max-content 约等于一个字宽，页面会塌成一条窄缝。首页的 `.content-wrapper` 是 `width: 100%` + 居中：桌面端左 360 + 右 340 两栏保持设计宽（不拉伸不压缩），整组在内容区内居中，828px 视口时恰好顶到两侧留白线；手机端与 769~827px 走单栏，单栏填满整盒、顶到留白线（组件级断点，同文章详情 850px 隐藏右侧目录一个先例）。

**后台滚动外壳**：`html`、`body`、`.admin-shell` 与 `.admin-content` 不承担内容纵向滚动；`.admin-main`（`#swup`）是唯一纵向滚动容器，顶栏与桌面侧栏固定。自定义滚动条从顶栏底部开始，拖拽只读写 `.admin-main` 的滚动状态，不操作 `window`。

`body.is-dragging-scrollbar`：自定义滚动条拖拽态，按住滑块期间整页光标固定 `grabbing`（`ui/scrollbar.ts` 增删；`:root` 前缀抬权重压过组件 scoped 的 cursor 规则）。`body .swup-progress-bar`：swup 切页进度条的高度与颜色覆盖（元素本身由 `@swup/progress-plugin` 动态插进 body 顶部，无静态标记，见 `astro.config.ts` 的 `progress: true`）。

> 切页转场见下方「切页转场」节（swup 的 html 类驱动 `#swup` 整块 CSS 动画）。

---

## 切页转场（swup 的 html 类驱动）

`astro.config.ts` 的 `animationClass: 'transition-'` 让 swup 等待匹配 `[class*="transition-"]` 元素上的动画——每份页面只保留一个等待容器：前台 PageRow / PostsRow 的 `<main class="hero transition-page" id="swup">` 与后台 AdminLayout 的 `<main class="admin-main transition-page" id="swup">`。切页因此是整块 CSS 动画：swup 等退出播完才替换 DOM、等进入播完才收尾，无 JS 编排。

swup 切页时 `html` 依次挂三类：`is-changing`（覆盖整个窗口：退出开始 → 进入结束）、`is-leaving`（退出期）、`is-rendering`（进入期）。前台转场分布在 `src/assets/css/global.css` 与 `src/features/posts/styles/shell.css` 各自的「切页转场」块：前者定义所有界面共用的进退动画，后者处理文章常驻件与左缘车道。整体行为如下：

- **退出**：所有页面整块下移渐隐，`forwards` 钉住终帧；文章详情页离开时也走这一条。
- **进入**：所有页面前台统一整块上移、不做透明度渐显——毛玻璃与正文都从首帧直接显示，玻璃始终保留模糊；
- **行级侧栏 / 搜索框 / 左缘常驻盒默认同曲线**：`.global-sidebar`、`.posts-search-float` 与左缘常驻盒 `.posts-edge-float` 在 `#swup` 外、不在整块动画里，各挂一条同样的 `page-exit` / `page-enter`，规则上的 `:not(.is-transition-still)` 把本次应原地站住的元素摘出。仍标记由 `posts-shell.ts` 在 `swup:visit:start` 标、`visit:end` 摘除（源页按行变体判——变体在 `swup:content:replace` 同帧翻成目标页的——目标页按 URL 判）：区内切换（源页与目标页都在文章区）标侧栏与左缘盒（侧栏在两种变体里同位常驻，顶偏移同值、只有内部内容态变化，全程原地不闪；盒不位移、车道等新页落地才变，见下条）；列表页之间再标搜索框（只在列表 ↔ 详情之间才隐显）；进 / 出普通页时三者本就隐藏，同曲线只命中不可见元素；
- **左缘条常驻盒**：页头 / 面包屑的显示实例。`src/features/posts/scripts/edge-float.ts` 把 `#swup` 里的驱动条（`.posts-edge-slot` 内的 `.posts-header` / `.posts-breadcrumb`）深克隆进盒（车道 `.posts-edge-content`），并在行上加 `is-edge-live` 隐掉驱动条（visibility 不影响布局，叠放测算 / 锚高度观察仍照读驱动条）；无 JS 时驱动条照常显示作回退。盒 top 取 `--posts-edge-top`（与行 padding-top 同值），文章变体 ≥851px 右缘收进「目录宽 + 行间隙」与驱动条像素级重合（目录隐藏时通栏），z-index 20 与包裹槽同档（DOM 在槽后，压过驱动条）、低于搜索浮层（30）；
- **区内切换的车道**：盒被标 `is-transition-still`（时机见上条）时不位移（不命中上面的同曲线规则），盒内车道 `.posts-edge-content` 等新页落地才变：fetch 等待期旧车道保持可见，`swup:content:replace` 后 `edge-float.ts` 给旧车道标 `is-edge-out` 播 `edge-blur-out`（`forwards` 钉住终帧）、播完换入带 `is-edge-in` 的新克隆播 `edge-blur-in`（半径 `--page-edge-blur`；车道是单条小栏不是栅格，逐帧 blur 代价可接受）；标 `is-edge-out` 前先摘 `is-edge-in`，两类不会同车道共存；驱动条本体在 `#swup` 内随整块位移，但被 `is-edge-live` 隐着、不参与视觉；
- **玻璃过渡**：玻璃白色填底随切页渐变；进入时不再给玻璃祖先或正文框叠加透明度动画，模糊从首帧起持续采样背景。

`prefers-reduced-motion` 把时长压到 0.01s（近似瞬时）但保留动画——设 `none` / `0s` 会让 swup 不等且打警告（20.2）。转场动画的时长全读 `--t-page-exit` / `--t-page-enter`，`variables.css` 在减动效块覆写这两个令牌即整体压缩，无需逐元素镜像。后台自身无动画：`_admin/css/base.css` 用 0.01s 空动画满足 swup 等待目标，切页仍瞬时（同时消 "No elements found matching animationSelector" 警告）。完整机制与取舍见 `TROUBLESHOOTING.md` 第 20 / 37 条。两份转场块的词汇表均由质检 `check-transition`（`tests/quality/transition.mjs`）焊死：块内只引用稳定词汇（相位类、`is-transition-still`、常驻元素类名），行变体类等「原因类」禁止写入——新增「站住」的情况 = `posts-shell.ts` 加一个标记。

---

## 断点

**断点不是全站统一的一套，每个版面按自己的装得下 / 装不下划线**——这是刻意的，不要为了「整齐」把它们合并成一个值。

| 断点                                         | 出现范围                                                                                                                                                                         | 划分的是什么                                                                                                                                                                                                      |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `768px` / `769px`                            | 全站（`nav/breakpoint.ts` 与各 CSS 同值）                                                                                                                                        | 手机 ↔ 桌面这条总分界                                                                                                                                                                                             |
| `850px`                                      | `src/features/posts/scripts/swup-widgets.ts` · `src/features/posts/scripts/toc.ts` · `src/features/posts/layouts/PostsShell.astro`                                               | 文章详情页右侧目录栏还显不显示（≤850 隐藏并移入抽屉）                                                                                                                                                             |
| `1150px` / `1151px`                          | `src/features/posts/scripts/swup-widgets.ts` · `src/features/posts/scripts/row-state.ts` · `src/features/posts/layouts/PostsShell.astro` · `src/features/posts/styles/shell.css` | 文章详情页正文 + 常驻侧栏两列还容不容得下（侧栏 ≥1151 显示）                                                                                                                                                      |
| `1100px`                                     | `src/pages/admin/_admin/css/content-admin.css` · `src/pages/admin/_admin/js/editor-page.ts`                                                                                      | 后台文章编辑工作台还容不容得下分栏（≤1100 禁用分栏并切到源码模式）                                                                                                                                                |
| `max-aspect-ratio: 3 / 4`                    | `src/assets/backgrounds/css/*.css` 五个预设各自内部                                                                                                                              | 窄高竖屏下重排色斑，避免渐变被拉成竖条                                                                                                                                                                            |
| 页面专属值（如首页 `827px`、关于页 `848px`） | 只在那个页面自己的样式里                                                                                                                                                         | 该版面压到多少会挤（首页两栏最小总宽 716 + 两侧 112 = 828；关于页两列 2×360 + 16 gap + 2×56 留白 = 848。低于它就转单栏，此时「自述卡跟左列等高」的 `contain: size` 必须一起撤掉，否则独占一行会把 auto 高压成 0） |

改一处断点时，只同步「同一个版面规则」里的其它处（写死的地方都有注释指向）；**不要**顺手把别的页面拉齐到同值——那不是漏改。

---

## 全站背景（`src/assets/backgrounds/`）

背景是**方案制**的：`src/data/background.ts` 是唯一编辑点，`type` 选 `'css'` 或 `'image'`，`path` 只填文件名（不含目录），`type` 决定去 `css/` 还是 `images/` 找。

```ts
export const background = {
  type: 'css', // 'css' 用 css/ 里的样式绘制，'image' 用 images/ 里的图片
  path: 'ocean.css', // 只填文件名，写错会在构建期直接报错
  scrim: 0, // 图片压暗强度 0~1，0 为不压暗（css 方案忽略）
};
```

图片方案的**铺图方式固定、不接受配置**：高度永远撑满视口，宽度取「容器宽」与「按高度缩放后的图宽」中的较大者——视口比图片更宽时横向拉伸填满，更窄时把超出的左右居中裁掉。纹理变量（`--bg-image` / `--bg-ratio` / `--bg-scrim`）由 `Background.astro` 从图片自身读出后写到 `.bg` 元素的行内样式上，同时也挂到 `:root`（供需要复刻背景的局部效果读取，如关于页时间轴的两端渐隐）——**换图片不用改任何配置**。

机制：`astro.config.ts` 里的 `backgroundPreset` 插件在**构建期**把这个字符串翻译成字面量 import 并交给 `virtual:background` 虚拟模块。因此**只有被选中的那一个预设会进产物**，`css/` 和 `images/` 里放多少备用预设都不影响构建体积。代价是**改了 `background.ts` 要重启 `pnpm dev`**（`pnpm build` 不受影响）。

背景容器写在 `global.css`：`.bg` 是全站背景容器（`position: fixed` + `z-index: -1` + `height: 100lvh`，由 `Background.astro` 渲染，不属于任何预设）；图片方案的真实那层 `.bg--image` 带首载淡入（`is-ready`）标记；背景容器克隆 `.bg--clone`（目前只有时间轴两端渐隐用，`Timeline.svelte` 在遮罩层里放一份，跟着铺同一张图、同一套预设，`z-index: 0` 不出所在层）；铺图规则一处写给两层（`.bg--image, .bg--clone`）：用 `--bg-image`（缺省 `none`），`background-size` 取 `max(100%, 100lvh * --bg-ratio) 100%` 实现「高度撑满 + 宽度取大者」；图片方案可选压暗层强度取 `--bg-scrim`（默认 0），真实那层用伪元素、克隆层用子元素，避开预设自己的 `::before`。

### 预设

| 文件                | 说明                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `css/blueprint.css` | 蓝图网格，保留备用。`#041b41` 深蓝底 + 100px 主网格（2px 线）与 20px 细网格（1px 线）双层正交线网，叠中上方冷光、左下与右下色斑、四角压暗；径向 mask 让网格向四周淡出。含高频细节，毛玻璃磨砂感明显                                                                                                                                               |
| `css/ocean.css`     | 深蓝夜海：深海蓝（左下沉底，主）/蓝紫（右上提亮）/靛蓝（中部）/淡蓝（顶部高光）4 团低饱和色斑；底色 `#0a1424`。纯低频渐变，无图案层                                                                                                                                                                                                               |
| `css/aurora.css`    | 分层极光渐变，保留备用。低频渐变，毛玻璃模糊感不如 ocean 明显                                                                                                                                                                                                                                                                                     |
| `css/wave-dots.css` | 遮罩波浪点阵，保留备用。10px 周期圆点作高频层，两层 `mask-image`（斜向条纹 + 中心椭圆）把点阵裁成两条波浪带；底色 `#08111e`。含高频细节，磨砂感明显                                                                                                                                                                                               |
| `css/honeycomb.css` | 保留备用。蜂窝六边形线网：一格尖顶正六边形（边长 28px，重复单元 `√3·s × 3s`）画成内联 SVG data URI 平铺，1px 浅蓝线（`#A8CCF5`，`stroke-opacity .15`）压在 `#041b41` 深蓝底上，叠顶部冷光、中上方冷光、左下与右下色斑、四角压暗（共五层）。**不做遮罩，蜂窝铺满四角**；**完全静止，没有任何动画**，手机与桌面同一格子尺寸。含高频细节，磨砂感明显 |

预设只写 `:root` 令牌与 `.bg::before`（可选再加 `.bg::after`）伪元素，容器样式一律不动。选择器写 `.bg` 而不是 `.bg--image`，克隆层（`.bg--clone`）才会跟着同一个预设一起画——时间轴两端渐隐靠这一点与背景无缝对上。

**兜底色只在 `html` 上写一处**：`global.css` 的 `html` 写 `background-color: var(--bg-base, #000)`——**优先用预设自带的 `--bg-base`**（每个 CSS 预设在自己文件顶部的 `:root` 里声明）；图片方案不打包任何 CSS 预设，没人声明 `--bg-base`，回退纯黑与首载 loading 屏衔接。所以**换预设只改 `src/data/background.ts`，不用再回头同步 `global.css`**。

不要为「图片方案的兜底色」再加令牌或做特判：切图片方案只是临时折腾，固定纯黑兜底够用，为它引入一层通用令牌会让这套回退变复杂，不值得。

`.bg` 上**不要**再写一份底色：预设的 `::before` 自己铺的就是不透明底色，那一层本来就被盖住（实测写与不写最大差 2/255，可忽略）。**但 `html` 这处不能删**——它管过度滚动回弹时露出的画布色（手机拉到顶/底那一下）与背景渲染前的防白闪；有预设时它就是预设底色，没了它连用预设都会闪白。

**网格层怎么加**（`blueprint.css` 是范例）：线只走横竖、周期取整数倍、线端收在同一位移（`background-position` 写负的线宽，避免 1px 线跨半像素糊成两像素灰边），再加一层径向 `mask` 让线网向四周淡出。**不要用斜向亚像素条纹**，它和线网会干涉出摩尔纹。

**斜向 / 闭合图案用内联 SVG，别硬拼渐变**（`honeycomb.css` 是范例）：蜂窝这类要闭合的图形，边方向是 30° / 90° / 150°，用 `linear-gradient` 拼竖边时只能画满高竖线，切出「只占 1/3 高度」的那一段得再套遮罩，硬色标相位极难对齐，画出来会变成菱形或竖条而不是六边形。改成一格图案写成 SVG、再以 `url("data:image/svg+xml,...")` 平铺就精确得多，且仍是单文件、无图片请求。两个必须注意的点：**SVG 属性一律用单引号**（`url("...")` 的定界符是双引号，属性里再出现双引号会把 URI 提前截断，图案整个不显示且不报错）；周期常带小数（`√3·28 = 48.4974`），`background-size` 要写足精度，别四舍五入。

**高频细节是磨砂感的前提**：`backdrop-filter` 的 `blur()` 只抹得掉高频细节，对纯渐变模糊前后几乎一致。纯渐变预设（如 `ocean.css`）没有图案层，玻璃卡的「磨砂感」会弱（卡片靠 1px 内描边与统一投影 `--shadow` 保持轮廓）；带高频层的预设（`blueprint.css` 的 20px 细网格、`wave-dots.css` / `honeycomb.css` 的线网点阵）磨砂感明显。这是取舍，不是 bug。

**预设默认不含脚本、不含图片请求**（图片方案除外），各层绘制一次即静态常驻，滚动与 swup 切页都不触发背景重绘——玻璃卡的 `backdrop-filter` 采样到的始终是稳定像素。窄高竖屏（`max-aspect-ratio: 3 / 4`）重排色斑，避免渐变被拉成竖条。

**动效默认不加**：背景静态预渲染最省，滚动时不重绘也不合成。纵深与「科技感」优先用**静态手段**做——色斑层次、顶部冷光定出光源方向、四角压暗收拢视线、高低频叠加。

真要做动效，**只动 `transform` 与 `opacity`**：这两样由合成器处理，不重绘、不重新光栅化，也不用定时器。多条动效的周期取互质，错开后不会同步成一次整体的明暗闪动。

**性能红线：不要用动画平移 `background-position`。** `background-position` 是绘制属性而非合成属性，动画它意味着**每一帧都要把那几层径向渐变整块重新光栅化**，是滚动明显发卡的主因。同理别去动画 `background-size`、`filter`、`mask` 这类属性。

真的加动效时守两条约束：**位移幅度必须小于放大留出的边距**（`scale(1.05)` 只多出 2.5%，位移就得压到 ±0.9% 以内，否则放大后的边会被推进视口，露出 `html` 兜底色）；**压 `opacity` 前先确认预设底色与 `--bg-base` 同色**，否则半透明处透出来的是另一个颜色。全部动效都要在 `prefers-reduced-motion: reduce` 下停掉。

**背景铺满，不要用 mask 做暗角淡出**（`honeycomb.css` 的教训）：给线网层加径向 `mask-image` 让四角淡出后，左下、右下角会**真的一个六边形都没有**（实测四角线像素 0.00%），用户会直接看出「角落缺了」。要压边角明暗就用低频层里那层四角压暗（`radial-gradient` 的黑色渐变），不要动线网本身。

**改多层的预设时，层数与层序要能独立看懂**：`.bg::before` 的 `background` 简写逐层带注释，增删一层只影响这一条规则（各层都是整屏图幅时（如 `honeycomb.css`）可省略逐层 `background-size` / `background-position` 列表）；竖屏 / 手机端换排布时改的是简写里对应的渐变层，覆盖时**底色必须写回**（它是简写完整值的一部分，漏了底色会被清掉）。

**会持续改变背景颜色的动画最费**：`hue-rotate` 这类让色相一直在变的动画，玻璃卡的 `backdrop-filter` 每帧都要重新采样重糊，滚动时的合成开销高于静态预设——这是**用开销换观感**，`prefers-reduced-motion: reduce` 下这类动画同样要停掉。

**配色经验**：色斑不要等强度堆叠，分主次才不发闷。单色系预设要**把色相统一在一个区间**（`ocean.css` 是 214°~228° 的蓝—蓝紫），不要掺入区间外的偏绿色相（如 201° 青绿），会与整套蓝色打架。注意这条**只适用于单色系预设**：刻意走多彩路线的预设（色相横跨全环）不做色彩收敛。选预设时先确定走哪条路线，别把两套标准混用。

**排版经验**：**不要用斜向亚像素条纹**（`repeating-linear-gradient` 配 1px），它在屏幕上会和大面积线网干涉出摩尔纹，是「看着怪」的常见来源。多层图案时周期取整数倍，避免互相拍频。**要「没有形状」的彩色背景就别加图案层**：点阵、条纹、网格都会读出可辨认的形状，只用大半径径向渐变 + `blur()` 柔化边界即可（`ocean.css` 是范例）。

**加新预设**：把 `.css` 丢进 `css/`（或把图片丢进 `images/`），再把 `src/data/background.ts` 的 `path` 改成文件名即可，产物零增长。

---

## 文章区几何（posts-listing.css + PostsShell.astro）

> 类名见 `docs/REGISTRY.md`，这里只写几何规则与联动值。

- **左缘元素同位同高（桌面）**：列表页头 `.posts-header` 与文章面包屑条 `.posts-breadcrumb` 都占行左上角一格，都 **36px**（页头 = max(标题 25.6、搜索占位 36)；面包屑 `height: 36px` + flex 居中）。像素级等高，不是「差不多」。
- **文章区行几何（桌面）**：行 `padding-top` 82px（普通页 84px 不动）+ 36px 条 + 14px 间隙 = **内容顶 132px**；搜索胶囊 82–118、中心 100 ≈ 导航底(69)→内容顶(132) 窗口中心 100.5。82 / 36 / 14 三值联动，改一起改（`src/features/posts/styles/shell.css` 变体块注释有互指）。
- **右侧目录**：sticky top 82px 夹持（与面包屑顶共线，顶差切页时会闪）、≤850px 隐藏、宽 240px。
- **手机端（≤768px）**：导航 57px 更矮 → 列表行 `padding-top` 73px、文章行 70px + 面包屑 28px + 间隙 13px = **正文大框顶 111px**（对齐列表搜索框顶 110.6，切页时正文卡正好落在搜索框消失的位置）；双行页头 = 标题 21.6 + 间隙 16 + 搜索 36 = 73.6。
- **切页转场**：所有页面退出时整块下移渐隐；全部前台页面进入时只整块上移，不做透明度渐显，毛玻璃与正文从首帧直接显示。
- **搜索框行级常驻**：真搜索框是 `PostsRow` 渲染在行内（`main#swup` 之外）的 `.posts-search-float`，swup 永不触碰（节点不摘出 / 不重插，backdrop 层与投影不重建、切页零闪）；页头只留 `.posts-header-search` 空占位；浮层基线位是 CSS（与占位重合：桌面 top = `--posts-edge-top`、右缘贴行右缘、宽度与占位同表达式，移动 = 缘顶 + 标题行高 1.35rem + 页头间隙 16px，同值契约见 src/features/posts/styles/shell.css 该块注释），`posts-shell.ts` 的 `placeFloat` 走 offset 链覆写运行时实测（offset 是布局坐标，不受转场位移影响，见 TROUBLESHOOTING 第 42 条）。
- **`.posts-search-float` 的 CSS 不写 opacity 过渡**：`settle` 仍即时落位 opacity（不走过渡），CSS 只管 `visibility / pointer-events` 随行变体类瞬时翻转；切页出入场由「切页转场」节的 `page-exit` / `page-enter` 动画承担，与 settle 的落位互不干扰（动画播放期压过内联值）。

---

## 首载：CSS 内联与 loading 屏

- **外链 CSS 是渲染阻塞资源**（高延迟下白屏时长 = HTML + CSS 串行等待），所以 `astro.config.ts` 的 `inlineCss()` 钩子在构建后把 head 里全部 `link[rel=stylesheet]` 内联成 `<style>`——首帧第一块 HTML 解析完即可画。**别走「preload + onload 切 rel」的非阻塞路径**：`SwupHeadPlugin` 按 `outerHTML` diff head、`awaitAssets` 只等 `link[rel=stylesheet][href]`，切 rel 后新旧标签对不上，每次切页 remove + 重加样式表、闪样式；内联 `<style>` 被 head diff 天然处理（同步生效），不碰 swup。
- **`#boot-splash` 首载 loading 屏（BaseLayout 自持）**：body 第一个元素 + head 的 `<style is:inline>` + head 顶部 `js` 类门 + body 尾部淡出脚本，自足、不依赖任何外部资源，随首帧画出；在 `window load` 时先滑满进度条、再整屏渐隐（最少 200ms、5s 超时兜底），揭幕推迟到页面资源就绪，用户揭开后看到的是加载完整的页面；`prefers-reduced-motion` 下动画全停。**这块必须自足**：首帧只能依赖它自己，颜色与时长全是局部值，唯一例外是背景底色 `var(--bg-base, #000)`（CSS 预设取预设底色衔接、图片预设回退纯黑）。
- **背景图**：`Image` 预热走缓存，就绪后给 `.bg--image` 加 `.is-ready` 自行 0.8s 淡入（`prefers-reduced-motion` 不淡入直接显示）；兜底超时路径（图未就绪）下背景图到位后自行淡入，不 pop。
- **怎么确认**：构建后 `dist/**/*.html` 搜 `link rel="stylesheet"` 0 命中；`dist/index.html` 的 body 第一个元素是 `#boot-splash`。

---

## 组件级与自持样式

- **抽屉骨架**（`src/features/posts/styles/drawer.css`）：`PostsDrawers` 里两个右侧抽屉（目录 / 筛选）共用一套骨架，各自只留差异；`visibility` 延迟 0.25s 撤，让滑出动画播完；≤768px 标题栏收成 56px 高，目录抽屉桌面 68px 高是组件内差异，写在 `PostsDrawers` 的 `<style>` 里。组件里的 `toc-modal-*` / `pfilter-modal-*` 类是 JS 钩子（`[data-toc-close]`、目录节点的宿主容器）与 `:global` 适配的锚点。
- **灯箱**（`src/features/posts/styles/lightbox.css`）：PhotoSwipe 主题微调，随 `lightbox-core.ts` 懒加载，不进首屏产物。
- **骨架屏**（`shared/skeleton.css`）：`.skeleton` 加载占位闪烁动画，加在任意元素上即可。
- **导航下划线**（`NavBar.astro` 组件内）：静态线由 `is-active` / `aria-current` 服务端渲染、首屏可见不依赖 JS（选择器带 `:not(.js-ready)` 只画接管前）；共享线 JS 接管后是下划线的唯一画者，motion 驱动（`cubic-bezier(0.32, 0.72, 0, 1)`），时长按「起点 → 终点」实际位移成比例（`450–700ms`，位移 ×3.4ms，上下限夹取）；桌面导航只变文字色、不挂 `.hoverable`（那会加白底描边，导航只要字体高亮），手机端下拉菜单仍是 `.hoverable` 反馈。细节读 `nav-indicator.ts`。
- **圆形按钮**（`index.astro` 页内自持）：首页社交按钮的 40px 毛玻璃圆钮（内部图标 20px，行内间距 12px，六个一行的尺寸），尺寸写在页面 `<style>`，磨砂与投影来自挂的 `.glass`，悬停反馈靠 `.hoverable`，不进公共文件。
- **头像**：白环 + 圆形裁切、尺寸由 `--avatar-size` 变量控制，定义在 `utilities.css`，4 处调用只覆写 `--avatar-size`；光环观感值（0.9 白环 + 0.25 白辉光）按白名单第 3 类 4 处各自持。
- **数据卡片**（`DaysCounter.svelte`）：只服务这一个组件，样式写在组件 `<style>` 里（scoped），不进公共文件。
- **侧边按钮**（`SideWidgets.astro`）：侧边悬浮按钮组（返回顶部、到底部、目录、进度等）44px 磨砂圆角方块，磨砂来自标记里挂的 `glass` 类，样式自持在组件内；swup 切页时组容器加 `.navigating` 类隐藏所有按钮。
- **图片占位与失败降级**（`shared/image-fallback.css`）：降级逻辑在 `src/assets/js/ui/image-fallback.ts`——封面类（详情页封面 / 列表卡片封面）失败时把 `<img>` 从 DOM 摘掉、露出容器自带的占位图标与底色；其余图片失败时替换为图标占位块。本地图与外链图都适用。
- **Markdown 正文**（`shared/markdown.css`）：排版留在本文件（标题、列表、代码块、表格、脚注），组件不需要额外处理；引用块左侧竖条用 `::before` 伪元素画并带圆角（`border-left` 是直角，与圆角并排会在角落露出缺口），表格用 `border-collapse: separate` + `border-spacing: 0` 才兑现得了 `border-radius`。**代码高亮色板在 `src/assets/css/shared/variables.css`**：`astro.config.ts` 的 `markdown.shikiConfig` 用 Shiki 的 `css-variables` 主题，Shiki 不写死 hex、只输出 `var(--astro-code-*)` 引用，色值全部由 `--astro-code-*` 令牌定义（见「令牌」表），改配色只改 `src/assets/css/shared/variables.css`，不动构建配置；变量名是 Shiki 固定的一套，换主题配置时这些名字要跟着核对。
- **页面标题**：项目 / 友链 / 赞助 / 文章列表共用的入口标题（左图标 + 文字，字号 / 颜色全站一份，改一处全站生效，文字阴影走 `--shadow`）；文章区页头标题同时挂 `.posts-title`（36px 左缘条，见「文章区几何」），手机端标题居左、上下间距 16px 与标准页统一。
- **后台**（`src/pages/admin/_admin/css/`）：`base.css`（重置 + 文字链接 + swup 进度条 + 切页等待占位动画 + 滚动条拖拽态，经 `@import` 引 `variables.css`）+ `variables.css`（后台全部令牌，蓝白商业风独立一套：底色 / 表面 / 主色蓝 / 文字 / 描边 / 遮罩 / 投影 / 圆角 / 动效 / 侧栏 `--nav-*`，与前台零共用零拷贝）+ `admin.css`（常驻外壳、侧栏、顶栏、抽屉与页面通用布局）+ `elements.css`（通用卡片、表单、按钮、提示与 skeleton）+ `data-admin.css`（个人资料页签、结构化数据表单及文件列表布局），由 `AdminLayout` 引入。页面专属样式由页面入口直接引入：`admin-dashboard.css` 只负责 `/admin/` 工作台布局；`categories-admin.css` 负责分类树 + 详情工作台；`posts-admin.css` 负责文章列表表格、筛选、批量操作与分页；`content-admin.css` 提供文章列表与编辑页共用的内容面板、表单、对话框及编辑器 Markdown 工具栏、分栏 / 源码 / 实时预览、源码行提示与活动预览块。后台始终保留，依赖边界见 `docs/reference/FEATURES.md`；不 import 前台任何 `src/assets/css/`，也没有磨砂与背景容器（页面底色是平铺的 `--page-bg`，白底 + 细边框 + 轻投影，无 `backdrop-filter`，悬停 / 聚焦效果在 `_admin/css/` 里自写）。前台与后台需要同一元件时，把规则拷进各自目录，不跨目录 import。

---

## 新增 CSS 的规则

1. **高频复用的元件**（卡片/按钮/输入框这种积木）按归属写 `src/assets/css/utilities.css` 或 `src/features/posts/styles/elements.css`；**后台专属**的写在 `src/pages/admin/_admin/css/`（基础样式进 `base.css`、布局进 `admin.css`、元件进 `elements.css`）；**页面内容排版**（标题/描述/座右铭）写各页 `<style>` 或页面组共享文件；组件私有的写在组件 `<style scoped>` 里
2. **新变量**：全站用的写 `variables.css`，共享 Markdown 高亮写 `src/assets/css/shared/variables.css`，文章专属写 `src/features/posts/styles/variables.css`，后台用的写 `src/pages/admin/_admin/css/variables.css` 的 `:root`，命名用 `--xxx` 前缀
3. **骨架屏相关**写在 `shared/skeleton.css`
4. **文章列表共享样式**写在 `src/features/posts/styles/posts-listing.css`
5. **全站背景**改 `src/data/background.ts` 一处即可；预设写在 `src/assets/backgrounds/` 下，别在组件里另起背景层
6. **命名**用 BEM 风格或简短语义名，避免和组件样式冲突
7. **要悬停效果就给元素挂 `.hoverable`**，不要在组件里另写 `:hover` 定白底/描边色；浓淡统一改 `variables.css` 的 `--hover-*`。挂 `.hoverable` 的元素**不要自己写 `transition`**（会盖掉全站悬停过渡，见「悬浮反馈」）
8. **悬停提亮的过渡时长一律写 `var(--t-hover)`**（`variables.css`，全站悬停提亮时长的唯一来源），不要在各处硬编码 `0.15s` / `0.2s` / `0.25s` 这类时长；位移 / 开合 / 显隐 / 图片缩放等其他动效仍各自定
