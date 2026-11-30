// pages.ts — 后台页面控制器（仪表盘 / 文章列表 / 文章编辑 / 分类管理 / 站点数据页）
// 用法：由 AdminLayout 引入：import "./js/pages"
// 模块只在首次加载求值一次；swup 换掉 #swup 里的内容后由 boot() 重新绑定当前页面。

import { initDataForm } from './data-form';
import { retakeBaseline } from './dirty-guard';
import { DATA_PAGE_SPECS } from './data-schemas';
import {
  formatError,
  getFileTextOrNull,
  listCategoryMeta,
  listPostFiles,
  type TreeEntry,
} from './github';
import { renderHead, renderRateLimit, setAccordion, setNavActive, setText } from './shell';
import { adminStore } from './store';
import { toast } from './toast';

const POSTS_PREFIX = 'src/content/posts/';

type Cleanup = () => void;

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function renderListSkeleton(list: HTMLUListElement, rows = 4): void {
  list.textContent = '';
  for (let index = 0; index < rows; index++) {
    const row = document.createElement('li');
    row.className = 'admin-skeleton-row';
    const line = document.createElement('span');
    line.className = 'admin-skeleton-line';
    row.appendChild(line);
    list.appendChild(row);
  }
}

function pageName(): string {
  return document.querySelector('[data-admin-page]')?.getAttribute('data-admin-page') ?? '';
}

/**
 * 顶栏在 #swup 之外，swup 换页不会替换它，所以标题得自己更新。
 * 文案取自当前页面根元素上的 data-admin-title。
 */
function syncPageTitle(): void {
  const root = document.querySelector('[data-admin-page]');
  const title = root?.getAttribute('data-admin-title') ?? '';
  const target = byId('admin-topbar-title');
  if (target && title) target.textContent = title;
}

/** 连上之后跑一次；断开再连会重跑 */
function whenConnected(run: () => Promise<void>): Cleanup {
  let loaded = false;
  return adminStore.subscribe((state) => {
    if (!state.connected) {
      loaded = false;
      return;
    }
    if (loaded) return;
    loaded = true;
    void run()
      .catch((err: unknown) => {
        loaded = false;
        toast(formatError(err), 'error');
      })
      // 成功失败都刷新：失败（如限流）时这次请求同样消耗/反映了额度
      .finally(renderRateLimit);
  });
}

/* ---- 仪表盘 ---- */
/** 首页「仓库状态」卡从 adminStore 取数；未连接 / 已连接的显隐由外壳的 .is-connected 类负责，这里只填值 */
function initDashboard(): Cleanup {
  function render(): void {
    const { connected, config, changes } = adminStore.state;
    if (!connected) return;
    setText('admin-dash-repo', `${config.owner}/${config.repo}`);
    setText('admin-dash-branch', config.branch);
    renderHead('admin-dash-head-link', 'admin-dash-head');
    setText('admin-dash-staged', String(changes.length));
  }
  return adminStore.subscribe(render);
}

/* ---- 文章列表 ---- */
function initPostsList(): Cleanup {
  const cleanups: Cleanup[] = [];
  const list = byId<HTMLUListElement>('admin-posts-list');
  const filter = byId<HTMLInputElement>('admin-posts-filter');
  const newPath = byId<HTMLInputElement>('admin-new-path');
  const newOpen = byId<HTMLAnchorElement>('admin-new-open');
  let files: TreeEntry[] = [];
  let isLoading = false;
  let loadFailed = false;

  function render(): void {
    if (!list) return;
    if (isLoading) return;
    const query = filter?.value.trim().toLowerCase() ?? '';
    const shown = query ? files.filter((f) => f.path.toLowerCase().includes(query)) : files;

    list.textContent = '';
    if (shown.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = loadFailed
        ? '文章列表加载失败'
        : files.length === 0
          ? '仓库里还没有文章'
          : '没有匹配的文件';
      list.appendChild(li);
      return;
    }

    for (const file of shown) {
      const li = document.createElement('li');
      li.className = 'file-row';

      // link-plain 退出全站文字链接样式：这一行是整行悬停（底色 + 提亮），不画下划线
      const link = document.createElement('a');
      link.className = 'file-link link-plain';
      link.href = `/admin/posts/edit/?path=${encodeURIComponent(file.path)}`;
      link.textContent = file.path.slice(POSTS_PREFIX.length);
      li.appendChild(link);

      list.appendChild(li);
    }
  }

  /** 新建文章的入口是普通链接，交给 swup 接管，避免整页刷新丢掉内存里的令牌 */
  function syncNewLink(): void {
    if (!newOpen) return;
    const value = (newPath?.value ?? '').trim().replace(/^\/+/, '');
    const path = value.startsWith(POSTS_PREFIX) ? value : POSTS_PREFIX + value;
    newOpen.href = `/admin/posts/edit/?path=${encodeURIComponent(path || POSTS_PREFIX)}`;
  }

  filter?.addEventListener('input', render);
  cleanups.push(() => filter?.removeEventListener('input', render));
  newPath?.addEventListener('input', syncNewLink);
  cleanups.push(() => newPath?.removeEventListener('input', syncNewLink));
  syncNewLink();

  cleanups.push(
    whenConnected(async () => {
      isLoading = true;
      loadFailed = false;
      if (list) renderListSkeleton(list);
      try {
        files = await listPostFiles(adminStore.state.config.branch);
        files.sort((a, b) => a.path.localeCompare(b.path));
      } catch (err) {
        files = [];
        loadFailed = true;
        throw err;
      } finally {
        isLoading = false;
        render();
      }
    }),
  );

  return () => cleanups.forEach((fn) => fn());
}

/* ---- 分类管理 ---- */
/**
 * 分类树由目录推出来：文章所在的每一层目录都是一个分类，有 index.json 但暂无文章的目录也算。
 * 单靠 index.json 推导会漏掉没配元数据的分类；index.json 存在与否只决定「有没有配显示名」。
 */
function initCategories(): Cleanup {
  const cleanups: Cleanup[] = [];
  const list = byId<HTMLUListElement>('admin-cats-list');
  const filter = byId<HTMLInputElement>('admin-cats-filter');
  let dirs: string[] = [];
  let withMeta = new Set<string>();
  let isLoading = false;
  let loadFailed = false;

  function render(): void {
    if (!list) return;
    if (isLoading) return;
    const query = filter?.value.trim().toLowerCase() ?? '';
    const shown = query ? dirs.filter((d) => d.toLowerCase().includes(query)) : dirs;

    list.textContent = '';
    if (shown.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = loadFailed
        ? '分类列表加载失败'
        : dirs.length === 0
          ? '还没有任何分类'
          : '没有匹配的分类';
      list.appendChild(li);
      return;
    }

    for (const dir of shown) {
      const li = document.createElement('li');
      li.className = 'file-row';

      // 分类没有独立页面可编辑，点进编辑器看它的 index.json（不存在就是新建）
      const link = document.createElement('a');
      link.className = 'file-link link-plain';
      link.href = `/admin/posts/edit/?path=${encodeURIComponent(`${POSTS_PREFIX}${dir}/index.json`)}`;
      link.textContent = dir;
      li.appendChild(link);

      if (!withMeta.has(dir)) {
        const chip = document.createElement('span');
        chip.className = 'badge';
        chip.textContent = '无 index.json';
        li.appendChild(chip);
      }

      list.appendChild(li);
    }
  }

  filter?.addEventListener('input', render);
  cleanups.push(() => filter?.removeEventListener('input', render));

  cleanups.push(
    whenConnected(async () => {
      isLoading = true;
      loadFailed = false;
      if (list) renderListSkeleton(list);
      try {
        const branch = adminStore.state.config.branch;
        const [files, meta] = await Promise.all([listPostFiles(branch), listCategoryMeta(branch)]);

        const set = new Set<string>();
        for (const file of files) {
          const rel = file.path.slice(POSTS_PREFIX.length);
          const parts = rel.split('/');
          // 末段是文件名，往上每一层目录都是一个分类
          for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/'));
        }
        // 只有 index.json、目录下暂时没文章的，也算一个分类
        for (const path of meta.keys())
          set.add(path.slice(POSTS_PREFIX.length, -'/index.json'.length));

        dirs = [...set].sort((a, b) => a.localeCompare(b));
        withMeta = new Set(
          [...meta.keys()].map((p) => p.slice(POSTS_PREFIX.length, -'/index.json'.length)),
        );
      } catch (err) {
        dirs = [];
        withMeta = new Set();
        loadFailed = true;
        throw err;
      } finally {
        isLoading = false;
        render();
      }
    }),
  );

  return () => cleanups.forEach((fn) => fn());
}

/* ---- 文章编辑 ---- */
function initEditor(): Cleanup {
  const cleanups: Cleanup[] = [];
  const textarea = byId<HTMLTextAreaElement>('admin-editor-text');
  const saveBtn = byId<HTMLButtonElement>('admin-editor-save');
  const deleteBtn = byId<HTMLButtonElement>('admin-editor-delete');
  const fileList = byId<HTMLUListElement>('admin-file-list');
  const fileFilter = byId<HTMLInputElement>('admin-file-filter');
  const editorStage = byId<HTMLElement>('admin-editor-stage');

  const requested = new URLSearchParams(window.location.search).get('path') ?? '';
  let currentPath = requested;
  let original: string | null = null;
  let files: TreeEntry[] = [];
  let isLoadingFiles = false;
  let loadFailed = false;
  let isEditorLoading = false;
  let isFileReady = false;
  let loadRequestId = 0;

  // 未暂存修改 = 该路径没有暂存且文本框内容不等于基线
  function isCurrentDirty(): boolean {
    if (!textarea) return false;
    const staged = adminStore.changeOf(currentPath);
    return !staged && textarea.value !== (original ?? '');
  }

  function setEditorLoading(loading: boolean): void {
    isEditorLoading = loading;
    editorStage?.classList.toggle('is-loading', loading);
    editorStage?.setAttribute('aria-busy', String(loading));
    if (saveBtn) saveBtn.disabled = loading || !isFileReady;
    if (deleteBtn) deleteBtn.disabled = loading || !isFileReady;
  }

  function renderFileSkeleton(): void {
    if (!fileList) return;
    renderListSkeleton(fileList, 5);
  }

  function renderFiles(): void {
    if (!fileList) return;
    if (isLoadingFiles) return;
    const query = fileFilter?.value.trim().toLowerCase() ?? '';
    const shown = query ? files.filter((f) => f.path.toLowerCase().includes(query)) : files;

    fileList.textContent = '';
    if (shown.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = loadFailed
        ? '文章列表加载失败'
        : files.length === 0
          ? '仓库里还没有文章'
          : '没有匹配的文件';
      fileList.appendChild(li);
      return;
    }

    for (const file of shown) {
      const li = document.createElement('li');
      li.className = 'file-row';
      if (file.path === currentPath) li.classList.add('is-active');

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'file-link';
      button.textContent = file.path.slice(POSTS_PREFIX.length);
      button.addEventListener('click', () => void openFile(file.path));
      li.appendChild(button);

      fileList.appendChild(li);
    }
  }

  async function openFile(path: string): Promise<void> {
    if (!textarea) return;
    if (isCurrentDirty()) {
      if (!window.confirm('当前文件有未暂存的修改，继续会丢弃它们，确定？')) {
        return;
      }
      toast('已丢弃未暂存的修改');
    }
    const requestId = ++loadRequestId;
    setEditorLoading(true);
    isFileReady = false;
    try {
      const staged = adminStore.changeOf(path);
      if (staged) {
        original = staged.original;
        textarea.value = staged.content ?? '';
      } else {
        const remote = await getFileTextOrNull(path, adminStore.state.config.branch);
        original = remote?.text ?? null;
        textarea.value = remote?.text ?? '';
      }
      if (requestId !== loadRequestId) return;

      currentPath = path;
      // 程序化装文不算用户修改：基线跟着推进，没动笔时离开不拦
      retakeBaseline();
      isFileReady = true;
      renderFiles();
    } catch (err) {
      if (requestId !== loadRequestId) return;
      toast(formatError(err), 'error');
    } finally {
      if (requestId === loadRequestId) setEditorLoading(false);
    }
  }

  function save(): void {
    if (!textarea) return;
    if (isEditorLoading) {
      toast('文件还没加载完，稍等', 'error');
      return;
    }
    if (!isFileReady) {
      toast('先在左侧选一个文件', 'error');
      return;
    }
    if (!currentPath) {
      toast('先在左侧选一个文件', 'error');
      return;
    }
    const staged = adminStore.changeOf(currentPath);
    const baseline = staged ? staged.content : (original ?? '');
    if (textarea.value === baseline) {
      toast('没有检测到改动，不用暂存');
      return;
    }
    if (staged && textarea.value === staged.original) {
      // 改回原文时 stage 会撤销暂存，提示得跟实际结果一致
      adminStore.stage(currentPath, textarea.value, original);
      toast('内容已改回原文，暂存已取消');
      retakeBaseline();
      renderFiles();
      return;
    }
    adminStore.stage(currentPath, textarea.value, original);
    toast('已暂存，记得在右下角一次性提交');
    retakeBaseline();
    renderFiles();
  }

  function removeFile(): void {
    if (!currentPath) return;
    if (isEditorLoading) {
      toast('文件还没加载完，稍等', 'error');
      return;
    }
    if (!isFileReady) {
      toast('先在左侧选一个文件', 'error');
      return;
    }
    if (original === null && !adminStore.changeOf(currentPath)) {
      toast('这个文件还没暂存过，没什么可删', 'error');
      return;
    }
    adminStore.stage(currentPath, null, original);
    toast('已暂存删除');
    retakeBaseline();
    renderFiles();
  }

  function onKeydown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      save();
    }
  }

  saveBtn?.addEventListener('click', save);
  deleteBtn?.addEventListener('click', removeFile);
  fileFilter?.addEventListener('input', renderFiles);
  document.addEventListener('keydown', onKeydown);

  cleanups.push(() => {
    saveBtn?.removeEventListener('click', save);
    deleteBtn?.removeEventListener('click', removeFile);
    fileFilter?.removeEventListener('input', renderFiles);
    document.removeEventListener('keydown', onKeydown);
  });

  cleanups.push(
    whenConnected(async () => {
      isLoadingFiles = true;
      loadFailed = false;
      renderFileSkeleton();
      setEditorLoading(true);
      isFileReady = false;
      try {
        files = await listPostFiles(adminStore.state.config.branch);
        files.sort((a, b) => a.path.localeCompare(b.path));
      } catch (err) {
        files = [];
        loadFailed = true;
        setEditorLoading(false);
        throw err;
      } finally {
        isLoadingFiles = false;
        renderFiles();
      }
      if (currentPath) await openFile(currentPath);
      else setEditorLoading(false);
    }),
  );

  return () => cleanups.forEach((fn) => fn());
}

/* ---- 装配 ---- */
let activeCleanup: Cleanup | null = null;

/** 侧栏在 #swup 之外，切页时不会重渲染，高亮与展开态都得自己跟上 */
function syncNavActive(): void {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';

  // 取「匹配得最长」的那一项：/admin/posts/edit 既落了 /admin 的前缀、
  // 又精确匹配自己那一项，只按「能匹配就点亮」会让两项一起亮。
  // 分区首页（/admin）例外：它是所有后台页的前缀，只按完全相等算，否则每页都亮。
  // 这条判断与 AdminNav.astro 里的 isActive 是同一套，改一处要同步另一处。
  let best: HTMLAnchorElement | null = null;
  let bestLen = -1;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-nav-path]')) {
    const target = (link.dataset.navPath ?? '').replace(/\/+$/, '') || '/';
    const hit = target === path || (target !== '/admin' && path.startsWith(`${target}/`));
    if (hit && target.length > bestLen) {
      best = link;
      bestLen = target.length;
    }
  }

  // 一项都没匹配上（例如将来加了没登记进侧栏的页面）就全部清掉，
  // 别让上一页的高亮留在那儿
  setNavActive(best);

  // 命中的那一项如果藏在收起的二级菜单里，就是「亮着但看不见」，
  // 所以把它所在的父项展开。但只对「没被用户手动开合过」的组这么做：
  // 用户特意收起过的组，一切页又被弹开，会显得不听话。
  for (const group of document.querySelectorAll('[data-nav-accordion]')) {
    if (!best || !group.contains(best)) continue;
    if (group.hasAttribute('data-nav-user-touched')) continue;
    setAccordion(group, true);
  }
}

function boot(): void {
  activeCleanup?.();
  activeCleanup = null;

  syncNavActive();
  syncPageTitle();

  // 页面里的 data-conn-open 按钮（未连接遮罩与首页引导）：把点击转给顶栏的连接开关，
  // 弹窗逻辑全在 shell.ts，这里只做转发。swup 换页后旧节点被丢弃，监听随之失效。
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-conn-open]')) {
    btn.addEventListener('click', () => {
      document.getElementById('admin-conn-toggle')?.click();
    });
  }

  const name = pageName();
  if (name === 'dashboard') activeCleanup = initDashboard();
  else if (name === 'posts') activeCleanup = initPostsList();
  else if (name === 'categories') activeCleanup = initCategories();
  else if (name === 'editor') activeCleanup = initEditor();
  // 站点数据页（13 个）共用 data-form.ts 的结构化表单：
  // 页面名在 data-schemas.ts 的 DATA_PAGE_SPECS 里有一条就按表单页分发
  else if (name in DATA_PAGE_SPECS) activeCleanup = initDataForm(whenConnected);
}

document.addEventListener('astro:after-swap', boot);
boot();
