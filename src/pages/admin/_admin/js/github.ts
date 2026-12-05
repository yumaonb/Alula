// github.ts — 后台的 GitHub API 客户端（读取 + 一次性打包提交）
// 用法：import { commitStaged } from "../js/github"（components 目录引入；js 目录内用 "./github"）
//
// 提交走 Git Data API 的五步流水线，无论暂存了多少文件都只产生一个 commit：
//   取分支头 → 取头提交的 tree → 逐个变更建 blob → 建 tree（带 base_tree）→ 建 commit → 移动分支引用
// 这样 N 个文件的改动只算一次提交，也不会像逐个 PUT contents 那样触发 N 次 Pages 构建。
// 仓库与令牌一律从 adminStore 现取，不在这里另存一份，避免两处状态不同步。

import { adminStore, type StagedChange } from './store.ts';

const API = 'https://api.github.com';
const REQUEST_TIMEOUT_MS = 10000;
const BLOB_CACHE_LIMIT = 64;
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);

/** API 错误：带上状态码，UI 才能区分「令牌无效」和「分支被别人推走了」 */
export class GitHubError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

/**
 * GitHub 错误状态码 → 文案的单一来源（连接弹窗与各页面共用，避免两处措辞对不齐）。
 * 仅处理 GitHubError：命中返回文案，非 GitHubError 返回 null，交调用点自行兜底。
 * 404 语境不同（连接时 = 仓库不存在、操作时 = 资源不存在），由 notFoundMessage 区分。
 */
export function githubErrorMessage(
  err: unknown,
  notFoundMessage = '资源不存在（404），检查仓库与分支名',
): string | null {
  if (!(err instanceof GitHubError)) return null;
  if (err.status === 401) return '令牌无效或已过期（401）';
  if (err.status === 403) return '权限不足或触发限流（403）';
  if (err.status === 404) return notFoundMessage;
  if (err.status === 409) return '远程分支已更新（409），刷新后重新连接并提交';
  return err.message;
}

/** 通用错误文案：GitHubError 走状态码表，其余取 Error.message，最后兜底 */
export function formatError(err: unknown): string {
  return githubErrorMessage(err) ?? (err instanceof Error ? err.message : '未知错误');
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  /** 连接校验阶段 store 里还没写入，允许显式传令牌 */
  token?: string;
}

function headers(token?: string): Record<string, string> {
  const value = token ?? adminStore.state.config.token;
  if (!value) throw new GitHubError('尚未填写访问令牌', 401);
  return {
    Authorization: `Bearer ${value}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}

/**
 * 速率限制快照。GitHub 每个响应都带 x-ratelimit-* 头，
 * 所以随便一次请求就能顺手把当前额度记下来，不必额外调 /rate_limit。
 */
export interface RateLimit {
  /** 本窗口剩余可用次数 */
  remaining: number;
  /** 本窗口总次数（PAT 通常 5000/小时） */
  limit: number;
  /** 窗口重置时间 */
  resetAt: Date;
}

/** 最近一次请求的速率限制；还没发过请求时为 null */
let lastRateLimit: RateLimit | null = null;

export function getRateLimit(): RateLimit | null {
  return lastRateLimit;
}

/** 从响应头解析速率限制；缺头（某些代理/缓存）时保持原值 */
function captureRateLimit(res: Response): void {
  const remaining = Number(res.headers.get('x-ratelimit-remaining'));
  const limit = Number(res.headers.get('x-ratelimit-limit'));
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (!Number.isFinite(remaining) || !Number.isFinite(limit) || !Number.isFinite(reset)) return;
  // reset 是秒级 UNIX 时间戳
  lastRateLimit = { remaining, limit, resetAt: new Date(reset * 1000) };
}

async function gh<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, token } = options;
  // 令牌缺失时 headers() 同步抛 401，放在 try 外保留原始错误
  const reqHeaders = headers(token);
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: reqHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const errorName =
      typeof err === 'object' && err !== null && 'name' in err && typeof err.name === 'string'
        ? err.name
        : '';
    throw new GitHubError(
      errorName === 'AbortError' || errorName === 'TimeoutError'
        ? `请求超时（${REQUEST_TIMEOUT_MS / 1000}s），请检查网络后重试`
        : '网络请求失败，请检查网络后重试',
      408,
    );
  }

  // 成功失败都要记，失败响应（如 403 限流）同样带这些头
  captureRateLimit(res);

  if (!res.ok) {
    let detail = '';
    try {
      const payload = (await res.json()) as { message?: string };
      detail = payload.message ?? '';
    } catch {
      detail = res.statusText;
    }
    throw new GitHubError(detail || `GitHub API 请求失败（${res.status}）`, res.status);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/* ---- base64 ↔ UTF-8 ---- */
// atob/btoa 只认 Latin-1，直接喂中文会乱码，必须自己过一遍字节。

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  // 一次转太多字符会爆栈
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function decodeBase64(value: string): string {
  const binary = atob(value.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/* ---- 读取 ---- */
export interface RepoInfo {
  fullName: string;
  defaultBranch: string;
  private: boolean;
  htmlUrl: string;
}

export interface RepoInput {
  owner: string;
  repo: string;
}

/**
 * 解析仓库输入，兼容手写与直接粘链接：
 *   yumaonb/Alula · https://github.com/yumaonb/Alula · git@github.com:yumaonb/Alula.git
 *   github.com/yumaonb/Alula/tree/main · https://github.com/yumaonb/Alula/
 * 只取前两段，所以带 /tree/xxx 之类的尾巴也不影响；只写一个词（缺所有者）返回 null。
 */
export function parseRepoInput(value: string): RepoInput | null {
  const text = value
    .trim()
    // 去掉 https://
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    // 去掉 git@github.com:
    .replace(/^[^/@\s]+@[^/:\s]+:/, '')
    // 去掉 github.com/
    .replace(/^(www\.)?github\.com\//i, '')
    // 去掉 .git 后缀
    .replace(/\.git$/i, '')
    // 去掉首尾斜杠
    .replace(/^\/+|\/+$/g, '');

  const [owner, repo] = text.split('/').filter(Boolean);
  if (!owner || !repo) return null;
  return { owner, repo };
}

export interface ViewerInfo {
  login: string;
  name: string;
  avatarUrl: string;
}

export interface RefInfo {
  /** 分支头提交 sha，提交时要拿它当 expected，冲突时 GitHub 直接拒绝 */
  sha: string;
  branch: string;
}

export interface TreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

interface BranchCommitSnapshot {
  headSha: string;
  treeSha: string;
}

interface BranchSnapshot extends BranchCommitSnapshot {
  entries: TreeEntry[];
}

export interface FileText {
  text: string;
  /** 仓库里当前这份内容的 blob sha */
  sha: string;
}

const branchHeads = new Map<string, Promise<BranchCommitSnapshot>>();
const branchSnapshots = new Map<string, Promise<BranchSnapshot>>();
const blobTextCache = new Map<string, Promise<string>>();
const blobBase64Cache = new Map<string, Promise<string>>();

function branchSnapshotKey(owner: string, repo: string, branch: string): string {
  return `${owner}/${repo}/${branch}`;
}

function blobCacheKey(owner: string, repo: string, sha: string): string {
  return `${owner}/${repo}/${sha}`;
}

/** 清理会随分支头变化的快照；blob 内容不可变，继续按数量上限复用 */
export function clearAdminGitHubSnapshotCache(): void {
  branchHeads.clear();
  branchSnapshots.clear();
}

async function requestBranchCommit(
  owner: string,
  repo: string,
  branch: string,
): Promise<BranchCommitSnapshot> {
  const commit = await gh<{ sha: string; commit: { tree: { sha: string } } }>(
    `/repos/${owner}/${repo}/commits/${encodeURIComponent(branch)}`,
  );
  return { headSha: commit.sha, treeSha: commit.commit.tree.sha };
}

function getBranchCommit(
  owner: string,
  repo: string,
  branch: string,
): Promise<BranchCommitSnapshot> {
  const key = branchSnapshotKey(owner, repo, branch);
  const cached = branchHeads.get(key);
  if (cached) return cached;

  const request = requestBranchCommit(owner, repo, branch);
  branchHeads.set(key, request);
  void request.catch(() => {
    if (branchHeads.get(key) === request) branchHeads.delete(key);
  });
  return request;
}

async function loadBranchSnapshot(
  owner: string,
  repo: string,
  branch: string,
): Promise<BranchSnapshot> {
  const commit = await getBranchCommit(owner, repo, branch);
  const tree = await gh<{ tree: TreeEntry[]; truncated: boolean }>(
    `/repos/${owner}/${repo}/git/trees/${commit.treeSha}?recursive=1`,
  );
  if (tree.truncated) throw new GitHubError('仓库文件太多，tree 结果被截断', 422);
  return { ...commit, entries: tree.tree };
}

/** 同一仓库分支只保留一个在途/已完成快照；连接、断开和提交成功时由外部清理 */
function getBranchSnapshot(branch: string): Promise<BranchSnapshot> {
  const { owner, repo } = adminStore.state.config;
  const key = branchSnapshotKey(owner, repo, branch);
  const cached = branchSnapshots.get(key);
  if (cached) return cached;

  const request = loadBranchSnapshot(owner, repo, branch);
  branchSnapshots.set(key, request);
  void request.catch(() => {
    if (branchSnapshots.get(key) === request) branchSnapshots.delete(key);
  });
  return request;
}

function putBlobCache(
  cache: Map<string, Promise<string>>,
  key: string,
  value: Promise<string>,
): void {
  const existing = cache.get(key);
  if (existing) cache.delete(key);
  cache.set(key, value);
  while (cache.size > BLOB_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (typeof oldest !== 'string') break;
    cache.delete(oldest);
  }
}

function putBlobTextCache(key: string, text: string): void {
  putBlobCache(blobTextCache, key, Promise.resolve(text));
}

function getBlobText(owner: string, repo: string, sha: string): Promise<string> {
  const key = blobCacheKey(owner, repo, sha);
  const cached = blobTextCache.get(key);
  if (cached) {
    blobTextCache.delete(key);
    blobTextCache.set(key, cached);
    return cached;
  }

  const request = gh<{ content: string; encoding: string }>(
    `/repos/${owner}/${repo}/git/blobs/${sha}`,
  ).then((blob) => {
    if (blob.encoding !== 'base64') {
      throw new GitHubError(`文件 ${sha} 不是 base64 编码`, 422);
    }
    return decodeBase64(blob.content);
  });
  putBlobCache(blobTextCache, key, request);
  void request.catch(() => {
    if (blobTextCache.get(key) === request) blobTextCache.delete(key);
  });
  return request;
}

function getBlobBase64(owner: string, repo: string, sha: string): Promise<string> {
  const key = blobCacheKey(owner, repo, sha);
  const cached = blobBase64Cache.get(key);
  if (cached) {
    blobBase64Cache.delete(key);
    blobBase64Cache.set(key, cached);
    return cached;
  }

  const request = gh<{ content: string; encoding: string }>(
    `/repos/${owner}/${repo}/git/blobs/${sha}`,
  ).then((blob) => {
    if (blob.encoding !== 'base64') {
      throw new GitHubError(`文件 ${sha} 不是 base64 编码`, 422);
    }
    return blob.content;
  });
  putBlobCache(blobBase64Cache, key, request);
  void request.catch(() => {
    if (blobBase64Cache.get(key) === request) blobBase64Cache.delete(key);
  });
  return request;
}

/** 校验令牌与仓库：成功即证明三者都对得上，顺便拿到登录身份 */
export async function verifyConnection(
  owner: string,
  repo: string,
  token: string,
): Promise<{ viewer: ViewerInfo; repoInfo: RepoInfo }> {
  const [viewer, repoInfo] = await Promise.all([
    gh<{ login: string; name: string | null; avatar_url: string }>('/user', { token }),
    gh<{
      full_name: string;
      default_branch: string;
      private: boolean;
      html_url: string;
    }>(`/repos/${owner}/${repo}`, { token }),
  ]);

  return {
    viewer: {
      login: viewer.login,
      name: viewer.name ?? viewer.login,
      avatarUrl: viewer.avatar_url,
    },
    repoInfo: {
      fullName: repoInfo.full_name,
      defaultBranch: repoInfo.default_branch,
      private: repoInfo.private,
      htmlUrl: repoInfo.html_url,
    },
  };
}

/** 取分支头提交；分支不存在时返回 null（UI 好提示「分支名写错了」） */
export async function getBranchHead(branch: string): Promise<RefInfo | null> {
  const { owner, repo } = adminStore.state.config;
  try {
    const head = await getBranchCommit(owner, repo, branch);
    return { sha: head.headSha, branch };
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return null;
    throw err;
  }
}

/** 取分支头提交的完整文件树（recursive）；被截断时报错，避免拿到半份清单当成全部 */
async function listTree(branch: string): Promise<TreeEntry[]> {
  try {
    return (await getBranchSnapshot(branch)).entries;
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) {
      throw new GitHubError(`分支 ${branch} 不存在`, 404);
    }
    throw err;
  }
}

/** 列出仓库里全部 Markdown 文章（走 tree API，一次请求拿完整清单） */
export async function listPostFiles(branch: string): Promise<TreeEntry[]> {
  const tree = await listTree(branch);
  return tree.filter(
    (e) => e.type === 'blob' && e.path.startsWith('src/content/posts/') && e.path.endsWith('.md'),
  );
}

/** 列出文章同级 images/ 下的直属图片，不包含子目录或其他文件类型 */
export async function listPostImageFiles(directory: string, branch: string): Promise<TreeEntry[]> {
  const normalizedDirectory = directory.replace(/^\/+|\/+$/g, '');
  if (!normalizedDirectory) return [];

  const tree = await listTree(branch);
  return tree.filter((entry) => {
    if (entry.type !== 'blob') return false;
    const separator = entry.path.lastIndexOf('/');
    if (separator < 0 || entry.path.slice(0, separator) !== normalizedDirectory) return false;
    const extension = entry.path.slice(entry.path.lastIndexOf('.') + 1).toLowerCase();
    return IMAGE_EXTENSIONS.has(extension);
  });
}

/** 分类目录路径 → 该目录的 index.json（没有就是 null，表示这个分类还没配元数据） */
export async function listCategoryMeta(branch: string): Promise<Map<string, TreeEntry>> {
  const tree = await listTree(branch);
  const found = new Map<string, TreeEntry>();
  for (const e of tree) {
    if (e.type !== 'blob') continue;
    if (!e.path.startsWith('src/content/posts/') || !e.path.endsWith('/index.json')) continue;
    found.set(e.path, e);
  }
  return found;
}

/** 读单个文件；已知 blob sha 时跳过 Contents API，直接复用有限容量的 blob 缓存 */
export async function getFileText(
  path: string,
  branch: string,
  blobSha?: string,
): Promise<FileText> {
  const { owner, repo } = adminStore.state.config;
  let sha = blobSha;

  // 列表页已经拉过 tree 时，顺手从同一快照取 sha，不必再为单文件查 Contents。
  if (!sha) {
    const snapshot = branchSnapshots.get(branchSnapshotKey(owner, repo, branch));
    if (snapshot) {
      const entry = (await snapshot).entries.find(
        (item) => item.path === path && item.type === 'blob',
      );
      sha = entry?.sha;
    }
  }

  if (sha) return { text: await getBlobText(owner, repo, sha), sha };

  const res = await gh<{ content: string; encoding: string; sha: string }>(
    `/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`,
  );

  if (res.encoding === 'base64') {
    const text = decodeBase64(res.content);
    putBlobTextCache(blobCacheKey(owner, repo, res.sha), text);
    return { text, sha: res.sha };
  }

  return { text: await getBlobText(owner, repo, res.sha), sha: res.sha };
}

/** 读取图片 blob 的原始 base64，调用方自行拼 data URL 或写入暂存队列 */
export async function getBlobBase64ForImage(sha: string): Promise<string> {
  const { owner, repo } = adminStore.state.config;
  return getBlobBase64(owner, repo, sha);
}

/** 读文件，不存在时返回 null（新增文章的正常路径） */
export async function getFileTextOrNull(
  path: string,
  branch: string,
  blobSha?: string,
): Promise<FileText | null> {
  try {
    return await getFileText(path, branch, blobSha);
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return null;
    throw err;
  }
}

/* ---- 一次性打包提交 ---- */
export interface CommitResult {
  commitSha: string;
  commitUrl: string;
  /** 本次提交涉及的文件数（含删除） */
  count: number;
}

/**
 * 把暂存队列里的全部变更打成一个提交推上去。
 *
 * 关键点：tree 带 `base_tree`，所以只需要列出「有改动的路径」，
 * 其余文件由 GitHub 沿用基准 tree，不必把整棵仓库树发上去。
 */
export async function commitStaged(
  message: string,
  changes: StagedChange[],
): Promise<CommitResult> {
  if (changes.length === 0) throw new GitHubError('暂存队列是空的，没有可提交的改动', 400);

  const { owner, repo, branch } = adminStore.state.config;
  const base = `/repos/${owner}/${repo}`;

  let headCommit: BranchCommitSnapshot;
  try {
    headCommit = await requestBranchCommit(owner, repo, branch);
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) {
      throw new GitHubError(`分支 ${branch} 不存在`, 404);
    }
    throw err;
  }

  // 逐个变更建 blob；删除不需要 blob
  const writes = changes.filter((c) => c.content !== null);
  const blobs = await Promise.all(
    writes.map(async (change) => {
      const blob = await gh<{ sha: string }>(`${base}/git/blobs`, {
        method: 'POST',
        body: {
          content:
            change.encoding === 'base64'
              ? (change.content as string)
              : encodeBase64(change.content as string),
          encoding: 'base64',
        },
      });
      return { path: change.path, sha: blob.sha };
    }),
  );

  // sha 传 null 就是删除该路径
  const tree = [
    ...blobs.map((b) => ({ path: b.path, mode: '100644', type: 'blob', sha: b.sha })),
    ...changes
      .filter((c) => c.content === null)
      .map((c) => ({ path: c.path, mode: '100644', type: 'blob', sha: null })),
  ];

  const newTree = await gh<{ sha: string }>(`${base}/git/trees`, {
    method: 'POST',
    body: { base_tree: headCommit.treeSha, tree },
  });

  const commit = await gh<{ sha: string; html_url: string }>(`${base}/git/commits`, {
    method: 'POST',
    body: { message, tree: newTree.sha, parents: [headCommit.headSha] },
  });

  // 带上 expected sha：这期间有人推了新提交就返回 409，不会把别人的改动顶掉
  try {
    await gh(`${base}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: 'PATCH',
      body: { sha: commit.sha, force: false },
    });
  } catch (err) {
    if (err instanceof GitHubError && (err.status === 409 || err.status === 422)) {
      throw new GitHubError('远程分支已更新，请刷新页面后重新连接并提交', 409);
    }
    throw err;
  }

  clearAdminGitHubSnapshotCache();

  return {
    commitSha: commit.sha,
    commitUrl: `https://github.com/${owner}/${repo}/commit/${commit.sha}`,
    count: changes.length,
  };
}
