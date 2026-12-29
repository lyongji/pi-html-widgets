import { createHash, randomUUID } from 'node:crypto';
import { constants, type Dirent, type Stats } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, realpath, rename, rm, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { getAgentDir } from '@earendil-works/pi-coding-agent';

export type WidgetScope = 'project' | 'global';

export type Snapshot = {
  id: string;
  name: string;
  version: number;
  html: string;
  state: Record<string, unknown>;
  revision: number;
  archived?: boolean;
};

type Meta = {
  id: string;
  name: string;
  version: number;
  state: Record<string, unknown>;
  revision: number;
  hash: string;
  archived: boolean;
};

type Summary = Pick<Snapshot, 'id' | 'name' | 'version' | 'revision' | 'archived'> & { alias?: string };

type MovePaths = {
  sourceDir: string;
  targetDir: string;
  sourceComponentDir: string;
  targetComponentDir: string;
};

type AliasPair = { source: Record<string, string>; target: Record<string, string> };

type AliasUpdate = { next: AliasPair; original: AliasPair };

const ROOT_DIR_NAME = 'pi-html-widgets';
const GLOBAL_DIR_NAME = 'global';
const VERSIONS_DIR_NAME = 'versions';
const EXCHANGE_DIR_NAME = 'exchange';
const META_FILE_NAME = 'state.json';
const ALIASES_FILE_NAME = 'aliases.json';
const RESERVED_ALIASES = new Set(['alias', 'unalias', 'float', 'link', 'compose', 'global', 'move']);
const LOCK_FILE_NAME = '.lock';
const MAX_SNAPSHOT_JSON_LENGTH = 60000;
const MAX_NAME_LENGTH = 200;
const MAX_STATE_DEPTH = 32;
const MAX_META_BYTES = 1_000_000;
const MAX_HTML_BYTES = 1_000_000;
const MAX_BUNDLE_BYTES = 256 * 1024;
const BUNDLE_FORMAT = 'pi-html-widget';
const BUNDLE_FORMAT_VERSION = 1;
const LOCK_TIMEOUT_MS = 2000;
const LOCK_RETRY_MS = 10;
const STALE_LOCK_MS = 30_000;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BUNDLE_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/;

function isErr(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateId(id: unknown): string {
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new Error('组件 ID 必须是规范的小写 UUID');
  }
  return id;
}

function assertAliasFormat(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9\p{Script=Han}][A-Za-z0-9\p{Script=Han}_-]{0,31}$/u.test(value)) {
    throw new Error('别名限 1～32 个汉字、英文字母、数字、下划线或短横线，不能以符号开头');
  }
  return value;
}

function normalizeAlias(value: unknown): string {
  return assertAliasFormat(value).toLowerCase();
}

export function isReservedAlias(alias: string): boolean {
  return typeof alias === 'string' && RESERVED_ALIASES.has(alias.toLowerCase());
}

function validateAlias(value: unknown): string {
  const alias = normalizeAlias(value);
  if (isReservedAlias(alias)) throw new Error(`别名与命令冲突：${alias}`);
  return alias;
}

function validateScope(scope: unknown): WidgetScope {
  if (scope !== 'project' && scope !== 'global') {
    throw new Error('作用域必须是 project 或 global');
  }
  return scope;
}

function validateName(name: unknown): string {
  if (typeof name !== 'string') throw new Error('名称必须是字符串');
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('名称不能为空');
  if (trimmed.length > MAX_NAME_LENGTH) throw new Error(`名称不能超过 ${MAX_NAME_LENGTH} 个字符`);
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error('名称不能包含控制字符');
  return trimmed;
}

function validateHtml(html: unknown): string {
  if (typeof html !== 'string') throw new Error('HTML 必须是字符串');
  if (html.trim().length === 0) throw new Error('HTML 不能为空');
  if (html.includes('\0')) throw new Error('HTML 不能包含空字符');
  return html;
}

function assertPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${field} 必须是正整数`);
  }
  return value;
}

function assertNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${field} 必须是非负整数`);
  }
  return value;
}

function cloneJsonValue(value: unknown, depth: number, seen: Set<object>): unknown {
  if (depth > MAX_STATE_DEPTH) throw new Error('状态嵌套层级过深');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('状态不能包含非有限数字');
    return value;
  }
  if (typeof value !== 'object') throw new Error('状态不是合法 JSON 值');
  if (seen.has(value)) throw new Error('状态不能包含循环引用');

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const output: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!(index in value)) throw new Error('状态数组不能包含空位');
        output.push(cloneJsonValue(value[index], depth + 1, seen));
      }
      return output;
    }

    if (!isPlainObject(value)) throw new Error('状态不能包含非普通对象');
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) throw new Error(`状态包含危险键：${key}`);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) throw new Error('状态不能包含访问器属性');
      output[key] = cloneJsonValue(descriptor.value, depth + 1, seen);
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

function validateState(state: unknown): Record<string, unknown> {
  if (!isPlainObject(state)) throw new Error('状态必须是 JSON 对象');
  const cloned = cloneJsonValue(state, 0, new Set<object>());
  if (!isPlainObject(cloned)) throw new Error('状态必须是 JSON 对象');
  return cloned;
}

function validateArchived(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new Error('archived 必须是布尔值');
  return value;
}

function validateSnapshot(snapshot: Snapshot): Snapshot {
  const normalized: Snapshot = {
    id: validateId(snapshot.id),
    name: validateName(snapshot.name),
    version: assertPositiveInt(snapshot.version, 'version'),
    html: validateHtml(snapshot.html),
    state: validateState(snapshot.state),
    revision: assertNonNegativeInt(snapshot.revision, 'revision'),
    archived: validateArchived(snapshot.archived),
  };
  if (JSON.stringify(normalized).length > MAX_SNAPSHOT_JSON_LENGTH) {
    throw new Error(`组件快照不能超过 ${MAX_SNAPSHOT_JSON_LENGTH} 个字符`);
  }
  return normalized;
}

function metaFromSnapshot(snapshot: Snapshot): Meta {
  return {
    id: snapshot.id,
    name: snapshot.name,
    version: snapshot.version,
    state: snapshot.state,
    revision: snapshot.revision,
    hash: hashText(snapshot.html),
    archived: validateArchived(snapshot.archived),
  };
}

function versionFilePath(componentDir: string, version: number): string {
  return join(componentDir, VERSIONS_DIR_NAME, `${version}.html`);
}

function metaFilePath(componentDir: string): string {
  return join(componentDir, META_FILE_NAME);
}

async function assertDirNoSymlink(dir: string): Promise<void> {
  const stat = await lstat(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('目标目录不安全或不存在');
}

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await assertDirNoSymlink(dir);
  await chmod(dir, DIR_MODE);
}

async function assertRegularFileNoSymlink(file: string): Promise<void> {
  const stat = await lstat(file);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('目标不是安全的常规文件');
}

async function readTextNoFollow(file: string, maxBytes: number): Promise<string> {
  await assertRegularFileNoSymlink(file);
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(file, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('目标不是常规文件');
    if (stat.size > maxBytes) throw new Error('文件超过大小限制');
    const limit = maxBytes + 1;
    const buffer = Buffer.allocUnsafe(limit);
    let total = 0;
    while (total < limit) {
      const result = await handle.read(buffer, total, limit - total, total);
      if (result.bytesRead === 0) break;
      total += result.bytesRead;
    }
    if (total > maxBytes) throw new Error('文件超过大小限制');
    return buffer.subarray(0, total).toString('utf8');
  } finally {
    await handle.close();
  }
}

function validateBundleFileName(file: unknown): string {
  if (
    typeof file !== 'string'
    || file.length === 0
    || !BUNDLE_FILE_RE.test(file)
    || file.includes('/')
    || file.includes('\\')
    || file.includes('\0')
  ) {
    throw new Error('导入文件名不安全，只允许当前 exchange 目录内的 .json 文件名');
  }
  return file;
}

async function assertReplaceableFile(file: string): Promise<void> {
  try {
    const stat = await lstat(file);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('目标文件不安全');
  } catch (error) {
    if (!isErr(error, 'ENOENT')) throw error;
  }
}

async function writeExclusiveFile(file: string, content: string): Promise<void> {
  let handle: FileHandle | undefined;
  let created = false;
  try {
    handle = await open(file, 'wx', FILE_MODE);
    created = true;
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.chmod(FILE_MODE);
    await handle.close();
    handle = undefined;
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    if (created) await unlink(file).catch(() => undefined);
    throw error;
  }
}

function assertAliasTableSize(byId: Record<string, string>): void {
  if (Buffer.byteLength(JSON.stringify(byId)) > MAX_META_BYTES) throw new Error('组件别名表超过大小限制');
}

async function writeAliases(scopeDir: string, byId: Record<string, string>): Promise<void> {
  assertAliasTableSize(byId);
  await atomicReplaceJson(join(scopeDir, ALIASES_FILE_NAME), byId);
}

async function publishMove(paths: MovePaths, aliasUpdate: AliasUpdate | null): Promise<void> {
  let targetAliasWritten = false;
  let sourceAliasWritten = false;
  try {
    if (aliasUpdate) {
      await writeAliases(paths.targetDir, aliasUpdate.next.target);
      targetAliasWritten = true;
      await writeAliases(paths.sourceDir, aliasUpdate.next.source);
      sourceAliasWritten = true;
    }
    await rename(paths.sourceComponentDir, paths.targetComponentDir);
  } catch (error) {
    const originalTarget = aliasUpdate?.original.target;
    const originalSource = aliasUpdate?.original.source;
    const restoreResults = await Promise.allSettled([
      targetAliasWritten && originalTarget !== undefined
        ? writeAliases(paths.targetDir, originalTarget)
        : Promise.resolve(),
      sourceAliasWritten && originalSource !== undefined
        ? writeAliases(paths.sourceDir, originalSource)
        : Promise.resolve(),
    ]);
    if (restoreResults.some((result) => result.status === 'rejected')) {
      const originalMessage = error instanceof Error ? error.message : String(error);
      throw new Error(
        `组件未移动，别名恢复失败，请检查两边别名表：${originalMessage}`,
        { cause: error },
      );
    }
    throw error;
  }
  await unlink(join(paths.targetComponentDir, LOCK_FILE_NAME)).catch(() => undefined);
}

async function assertComponentAbsent(componentDir: string, id: string): Promise<void> {
  try {
    await lstat(componentDir);
  } catch (error) {
    if (isErr(error, 'ENOENT')) return;
    throw error;
  }
  throw new Error(`目标作用域已存在组件：${id}`);
}

async function atomicReplaceJson(file: string, value: unknown): Promise<void> {
  await assertReplaceableFile(file);
  const tempFile = join(dirname(file), `.${META_FILE_NAME}.${randomUUID()}.tmp`);
  let handle: FileHandle | undefined;
  let created = false;
  try {
    handle = await open(tempFile, 'wx', FILE_MODE);
    created = true;
    await handle.writeFile(JSON.stringify(value), 'utf8');
    await handle.sync();
    await handle.chmod(FILE_MODE);
    await handle.close();
    handle = undefined;
    await rename(tempFile, file);
    created = false;
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    if (created) await unlink(tempFile).catch(() => undefined);
    throw error;
  }
}

async function removeStaleLock(lockPath: string): Promise<boolean> {
  let stat: Stats;
  try {
    stat = await lstat(lockPath);
  } catch (error) {
    if (isErr(error, 'ENOENT')) return true;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('锁路径不安全');
  if (Date.now() - stat.mtimeMs <= STALE_LOCK_MS) return false;
  try {
    await unlink(lockPath);
    return true;
  } catch (error) {
    if (isErr(error, 'ENOENT')) return true;
    throw error;
  }
}

async function acquireLock(componentDir: string): Promise<string> {
  const lockPath = join(componentDir, LOCK_FILE_NAME);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  while (true) {
    let handle: FileHandle | undefined;
    try {
      handle = await open(lockPath, 'wx', FILE_MODE);
    } catch (error) {
      if (!isErr(error, 'EEXIST')) throw error;
      if (await removeStaleLock(lockPath)) continue;
      if (Date.now() >= deadline) throw new Error('组件更新被占用，获取锁超时');
      await sleep(LOCK_RETRY_MS);
      continue;
    }
    try {
      await handle.writeFile(String(process.pid), 'utf8');
      await handle.chmod(FILE_MODE);
      await handle.close();
      return lockPath;
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlink(lockPath).catch(() => undefined);
      throw error;
    }
  }
}

async function withLock<T>(componentDir: string, action: () => Promise<T>): Promise<T> {
  const lockPath = await acquireLock(componentDir);
  try {
    return await action();
  } finally {
    await unlink(lockPath).catch(() => undefined);
  }
}

type Aliases = { byId: Record<string, string>; byAlias: Map<string, string> };

async function readAliases(projectDir: string): Promise<Aliases> {
  const aliases: Aliases = { byId: {}, byAlias: new Map() };
  let raw: string;
  try {
    raw = await readTextNoFollow(join(projectDir, ALIASES_FILE_NAME), MAX_META_BYTES);
  } catch (error) {
    if (isErr(error, 'ENOENT')) return aliases;
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error('组件别名表格式无效');
  for (const [id, value] of Object.entries(parsed)) {
    const alias = assertAliasFormat(value);
    const key = alias.toLowerCase();
    if (aliases.byAlias.has(key)) throw new Error(`组件别名重复：${key}`);
    aliases.byId[validateId(id)] = alias;
    aliases.byAlias.set(key, id);
  }
  return aliases;
}

async function readMeta(componentDir: string, expectedId: string): Promise<Meta> {
  const raw = await readTextNoFollow(metaFilePath(componentDir), MAX_META_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('组件元数据 JSON 损坏');
  }
  if (!isRecord(parsed)) throw new Error('组件元数据格式无效');
  const id = validateId(parsed.id);
  if (id !== expectedId) throw new Error('组件元数据 ID 不匹配');
  const hash = parsed.hash;
  if (typeof hash !== 'string' || !HASH_RE.test(hash)) throw new Error('组件元数据校验值无效');
  return {
    id,
    name: validateName(parsed.name),
    version: assertPositiveInt(parsed.version, 'version'),
    state: validateState(parsed.state),
    revision: assertNonNegativeInt(parsed.revision, 'revision'),
    hash,
    archived: validateArchived(parsed.archived),
  };
}

async function readVersionHtml(componentDir: string, version: number): Promise<string> {
  const versionsDir = join(componentDir, VERSIONS_DIR_NAME);
  await assertDirNoSymlink(versionsDir);
  return readTextNoFollow(versionFilePath(componentDir, version), MAX_HTML_BYTES);
}

async function readSnapshotFromDir(componentDir: string, id: string): Promise<Snapshot> {
  const meta = await readMeta(componentDir, id);
  const html = await readVersionHtml(componentDir, meta.version);
  if (hashText(html) !== meta.hash) throw new Error('组件数据损坏：HTML 校验失败');
  return validateSnapshot({
    id: meta.id,
    name: meta.name,
    version: meta.version,
    html,
    state: meta.state,
    revision: meta.revision,
    archived: meta.archived,
  });
}

/** 指定作用域内未绑定该别名时抛出的结构化缺失错误，供命令入口区分未绑定与其它失败。 */
export class AliasNotFoundError extends Error {
  readonly alias: string;

  constructor(alias: string, scope: WidgetScope) {
    const listCommand = scope === 'global' ? '/widget global' : '/widget';
    super(`未找到组件别名：${alias}，可用 ${listCommand} 查看列表`);
    this.name = 'AliasNotFoundError';
    this.alias = alias;
  }
}

export class Store {
  readonly scope: WidgetScope;
  private readonly cwd: string;
  private readonly scopeDirPromises = new Map<WidgetScope, Promise<string>>();

  constructor(cwd: string, scope: WidgetScope = 'project') {
    if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('cwd 不能为空');
    this.cwd = cwd;
    this.scope = validateScope(scope);
  }

  private getScopeDir(scope: WidgetScope = this.scope): Promise<string> {
    const cached = this.scopeDirPromises.get(scope);
    if (cached) return cached;
    const promise = this.initScopeDir(scope).catch((error: unknown) => {
      this.scopeDirPromises.delete(scope);
      throw error;
    });
    this.scopeDirPromises.set(scope, promise);
    return promise;
  }

  private async initScopeDir(scope: WidgetScope): Promise<string> {
    const rootDir = join(getAgentDir(), ROOT_DIR_NAME);
    await ensureDir(rootDir);
    if (scope === 'global') {
      const globalDir = join(rootDir, GLOBAL_DIR_NAME);
      await ensureDir(globalDir);
      return globalDir;
    }
    const realCwd = await realpath(this.cwd);
    const projectKey = hashText(realCwd);
    const projectDir = join(rootDir, projectKey);
    await ensureDir(projectDir);
    return projectDir;
  }

  private async getExistingComponentDir(id: string): Promise<string> {
    const validId = validateId(id);
    const projectDir = await this.getScopeDir();
    const componentDir = join(projectDir, validId);
    try {
      await assertDirNoSymlink(componentDir);
    } catch (error) {
      if (isErr(error, 'ENOENT')) throw new Error(`组件不存在：${validId}`);
      throw error;
    }
    return componentDir;
  }

  private async mutate<T>(id: string, action: (componentDir: string) => Promise<T>): Promise<T> {
    const componentDir = await this.getExistingComponentDir(id);
    return withLock(componentDir, () => action(componentDir));
  }

  /** 只在命令入口解析一次，后续授权和读写仍只使用 UUID。 */
  async resolveIds(refs: string[]): Promise<string[]> {
    if (refs.every((ref) => UUID_RE.test(ref))) return refs;
    const { byAlias } = await readAliases(await this.getScopeDir());
    return refs.map((ref) => {
      if (UUID_RE.test(ref)) return ref;
      const alias = validateAlias(ref);
      const id = byAlias.get(alias);
      if (!id) throw new AliasNotFoundError(alias, this.scope);
      return id;
    });
  }

  /** 别名按作用域互斥更新；传 null 只解除绑定，不改动组件。 */
  async setAlias(id: string | null, value: string): Promise<string> {
    const alias = id === null ? normalizeAlias(value) : validateAlias(value);
    const scopeDir = await this.getScopeDir();
    return withLock(scopeDir, async () => {
      if (id !== null && (await this.read(id)).archived) throw new Error('组件已归档，请先取消归档');
      const { byId, byAlias } = await readAliases(scopeDir);
      const owner = byAlias.get(alias);
      if (id === null) {
        if (!owner) throw new Error(`未找到组件别名：${alias}`);
        delete byId[owner];
      } else {
        if (owner && owner !== id) throw new Error(`别名已被其他组件使用：${alias}`);
        byId[id] = alias;
      }
      await writeAliases(scopeDir, byId);
      return alias;
    });
  }

  async list(archived: boolean = false): Promise<Summary[]> {
    if (typeof archived !== 'boolean') throw new Error('archived 必须是布尔值');
    const projectDir = await this.getScopeDir();
    const entries: Dirent[] = await readdir(projectDir, { withFileTypes: true });
    const { byId } = await readAliases(projectDir);
    const summaries: Summary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !UUID_RE.test(entry.name)) continue;
      const componentDir = join(projectDir, entry.name);
      try {
        await assertDirNoSymlink(componentDir);
        const meta = await readMeta(componentDir, entry.name);
        if (meta.archived !== archived) continue;
        await readVersionHtml(componentDir, meta.version);
        summaries.push({
          id: meta.id,
          ...(byId[meta.id] ? { alias: byId[meta.id] } : {}),
          name: meta.name,
          version: meta.version,
          revision: meta.revision,
          archived: meta.archived,
        });
      } catch {
        continue;
      }
    }
    summaries.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    return summaries;
  }

  async read(id: string, version?: number): Promise<Snapshot> {
    const validId = validateId(id);
    const componentDir = await this.getExistingComponentDir(validId);
    if (version === undefined) return readSnapshotFromDir(componentDir, validId);
    const targetVersion = assertPositiveInt(version, 'version');
    const meta = await readMeta(componentDir, validId);
    if (targetVersion > meta.version) throw new Error(`目标版本不存在：${targetVersion}`);
    const html = validateHtml(await readVersionHtml(componentDir, targetVersion));
    if (targetVersion === meta.version && hashText(html) !== meta.hash) {
      throw new Error('组件数据损坏：HTML 校验失败');
    }
    return validateSnapshot({
      id: meta.id,
      name: meta.name,
      version: targetVersion,
      html,
      state: meta.state,
      revision: meta.revision,
      archived: meta.archived,
    });
  }

  async history(id: string): Promise<number[]> {
    const validId = validateId(id);
    const componentDir = await this.getExistingComponentDir(validId);
    const meta = await readMeta(componentDir, validId);
    const versionsDir = join(componentDir, VERSIONS_DIR_NAME);
    await assertDirNoSymlink(versionsDir);
    const entries: Dirent[] = await readdir(versionsDir, { withFileTypes: true });
    const versions: number[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      const match = /^(\d+)\.html$/.exec(entry.name);
      if (!match) continue;
      const value = Number(match[1]);
      if (!Number.isSafeInteger(value) || value < 1 || value > meta.version) continue;
      versions.push(value);
    }
    versions.sort((left, right) => right - left);
    return versions;
  }

  async copy(id: string, name: string): Promise<Snapshot> {
    const validId = validateId(id);
    const nextName = validateName(name);
    const current = await this.read(validId);
    return this.create(nextName, current.html);
  }

  async setArchived(id: string, archived: boolean, expectedVersion: number): Promise<Snapshot> {
    const validId = validateId(id);
    if (typeof archived !== 'boolean') throw new Error('archived 必须是布尔值');
    const expected = assertPositiveInt(expectedVersion, 'expectedVersion');
    return this.mutate(validId, async (componentDir) => {
      const current = await readSnapshotFromDir(componentDir, validId);
      if (current.version !== expected) {
        throw new Error(`版本冲突：当前版本 ${current.version}，预期版本 ${expected}`);
      }
      const next = validateSnapshot({
        ...current,
        archived,
      });
      await atomicReplaceJson(metaFilePath(componentDir), metaFromSnapshot(next));
      return next;
    });
  }

  async rename(id: string, name: string, expectedVersion: number): Promise<Snapshot> {
    const validId = validateId(id);
    const nextName = validateName(name);
    const expected = assertPositiveInt(expectedVersion, 'expectedVersion');
    return this.mutate(validId, async (componentDir) => {
      const current = await readSnapshotFromDir(componentDir, validId);
      if (current.archived) throw new Error('组件已归档，禁止重命名');
      if (current.version !== expected) {
        throw new Error(`版本冲突：当前版本 ${current.version}，预期版本 ${expected}`);
      }
      const next = validateSnapshot({
        ...current,
        name: nextName,
      });
      await atomicReplaceJson(metaFilePath(componentDir), metaFromSnapshot(next));
      return next;
    });
  }

  async create(
    name: string,
    html: string,
    state?: Record<string, unknown>,
  ): Promise<Snapshot> {
    const id = randomUUID();
    const snapshot = validateSnapshot({
      id,
      name: validateName(name),
      version: 1,
      html: validateHtml(html),
      state: state === undefined ? {} : validateState(state),
      revision: 0,
    });
    const projectDir = await this.getScopeDir();
    const componentDir = join(projectDir, snapshot.id);
    await mkdir(componentDir, { mode: DIR_MODE });
    try {
      await chmod(componentDir, DIR_MODE);
      await assertDirNoSymlink(componentDir);
      const versionsDir = join(componentDir, VERSIONS_DIR_NAME);
      await mkdir(versionsDir, { mode: DIR_MODE });
      await chmod(versionsDir, DIR_MODE);
      await assertDirNoSymlink(versionsDir);
      await writeExclusiveFile(versionFilePath(componentDir, snapshot.version), snapshot.html);
      await atomicReplaceJson(metaFilePath(componentDir), metaFromSnapshot(snapshot));
      return snapshot;
    } catch (error) {
      await rm(componentDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  async write(id: string, html: string, expectedVersion: number): Promise<Snapshot> {
    const validId = validateId(id);
    const nextHtml = validateHtml(html);
    const expected = assertPositiveInt(expectedVersion, 'expectedVersion');
    return this.mutate(validId, async (componentDir) => {
      const current = await readSnapshotFromDir(componentDir, validId);
      if (current.archived) throw new Error('组件已归档，禁止写入');
      if (current.version !== expected) {
        throw new Error(`版本冲突：当前版本 ${current.version}，预期版本 ${expected}`);
      }
      const next = validateSnapshot({
        ...current,
        version: current.version + 1,
        html: nextHtml,
      });
      const nextPath = versionFilePath(componentDir, next.version);
      await writeExclusiveFile(nextPath, next.html);
      try {
        await atomicReplaceJson(metaFilePath(componentDir), metaFromSnapshot(next));
      } catch (error) {
        await unlink(nextPath).catch(() => undefined);
        throw error;
      }
      return next;
    });
  }

  async restore(id: string, version: number, expectedVersion: number): Promise<Snapshot> {
    const validId = validateId(id);
    const targetVersion = assertPositiveInt(version, 'version');
    const expected = assertPositiveInt(expectedVersion, 'expectedVersion');
    return this.mutate(validId, async (componentDir) => {
      const current = await readSnapshotFromDir(componentDir, validId);
      if (current.archived) throw new Error('组件已归档，禁止恢复');
      if (current.version !== expected) {
        throw new Error(`版本冲突：当前版本 ${current.version}，预期版本 ${expected}`);
      }
      if (targetVersion > current.version) throw new Error(`目标版本不存在：${targetVersion}`);
      const targetHtml = validateHtml(await readVersionHtml(componentDir, targetVersion));
      const next = validateSnapshot({
        ...current,
        version: current.version + 1,
        html: targetHtml,
      });
      const nextPath = versionFilePath(componentDir, next.version);
      await writeExclusiveFile(nextPath, next.html);
      try {
        await atomicReplaceJson(metaFilePath(componentDir), metaFromSnapshot(next));
      } catch (error) {
        await unlink(nextPath).catch(() => undefined);
        throw error;
      }
      return next;
    });
  }

  async change(
    id: string,
    input: { state: Record<string, unknown>; revision: number; version: number },
  ): Promise<Snapshot> {
    const validId = validateId(id);
    if (!isRecord(input)) throw new Error('状态更新参数无效');
    const nextState = validateState(input.state);
    const expectedRevision = assertNonNegativeInt(input.revision, 'revision');
    const expectedVersion = assertPositiveInt(input.version, 'version');
    return this.mutate(validId, async (componentDir) => {
      const current = await readSnapshotFromDir(componentDir, validId);
      if (current.archived) throw new Error('组件已归档，禁止修改状态');
      if (current.version !== expectedVersion) {
        throw new Error(`版本冲突：当前版本 ${current.version}，预期版本 ${expectedVersion}`);
      }
      if (current.revision !== expectedRevision) {
        throw new Error(`状态冲突：当前 revision ${current.revision}，预期 revision ${expectedRevision}`);
      }
      const next = validateSnapshot({
        ...current,
        state: nextState,
        revision: current.revision + 1,
      });
      await atomicReplaceJson(metaFilePath(componentDir), metaFromSnapshot(next));
      return next;
    });
  }

  async move(id: string, expectedVersion: number, expectedRevision: number): Promise<Snapshot> {
    const validId = validateId(id);
    const expectedVer = assertPositiveInt(expectedVersion, 'expectedVersion');
    const expectedRev = assertNonNegativeInt(expectedRevision, 'expectedRevision');
    const sourceDir = await this.getScopeDir();
    const targetDir = await this.getScopeDir(this.scope === 'project' ? 'global' : 'project');
    const [firstDir, secondDir] = [sourceDir, targetDir].sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return withLock(firstDir, () => withLock(secondDir, () =>
      this.moveScopeLocked(
        validId,
        { version: expectedVer, revision: expectedRev },
        { source: sourceDir, target: targetDir },
      ),
    ));
  }

  private async moveScopeLocked(
    validId: string,
    expected: { version: number; revision: number },
    dirs: { source: string; target: string },
  ): Promise<Snapshot> {
    return this.mutate(validId, async (sourceComponentDir) => {
      const targetComponentDir = join(dirs.target, validId);
      const current = await readSnapshotFromDir(sourceComponentDir, validId);
      if (current.archived) throw new Error('组件已归档，禁止移动');
      if (current.version !== expected.version) {
        throw new Error(`版本冲突：当前版本 ${current.version}，预期版本 ${expected.version}`);
      }
      if (current.revision !== expected.revision) {
        throw new Error(`状态冲突：当前 revision ${current.revision}，预期 revision ${expected.revision}`);
      }
      await assertComponentAbsent(targetComponentDir, validId);
      const sourceAliases = await readAliases(dirs.source);
      const targetAliases = await readAliases(dirs.target);
      const alias = sourceAliases.byId[validId];
      if (targetAliases.byId[validId] !== undefined) {
        throw new Error(`目标作用域别名表已存在组件：${validId}`);
      }
      if (alias !== undefined) {
        const owner = targetAliases.byAlias.get(alias.toLowerCase());
        if (owner && owner !== validId) throw new Error(`目标作用域别名冲突：${alias}`);
      }
      const nextSource = { ...sourceAliases.byId };
      const nextTarget = { ...targetAliases.byId };
      if (alias !== undefined) {
        delete nextSource[validId];
        nextTarget[validId] = alias;
      }
      assertAliasTableSize(nextSource);
      assertAliasTableSize(nextTarget);
      await publishMove(
        {
          sourceDir: dirs.source,
          targetDir: dirs.target,
          sourceComponentDir,
          targetComponentDir,
        },
        alias === undefined ? null : {
          next: { source: nextSource, target: nextTarget },
          original: { source: sourceAliases.byId, target: targetAliases.byId },
        },
      );
      return current;
    });
  }

  async exportBundle(id: string, includeState: boolean = false): Promise<string> {
    const validId = validateId(id);
    if (typeof includeState !== 'boolean') throw new Error('includeState 必须是布尔值');
    const snapshot = await this.read(validId);
    const bundle: Record<string, unknown> = {
      format: BUNDLE_FORMAT,
      formatVersion: BUNDLE_FORMAT_VERSION,
      name: snapshot.name,
      html: snapshot.html,
    };
    if (includeState) bundle.state = snapshot.state;
    const projectDir = await this.getScopeDir();
    const exchangeDir = join(projectDir, EXCHANGE_DIR_NAME);
    await ensureDir(exchangeDir);
    const filePath = join(exchangeDir, `${randomUUID()}.json`);
    await writeExclusiveFile(filePath, JSON.stringify(bundle));
    return filePath;
  }

  async importBundle(file: string): Promise<Snapshot> {
    const fileName = validateBundleFileName(file);
    const projectDir = await this.getScopeDir();
    const exchangeDir = join(projectDir, EXCHANGE_DIR_NAME);
    await ensureDir(exchangeDir);
    const raw = await readTextNoFollow(join(exchangeDir, fileName), MAX_BUNDLE_BYTES);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw new Error('导入文件 JSON 损坏');
    }
    if (!isPlainObject(parsed)) throw new Error('导入文件格式无效');
    if (
      parsed.format !== BUNDLE_FORMAT
      || parsed.formatVersion !== BUNDLE_FORMAT_VERSION
    ) {
      throw new Error('导入文件格式或版本不受支持');
    }
    const name = validateName(parsed.name);
    const html = validateHtml(parsed.html);
    const state = Object.prototype.hasOwnProperty.call(parsed, 'state')
      ? validateState(parsed.state)
      : {};
    return this.create(name, html, state);
  }
}
