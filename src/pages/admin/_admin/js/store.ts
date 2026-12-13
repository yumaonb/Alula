// store.ts — 后台内存态（连接配置 / 登录身份 / 暂存变更）
// 用法：import { adminStore } from "../js/store"（components 目录引入；js 目录内用 "./store"）
//
// 连接配置、身份和令牌只存在内存里；未提交暂存队列在 IndexedDB 中只保留一个
// 固定记录，刷新后重新连接时可选择恢复。提交成功的条目会立即从快照删除。

export interface AdminConfig {
  /** 仓库所有者；表单里同时充当密码管理器的「用户名」 */
  owner: string;
  repo: string;
  /** 提交目标分支 */
  branch: string;
  /** 细粒度 PAT，只进内存 */
  token: string;
}

export interface StagedChange {
  /** 仓库内路径，如 src/content/posts/devnotes/css/grid.md */
  path: string;
  /** 变更后的内容；文本文件是源码，图片是 base64；null 表示删除该文件 */
  content: string | null;
  /** 仓库里的原始文本；null 表示新增文件 */
  original: string | null;
  /** 提交时 content 的编码；新增图片直接保存 GitHub 需要的 base64 */
  encoding?: 'utf8' | 'base64';
}

export interface AdminViewer {
  login: string;
  name: string;
  avatarUrl: string;
}

export interface AdminState {
  config: AdminConfig;
  connected: boolean;
  viewer: AdminViewer | null;
  /**
   * 已知的分支头提交 sha。连接时取一次、提交成功后再更新一次，
   * 不做实时轮询——别人在你连接期间推了新提交，这里就是旧的，提交时由 GitHub 判冲突。
   */
  head: string | null;
  /** 分支头提交在 GitHub 上的页面地址，弹窗里点「最新提交」跳过去 */
  headUrl: string | null;
  /** 待提交队列，按暂存先后排列 */
  changes: StagedChange[];
  /** 正在推送提交；期间拒绝新的暂存，避免提交快照与队列不一致 */
  committing: boolean;
}

interface StoredStagedChanges {
  version: 1;
  owner: string;
  repo: string;
  branch: string;
  savedAt: string;
  changes: StagedChange[];
}

export interface StoredChanges {
  savedAt: string;
  changes: StagedChange[];
}

type Listener = (state: AdminState) => void;

export const STAGED_CHANGES_STORAGE_KEY = 'alula.admin.staged-changes.v1';

const STORED_CHANGES_VERSION = 1;
const MAX_STORED_CHANGES = 200;
const STORAGE_DATABASE_NAME = 'alula-admin';
const STORAGE_DATABASE_VERSION = 1;
const STORAGE_OBJECT_STORE = 'staged-changes';

const emptyConfig = (): AdminConfig => ({ owner: '', repo: '', branch: 'main', token: '' });

let state: AdminState = {
  config: emptyConfig(),
  connected: false,
  viewer: null,
  head: null,
  headUrl: null,
  changes: [],
  committing: false,
};

const listeners = new Set<Listener>();
let storageQueue: Promise<void> = Promise.resolve();
let storageRevision = 0;
let databasePromise: Promise<IDBDatabase | null> | null = null;

function setState(patch: Partial<AdminState>): void {
  state = { ...state, ...patch };
  for (const fn of listeners) fn(state);
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (databasePromise) return databasePromise;
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);

  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(STORAGE_DATABASE_NAME, STORAGE_DATABASE_VERSION);
    request.addEventListener(
      'upgradeneeded',
      () => {
        if (!request.result.objectStoreNames.contains(STORAGE_OBJECT_STORE)) {
          request.result.createObjectStore(STORAGE_OBJECT_STORE);
        }
      },
      { once: true },
    );
    request.addEventListener('success', () => resolve(request.result), { once: true });
    request.addEventListener(
      'error',
      () => reject(request.error ?? new Error('无法打开暂存数据库')),
      { once: true },
    );
  }).catch((err: unknown) => {
    databasePromise = null;
    console.error('[admin-store] 暂存数据库打开失败', err);
    return null;
  });

  return databasePromise;
}

async function readStoredChangesValue(): Promise<unknown | null> {
  const database = await openDatabase();
  if (!database) return null;

  return new Promise((resolve, reject) => {
    const request = database
      .transaction(STORAGE_OBJECT_STORE, 'readonly')
      .objectStore(STORAGE_OBJECT_STORE)
      .get(STAGED_CHANGES_STORAGE_KEY);
    request.addEventListener('success', () => resolve(request.result ?? null), { once: true });
    request.addEventListener(
      'error',
      () => reject(request.error ?? new Error('读取暂存快照失败')),
      { once: true },
    );
  });
}

async function writeStoredChangesValue(value: StoredStagedChanges): Promise<void> {
  const database = await openDatabase();
  if (!database) return;

  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORAGE_OBJECT_STORE, 'readwrite');
    transaction.objectStore(STORAGE_OBJECT_STORE).put(value, STAGED_CHANGES_STORAGE_KEY);
    transaction.addEventListener('complete', () => resolve(), { once: true });
    transaction.addEventListener(
      'error',
      () => reject(transaction.error ?? new Error('写入暂存快照失败')),
      { once: true },
    );
    transaction.addEventListener(
      'abort',
      () => reject(transaction.error ?? new Error('写入暂存快照被中止')),
      { once: true },
    );
  });
}

async function clearStoredChangesValue(): Promise<void> {
  const database = await openDatabase();
  if (!database) return;

  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORAGE_OBJECT_STORE, 'readwrite');
    transaction.objectStore(STORAGE_OBJECT_STORE).delete(STAGED_CHANGES_STORAGE_KEY);
    transaction.addEventListener('complete', () => resolve(), { once: true });
    transaction.addEventListener(
      'error',
      () => reject(transaction.error ?? new Error('清理暂存快照失败')),
      { once: true },
    );
    transaction.addEventListener(
      'abort',
      () => reject(transaction.error ?? new Error('清理暂存快照被中止')),
      { once: true },
    );
  });
}

/** 所有持久化操作串行执行；同批连续变更只落最后一次快照 */
function enqueueStorage(action: () => Promise<void>, context: string): Promise<void> {
  const next = storageQueue.then(action).catch((err: unknown) => {
    console.error(`[admin-store] ${context}`, err);
  });
  storageQueue = next;
  return next;
}

function removeStoredChanges(): Promise<void> {
  const revision = ++storageRevision;
  return enqueueStorage(async () => {
    if (revision !== storageRevision) return;
    await clearStoredChangesValue();
  }, '清理暂存快照失败');
}

function persistChanges(changes: StagedChange[]): void {
  if (!state.connected || changes.length === 0) {
    void removeStoredChanges();
    return;
  }
  if (changes.length > MAX_STORED_CHANGES) {
    void removeStoredChanges();
    console.error(`[admin-store] 暂存文件超过 ${MAX_STORED_CHANGES} 个，停用刷新恢复`);
    return;
  }

  const stored: StoredStagedChanges = {
    version: STORED_CHANGES_VERSION,
    owner: state.config.owner,
    repo: state.config.repo,
    branch: state.config.branch,
    savedAt: new Date().toISOString(),
    changes,
  };
  const revision = ++storageRevision;

  void enqueueStorage(async () => {
    if (revision !== storageRevision) return;
    try {
      await writeStoredChangesValue(stored);
    } catch (err) {
      // 写入失败时不能留下更早的旧队列，否则下次恢复会拿到过期内容。
      await clearStoredChangesValue();
      throw err;
    }
  }, '暂存快照写入失败');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeRepoPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false;
  if (value.startsWith('/') || value.includes('\\')) return false;
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function parseStoredChange(value: unknown): StagedChange | null {
  if (!isRecord(value) || !isSafeRepoPath(value.path)) return null;
  if (value.content !== null && typeof value.content !== 'string') return null;
  if (value.original !== null && typeof value.original !== 'string') return null;
  if (value.content === null && value.original === null) return null;

  const encoding = value.encoding;
  if (encoding !== undefined && encoding !== 'utf8' && encoding !== 'base64') return null;

  return {
    path: value.path,
    content: value.content,
    original: value.original,
    encoding,
  };
}

function parseStoredChanges(value: unknown, config: AdminConfig): StoredChanges | null {
  if (!isRecord(value) || value.version !== STORED_CHANGES_VERSION) return null;
  if (
    String(value.owner).toLowerCase() !== config.owner.toLowerCase() ||
    String(value.repo).toLowerCase() !== config.repo.toLowerCase() ||
    value.branch !== config.branch ||
    typeof value.savedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.savedAt)) ||
    !Array.isArray(value.changes) ||
    value.changes.length === 0 ||
    value.changes.length > MAX_STORED_CHANGES
  ) {
    return null;
  }

  const changes: StagedChange[] = [];
  const paths = new Set<string>();
  for (const item of value.changes) {
    const change = parseStoredChange(item);
    if (!change || paths.has(change.path)) return null;
    paths.add(change.path);
    changes.push(change);
  }
  return { savedAt: value.savedAt, changes };
}

/**
 * 读取当前仓库可恢复的暂存快照。
 * 数据损坏、版本不符或仓库不一致时直接删除，不把旧仓库内容留成隐形垃圾。
 */
async function takeStoredChanges(config: AdminConfig): Promise<StoredChanges | null> {
  await storageQueue;
  try {
    const value = await readStoredChangesValue();
    if (value === null) return null;
    const stored = parseStoredChanges(value, config);
    if (!stored) {
      await removeStoredChanges();
      return null;
    }
    return stored;
  } catch (err) {
    await removeStoredChanges();
    console.error('[admin-store] 暂存快照读取失败', err);
    return null;
  }
}

async function connect(
  config: AdminConfig,
  viewer: AdminViewer | null,
  restoredChanges: StagedChange[] = [],
): Promise<void> {
  setState({
    config,
    connected: true,
    viewer,
    changes: restoredChanges,
    head: null,
    headUrl: null,
    committing: false,
  });
  persistChanges(restoredChanges);
  await storageQueue;
}

/** 断开连接；连暂存队列一起清掉，避免换了仓库还把上一个仓库的改动提交上去 */
async function disconnect(): Promise<void> {
  setState({
    config: emptyConfig(),
    connected: false,
    viewer: null,
    head: null,
    headUrl: null,
    changes: [],
  });
  await removeStoredChanges();
}

/** 更新已知的分支头；连接后取一次，提交成功后再更新成新提交 */
function setHead(sha: string | null, url: string | null = null): void {
  if (state.head === sha && state.headUrl === url) return;
  setState({ head: sha, headUrl: url });
}

function changeOf(path: string): StagedChange | null {
  return state.changes.find((c) => c.path === path) ?? null;
}

/** 暂存一次写入；content 传 null 表示删除，文本内容与原始一致则视为撤销暂存 */
function stage(
  path: string,
  content: string | null,
  original: string | null,
  encoding: StagedChange['encoding'] = 'utf8',
): void {
  if (state.committing) return;
  if (content !== null && content === original) {
    unstage(path);
    return;
  }
  const next: StagedChange = { path, content, original, encoding };
  const idx = state.changes.findIndex((c) => c.path === path);
  const changes =
    idx >= 0 ? state.changes.map((c, i) => (i === idx ? next : c)) : [...state.changes, next];
  setState({ changes });
  persistChanges(changes);
}

function unstage(path: string): void {
  if (state.committing) return;
  const changes = state.changes.filter((c) => c.path !== path);
  if (changes.length === state.changes.length) return;
  setState({ changes });
  persistChanges(changes);
}

function discardAll(): void {
  if (state.committing) return;
  if (state.changes.length === 0) return;
  setState({ changes: [] });
  removeStoredChanges();
}

/** 提交成功后把已提交的路径摘出队列 */
function settle(paths: string[]): void {
  const done = new Set(paths);
  const changes = state.changes.filter((c) => !done.has(c.path));
  setState({ changes, committing: false });
  persistChanges(changes);
}

function setCommitting(value: boolean): void {
  if (state.committing !== value) setState({ committing: value });
}

export const adminStore = {
  get state(): AdminState {
    return state;
  },
  /** 订阅变更；订阅时会立刻用当前状态回调一次 */
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    fn(state);
    return () => {
      listeners.delete(fn);
    };
  },
  connect,
  disconnect,
  takeStoredChanges,
  discardStoredChanges: removeStoredChanges,
  setHead,
  changeOf,
  stage,
  unstage,
  discardAll,
  settle,
  setCommitting,
};
