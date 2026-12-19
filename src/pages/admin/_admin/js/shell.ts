// shell.ts — 后台外壳运行时（连接弹窗 / 仓库状态）
// 用法：由 AdminLayout 引入：import "./js/shell"
// 连接弹窗位于 #swup 之外，密钥在切页时保留，只存内存。

import {
  clearAdminGitHubSnapshotCache,
  getBranchHead,
  getRateLimit,
  githubErrorMessage,
  parseRepoInput,
  verifyConnection,
} from './github';
import { initNavigationShell } from './shell-navigation';
import { adminStore, type StagedChange, type StoredChanges } from './store';
import { toast } from './toast';

const shell = document.getElementById('admin-shell');

export function setText(id: string, text: string): void {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function inputValue(id: string): string {
  return (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? '';
}

function shortSha(sha: string | null): string {
  return sha ? sha.slice(0, 7) : '读取失败';
}

// 显示本地完整日期，避免跨天重置时被误认为当天。
function formatReset(at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} ${p(at.getHours())}:${p(at.getMinutes())}`;
}

const RATE_TARGETS = [
  {
    value: 'admin-rate-value',
    total: 'admin-rate-total',
    reset: 'admin-rate-reset',
    resetIdle: '连接后显示',
  },
] as const;

export function renderRateLimit(): void {
  const limit = getRateLimit();
  for (const target of RATE_TARGETS) {
    const value = document.getElementById(target.value);
    const total = document.getElementById(target.total);
    const reset = document.getElementById(target.reset);
    if (!value || !total || !reset) continue;

    if (!limit) {
      value.textContent = '—';
      total.textContent = '／ —';
      reset.textContent = target.resetIdle;
      continue;
    }

    value.textContent = String(limit.remaining);
    total.textContent = `／ ${limit.limit}`;
    reset.textContent = formatReset(limit.resetAt);
  }
}

export function renderHead(linkId: string, textId: string): void {
  const { connected, head, headUrl } = adminStore.state;
  const link = document.getElementById(linkId) as HTMLAnchorElement | null;
  const text = document.getElementById(textId);
  if (!link || !text) return;

  if (connected && headUrl) {
    link.href = headUrl;
    link.textContent = shortSha(head);
    link.hidden = false;
    text.hidden = true;
    return;
  }

  link.hidden = true;
  text.hidden = false;
  link.removeAttribute('href');
  text.textContent = connected ? shortSha(head) : '—';
}

function renderState(): void {
  const { connected, config, changes } = adminStore.state;
  shell?.classList.toggle('is-connected', connected);
  // 弹窗不继承外壳状态，需同步连接类供样式切换表单与仓库状态。
  document.getElementById('admin-conn-panel')?.classList.toggle('is-connected', connected);

  setText('admin-conn-label', connected ? '已连接' : '未连接');
  setText('admin-status-repo', connected ? `${config.owner}/${config.repo}` : '—');
  setText('admin-status-branch', connected ? config.branch : '—');
  setText('admin-status-staged', String(changes.length));

  renderHead('admin-status-head-link', 'admin-status-head');

  renderRateLimit();
}

function setBusy(busy: boolean): void {
  const btn = document.getElementById('admin-conn-submit') as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = busy;
    btn.textContent = busy ? '校验中…' : '连接';
  }
}

function setPanel(open: boolean): void {
  const panel = document.getElementById('admin-conn-panel');
  const toggle = document.getElementById('admin-conn-toggle');
  panel?.classList.toggle('is-open', open);
  toggle?.setAttribute('aria-expanded', open ? 'true' : 'false');

  if (!open) return;
  setConnectionError('');

  // 请求会刷新额度缓存，打开弹窗时同步到展示值。
  renderRateLimit();

  const first = adminStore.state.connected
    ? document.getElementById('admin-disconnect')
    : document.getElementById('admin-repo-input');
  (first as HTMLElement | null)?.focus();
}

function isPanelOpen(): boolean {
  return document.getElementById('admin-conn-panel')?.classList.contains('is-open') ?? false;
}

// 失焦与提交前均规范仓库地址，覆盖不触发失焦的键盘提交。
function normalizeRepoField(): void {
  const input = document.getElementById('admin-repo-input') as HTMLInputElement | null;
  if (!input) return;
  const parsed = parseRepoInput(input.value);
  if (!parsed) return;
  const canonical = `${parsed.owner}/${parsed.repo}`;
  if (input.value !== canonical) input.value = canonical;
}

async function refreshHead(): Promise<void> {
  const { connected, config } = adminStore.state;
  if (!connected) return;

  const head = await getBranchHead(config.branch).catch(() => null);
  // 连接与断开会替换配置对象，旧连接的成功或失败都不能改写新连接。
  if (!adminStore.state.connected || adminStore.state.config !== config) return;
  adminStore.setHead(
    head?.sha ?? null,
    head ? commitUrl(config.owner, config.repo, head.sha) : null,
  );
}

function commitUrl(owner: string, repo: string, sha: string): string {
  return `https://github.com/${owner}/${repo}/commit/${sha}`;
}

let restoreResolver: ((shouldRestore: boolean) => void) | null = null;

function isRestorePanelOpen(): boolean {
  return document.getElementById('admin-restore-panel')?.classList.contains('is-open') ?? false;
}

function settleRestorePanel(shouldRestore: boolean): void {
  const panel = document.getElementById('admin-restore-panel');
  const connection = document.getElementById('admin-conn-panel');
  if (!restoreResolver || !panel) return;

  panel.classList.remove('is-open');
  panel.setAttribute('aria-hidden', 'true');
  connection?.removeAttribute('inert');
  const resolve = restoreResolver;
  restoreResolver = null;
  resolve(shouldRestore);
}

async function requestStoredChangesRestore(
  stored: StoredChanges,
  config: { owner: string; repo: string; branch: string },
): Promise<boolean> {
  const panel = document.getElementById('admin-restore-panel');
  const connection = document.getElementById('admin-conn-panel');
  if (!panel || !connection) {
    throw new Error('恢复暂存弹窗缺失，未修改本地暂存数据');
  }

  setText('admin-restore-count', `${stored.changes.length} 个`);
  setText('admin-restore-saved-at', formatReset(new Date(stored.savedAt)));
  setText('admin-restore-repo', `${config.owner}/${config.repo}`);
  setText('admin-restore-branch', config.branch);

  connection.setAttribute('inert', '');
  panel.classList.add('is-open');
  panel.setAttribute('aria-hidden', 'false');
  const choice = new Promise<boolean>((resolve) => {
    restoreResolver = resolve;
  });
  (document.getElementById('admin-restore-keep') as HTMLButtonElement | null)?.focus();
  return choice;
}

function setConnectionError(message: string, targetId = ''): void {
  const error = document.getElementById('admin-conn-error');
  const repo = document.getElementById('admin-repo-input');
  const token = document.getElementById('admin-token');
  if (error) {
    error.textContent = message;
    error.hidden = !message;
  }
  repo?.removeAttribute('aria-invalid');
  token?.removeAttribute('aria-invalid');
  if (!message) return;
  const target = document.getElementById(targetId);
  target?.setAttribute('aria-invalid', 'true');
  (target as HTMLInputElement | null)?.focus();
}

async function submit(): Promise<void> {
  normalizeRepoField();
  const parsed = parseRepoInput(inputValue('admin-repo-input'));
  const token = inputValue('admin-token');

  if (!parsed) {
    setConnectionError('请填写正确的仓库地址，例如 owner/repository。', 'admin-repo-input');
    return;
  }
  if (!token) {
    setConnectionError('请填写访问令牌。', 'admin-token');
    return;
  }
  setConnectionError('');

  setBusy(true);
  try {
    const { viewer, repoInfo } = await verifyConnection(parsed.owner, parsed.repo, token);
    const config = {
      owner: parsed.owner,
      repo: parsed.repo,
      branch: repoInfo.defaultBranch,
      token,
    };
    clearAdminGitHubSnapshotCache();
    const stored = await adminStore.takeStoredChanges(config);
    let restoredChanges: StagedChange[] = [];
    if (stored) {
      const shouldRestore = await requestStoredChangesRestore(stored, config);
      if (shouldRestore) {
        restoredChanges = stored.changes;
      } else {
        await adminStore.discardStoredChanges();
      }
    }
    await adminStore.connect(config, viewer, restoredChanges);
    setPanel(false);
    toast(`已连接 ${repoInfo.fullName}`);
    if (restoredChanges.length > 0) {
      toast(`已恢复 ${restoredChanges.length} 个上次未提交的暂存文件`);
    }
    void refreshHead();
  } catch (err) {
    const notFound = '仓库不存在，或令牌没有这个仓库的权限（404）';
    const message = githubErrorMessage(err, notFound) ?? '连接失败，请检查网络';
    toast(message, 'error');
  } finally {
    setBusy(false);
  }
}

export function initShell(): void {
  if (window.__adminShellInit || !shell) return;
  window.__adminShellInit = true;

  adminStore.subscribe(renderState);

  document.getElementById('admin-conn-toggle')?.addEventListener('click', () => {
    setPanel(!isPanelOpen());
  });

  for (const el of document.querySelectorAll('[data-conn-close]')) {
    el.addEventListener('click', () => setPanel(false));
  }

  document.getElementById('admin-conn-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    void submit();
  });

  document.getElementById('admin-repo-input')?.addEventListener('blur', normalizeRepoField);
  for (const id of ['admin-repo-input', 'admin-token']) {
    document.getElementById(id)?.addEventListener('input', () => setConnectionError(''));
  }

  document.getElementById('admin-restore-keep')?.addEventListener('click', () => {
    settleRestorePanel(true);
  });
  for (const el of document.querySelectorAll('[data-restore-discard]')) {
    el.addEventListener('click', () => settleRestorePanel(false));
  }

  document.getElementById('admin-disconnect')?.addEventListener('click', () => {
    clearAdminGitHubSnapshotCache();
    void adminStore.disconnect();
    setPanel(false);
    toast('已断开连接');
  });

  // 导航测量须早于 pages.ts 首次同步高亮；关闭回调沿用弹窗优先的退出顺序。
  const closeDrawer = initNavigationShell();

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (isRestorePanelOpen()) settleRestorePanel(false);
    else if (isPanelOpen()) setPanel(false);
    else closeDrawer();
  });
}

initShell();
