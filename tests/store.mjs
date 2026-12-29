#!/usr/bin/env node
/**
 * 存储层冒烟脚本：仅使用独立临时目录，不启动服务、不接触真实会话或全局安装。
 * 覆盖创建组件、修改计数状态、替换源码后保留状态。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const STORE_PATH = join(PROJECT_ROOT, 'store.ts');
const HOST_ROOT_CANDIDATES = [
  process.env.PI_WEB_HOME,
  join(homedir(), '.local/lib/node_modules/@agegr/pi-web'),
].filter((value) => typeof value === 'string' && value.length > 0);

/** 查找宿主安装的 jiti 与 Pi 扩展 SDK，供缺失项目 peer 依赖时解析。 */
function findHostRuntime() {
  for (const root of HOST_ROOT_CANDIDATES) {
    const jiti = join(root, 'node_modules/jiti/lib/jiti.mjs');
    const peer = join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/index.js');
    if (existsSync(jiti) && existsSync(peer)) return { jiti, peer };
  }
  return null;
}

/** 动态导入 store.ts：优先使用当前 Node，失败时回退到宿主 jiti 并 alias 掉 SDK。 */
async function loadStore() {
  try {
    const module = await import(pathToFileURL(STORE_PATH).href);
    return module.Store;
  } catch (nativeError) {
    const host = findHostRuntime();
    if (!host) throw nativeError;
    process.env.JITI_FS_CACHE = 'false';
    const { createJiti } = await import(pathToFileURL(host.jiti).href);
    const jiti = createJiti(import.meta.url, {
      alias: { '@earendil-works/pi-coding-agent': host.peer },
      fsCache: false,
      interopDefault: true,
    });
    const module = await jiti.import(STORE_PATH);
    return module.Store;
  }
}

/** 生成最小计数器 HTML，仅用于确认源码版本替换时状态不丢失。 */
function counterHtml(label) {
  return `<!DOCTYPE html><html lang="zh-CN"><body data-label="${label}">`
    + '<button id="counter" type="button">0</button>'
    + '<script>pi.state.watch(function (state) { document.getElementById("counter").textContent = String(Number(state.count) || 0); });'
    + 'document.getElementById("counter").addEventListener("click", function () { pi.state.change(function (draft) { draft.count = (Number(draft.count) || 0) + 1; }); });'
    + '</script></body></html>';
}

/** 计算临时项目的原始哈希目录，仅用于旧别名表与锁文件断言。 */
async function projectScopeDir(projectDir) {
  const rootDir = join(process.env.PI_CODING_AGENT_DIR, 'pi-html-widgets');
  const key = createHash('sha256').update(await realpath(projectDir), 'utf8').digest('hex');
  return join(rootDir, key);
}

/** 确认迁移后组件目录内没有滞留锁文件。 */
async function assertNoLock(componentDir) {
  assert.ok(!(await readdir(componentDir)).includes('.lock'));
}

const tempRoot = await mkdtemp(join(tmpdir(), 'pi-html-widgets-smoke-'));
try {
  // 先隔离 agent 数据目录，再加载并实例化存储实现。
  const agentDir = join(tempRoot, 'agent');
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const rootDir = join(agentDir, 'pi-html-widgets');
  const globalDir = join(rootDir, 'global');
  const projectDir = join(tempRoot, 'project');
  await mkdir(projectDir, { recursive: true });
  const Store = await loadStore();
  const store = new Store(projectDir);

  const created = await store.create('冒烟计数器', counterHtml('v1'));
  assert.equal(created.version, 1);
  assert.equal(created.revision, 0);
  assert.deepEqual(created.state, {});

  const counted = await store.change(created.id, {
    state: { count: 1 },
    revision: created.revision,
    version: created.version,
  });
  assert.equal(counted.state.count, 1);
  assert.equal(counted.version, created.version);
  assert.equal(counted.revision, created.revision + 1);

  const updated = await store.write(created.id, counterHtml('v2'), counted.version);
  assert.equal(updated.version, counted.version + 1);
  assert.equal(updated.state.count, 1);
  assert.equal(updated.revision, counted.revision);

  const readBack = await store.read(created.id);
  assert.match(readBack.html, /data-label="v2"/);
  assert.equal(readBack.state.count, 1);
  assert.equal(readBack.archived, false);

  assert.deepEqual(await store.history(created.id), [2, 1]);
  const oldVersion = await store.read(created.id, 1);
  assert.equal(oldVersion.version, 1);
  assert.match(oldVersion.html, /data-label="v1"/);
  assert.equal(oldVersion.state.count, 1);
  assert.equal(oldVersion.revision, counted.revision);
  await assert.rejects(() => store.read(created.id, 0));
  await assert.rejects(() => store.read(created.id, 3));

  const copied = await store.copy(created.id, '独立副本');
  assert.notEqual(copied.id, created.id);
  assert.equal(copied.version, 1);
  assert.deepEqual(copied.state, {});
  assert.equal(copied.archived, false);
  assert.match(copied.html, /data-label="v2"/);

  for (const alias of ['alias', 'unalias', 'Float', 'link', 'compose', 'global', 'move', '../路径', '空 格', 'x'.repeat(33), copied.id]) {
    await assert.rejects(store.setAlias(created.id, alias), /别名/);
  }
  await assert.rejects(store.setAlias('00000000-0000-4000-8000-000000000000', 'missing'), /不存在/);
  const other = new Store(projectDir);
  const results = await Promise.allSettled([store.setAlias(created.id, 'demo'), other.setAlias(copied.id, 'Demo')]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  await other.setAlias(null, 'demo');
  await store.setAlias(created.id, 'counter');
  await other.setAlias(created.id, '计数_1');
  await assert.rejects(store.resolveIds(['counter']), /未找到/);
  assert.deepEqual(await new Store(projectDir).resolveIds(['计数_1', copied.id]), [created.id, copied.id]);
  await assert.rejects(new Store(tempRoot).resolveIds(['计数_1']), /未找到/);
  assert.deepEqual(await store.read(created.id), readBack);
  const archived = await store.setArchived(created.id, true, updated.version);
  assert.equal((await other.list(true)).find((item) => item.id === created.id).alias, '计数_1');
  await assert.rejects(store.setAlias(created.id, 'new'), /归档/);
  await assert.rejects(store.setAlias(copied.id, '计数_1'), /已被/);
  assert.equal(archived.archived, true);
  assert.equal(archived.state.count, 1);
  assert.deepEqual(await store.history(created.id), [2, 1]);
  assert.equal((await store.read(created.id)).archived, true);
  assert.ok(!(await store.list()).some((item) => item.id === created.id));
  assert.ok((await store.list(true)).some((item) => item.id === created.id));
  await assert.rejects(() => store.write(created.id, counterHtml('v3'), updated.version));
  await assert.rejects(() => store.restore(created.id, 1, updated.version));
  await assert.rejects(() => store.change(created.id, {
    state: { count: 2 }, revision: counted.revision, version: updated.version,
  }));
  const restoredActive = await store.setArchived(created.id, false, updated.version);
  assert.equal(restoredActive.archived, false);
  assert.ok((await store.list()).some((item) => item.id === created.id));

  const renamed = await store.rename(created.id, '改名后的计数器', restoredActive.version);
  assert.equal(renamed.name, '改名后的计数器');
  assert.equal(renamed.version, restoredActive.version);
  assert.equal(renamed.state.count, 1);
  assert.equal(renamed.revision, restoredActive.revision);
  await assert.rejects(() => store.rename(created.id, '过期版本', restoredActive.version - 1));

  const plainBundlePath = await store.exportBundle(created.id);
  assert.match(basename(plainBundlePath), /^[0-9a-f-]{36}\.json$/);
  const plainBundle = JSON.parse(await readFile(plainBundlePath, 'utf8'));
  assert.equal(plainBundle.format, 'pi-html-widget');
  assert.equal(plainBundle.formatVersion, 1);
  assert.equal(plainBundle.id, undefined);
  assert.equal(plainBundle.alias, undefined);
  assert.deepEqual(await other.resolveIds(['计数_1']), [created.id]);
  assert.equal(plainBundle.state, undefined);
  const plainImported = await store.importBundle(basename(plainBundlePath));
  assert.notEqual(plainImported.id, created.id);
  assert.equal(plainImported.version, 1);
  assert.equal(plainImported.revision, 0);
  assert.deepEqual(plainImported.state, {});
  assert.equal(plainImported.name, '改名后的计数器');

  const stateBundlePath = await store.exportBundle(created.id, true);
  const stateBundle = JSON.parse(await readFile(stateBundlePath, 'utf8'));
  assert.equal(stateBundle.state.count, 1);
  const stateImported = await store.importBundle(basename(stateBundlePath));
  assert.notEqual(stateImported.id, created.id);
  assert.notEqual(stateImported.id, plainImported.id);
  assert.equal(stateImported.version, 1);
  assert.equal(stateImported.revision, 0);
  assert.deepEqual(stateImported.state, { count: 1 });
  assert.equal(stateImported.html, stateBundle.html);
  assert.ok(!(await store.list()).some((item) => item.name === 'exchange'));

  await assert.rejects(() => store.importBundle('../state.json'));
  await assert.rejects(() => store.importBundle(`sub/${basename(stateBundlePath)}`));
  await assert.rejects(() => store.importBundle(stateBundlePath));

  // 作用域参数：默认项目，显式全局，严格拒绝 null 与路径。
  assert.equal(new Store(projectDir).scope, 'project');
  assert.equal(new Store(projectDir, 'project').scope, 'project');
  assert.equal(new Store(projectDir, 'global').scope, 'global');
  for (const invalidScope of [null, '', 'other', '../global', '/tmp/global', 'global/sub', 123, {}]) {
    assert.throws(() => new Store(projectDir, invalidScope), /作用域/);
  }

  // 全局共享、同名隔离、别名与 exchange 隔离。
  const projectA = join(tempRoot, 'project-a');
  const projectB = join(tempRoot, 'project-b');
  await mkdir(projectA, { recursive: true });
  await mkdir(projectB, { recursive: true });
  const projectAScopeDir = await projectScopeDir(projectA);
  const projectBScopeDir = await projectScopeDir(projectB);
  const projectAStore = new Store(projectA);
  const projectBStore = new Store(projectB);
  const globalA = new Store(projectA, 'global');
  const globalB = new Store(projectB, 'global');
  const sharedGlobal = await globalA.create('共享组件', counterHtml('global'), { owner: 'global' });
  assert.ok((await globalB.list()).some((item) => item.id === sharedGlobal.id));
  await globalA.setAlias(sharedGlobal.id, '共享别名');
  assert.deepEqual(await globalB.resolveIds(['共享别名']), [sharedGlobal.id]);
  const sameNameProject = await projectAStore.create('共享组件', counterHtml('project'));
  assert.notEqual(sameNameProject.id, sharedGlobal.id);
  assert.deepEqual((await globalA.list()).map((item) => item.id), [sharedGlobal.id]);
  assert.deepEqual((await projectAStore.list()).map((item) => item.id), [sameNameProject.id]);
  assert.deepEqual(await projectBStore.list(), []);
  await assert.rejects(() => projectAStore.resolveIds(['共享别名']), /未找到/);
  const globalBundlePath = await globalA.exportBundle(sharedGlobal.id);
  assert.ok(globalBundlePath.startsWith(join(globalDir, 'exchange')));
  const projectBundlePath = await projectAStore.exportBundle(sameNameProject.id);
  assert.ok(projectBundlePath.startsWith(join(projectAScopeDir, 'exchange')));
  assert.ok(!projectBundlePath.startsWith(join(globalDir, 'exchange')));

  // 双向迁移：保留 UUID、历史、别名、状态，拒绝过期版本/修订与归档。
  const mig = await projectAStore.create('迁移组件', counterHtml('m1'), { count: 1 });
  const migChanged = await projectAStore.change(mig.id, {
    state: { count: 2 }, revision: mig.revision, version: mig.version,
  });
  const migWritten = await projectAStore.write(mig.id, counterHtml('m2'), migChanged.version);
  await projectAStore.setAlias(mig.id, '迁移别名');
  const migBefore = await projectAStore.read(mig.id);
  await assert.rejects(() => projectAStore.move(mig.id, migWritten.version - 1, migWritten.revision), /版本冲突/);
  await assert.rejects(() => projectAStore.move(mig.id, migWritten.version, migWritten.revision - 1), /状态冲突/);
  assert.deepEqual(await projectAStore.resolveIds(['迁移别名']), [mig.id]);
  const migMoved = await projectAStore.move(mig.id, migWritten.version, migWritten.revision);
  assert.deepEqual(migMoved, migBefore);
  assert.deepEqual(await globalA.history(mig.id), [2, 1]);
  assert.deepEqual(await globalA.resolveIds(['迁移别名']), [mig.id]);
  await assert.rejects(() => projectAStore.read(mig.id), /不存在/);
  await assert.rejects(() => projectAStore.resolveIds(['迁移别名']), /未找到/);
  await assertNoLock(join(globalDir, mig.id));
  const movedWrite = await globalA.write(mig.id, counterHtml('m3'), migMoved.version);
  assert.equal(movedWrite.version, 3);
  assert.equal(movedWrite.state.count, 2);
  const movedChange = await globalA.change(mig.id, {
    state: { count: 3 }, revision: movedWrite.revision, version: movedWrite.version,
  });
  assert.equal(movedChange.state.count, 3);
  const migBack = await globalA.move(mig.id, movedChange.version, movedChange.revision);
  assert.equal(migBack.id, mig.id);
  assert.deepEqual(await projectAStore.history(mig.id), [3, 2, 1]);
  assert.deepEqual(await projectAStore.resolveIds(['迁移别名']), [mig.id]);
  await assert.rejects(() => globalA.resolveIds(['迁移别名']), /\/widget global/);
  await assertNoLock(join(projectAScopeDir, mig.id));
  const archivedMig = await projectAStore.setArchived(mig.id, true, migBack.version);
  await assert.rejects(() => projectAStore.move(mig.id, archivedMig.version, archivedMig.revision), /归档/);
  await projectAStore.setArchived(mig.id, false, archivedMig.version);

  // 目标组件冲突与别名冲突均拒绝且不覆盖、不移除原别名。
  const blocked = await projectAStore.create('目标冲突', counterHtml('blocked'));
  await mkdir(join(globalDir, blocked.id), { mode: 0o700 });
  await assert.rejects(
    () => projectAStore.move(blocked.id, blocked.version, blocked.revision),
    /目标作用域已存在组件/,
  );
  assert.equal((await projectAStore.read(blocked.id)).name, '目标冲突');
  await rm(join(globalDir, blocked.id), { recursive: true, force: true });
  const aliasSource = await projectAStore.create('别名源', counterHtml('alias-source'));
  await projectAStore.setAlias(aliasSource.id, '冲突别名');
  const aliasTarget = await globalA.create('别名目标', counterHtml('alias-target'));
  await globalA.setAlias(aliasTarget.id, '冲突别名');
  await assert.rejects(
    () => projectAStore.move(aliasSource.id, aliasSource.version, aliasSource.revision),
    /别名冲突/,
  );
  assert.deepEqual(await projectAStore.resolveIds(['冲突别名']), [aliasSource.id]);
  assert.deepEqual(await globalA.resolveIds(['冲突别名']), [aliasTarget.id]);
  assert.equal((await projectAStore.read(aliasSource.id)).name, '别名源');
  await globalA.setAlias(null, '冲突别名');
  const aliasMoved = await projectAStore.move(aliasSource.id, aliasSource.version, aliasSource.revision);
  assert.deepEqual(await globalA.resolveIds(['冲突别名']), [aliasMoved.id]);
  await assert.rejects(() => projectAStore.resolveIds(['冲突别名']), /未找到/);

  // 旧项目遗留的 global/move 别名表仍可读、可解除、可正常操作其他别名。
  const legacyOne = await projectBStore.create('旧别名一', counterHtml('legacy-1'));
  const legacyTwo = await projectBStore.create('旧别名二', counterHtml('legacy-2'));
  const legacyAliasesPath = join(projectBScopeDir, 'aliases.json');
  for (const legacyAlias of ['global', 'move']) {
    await writeFile(legacyAliasesPath, JSON.stringify({
      [legacyOne.id]: legacyAlias,
      [legacyTwo.id]: 'normal',
    }), 'utf8');
    const reader = new Store(projectB);
    const before = await reader.list();
    assert.equal(before.find((item) => item.id === legacyOne.id).alias, legacyAlias);
    assert.equal(before.find((item) => item.id === legacyTwo.id).alias, 'normal');
    assert.deepEqual(await reader.resolveIds(['normal']), [legacyTwo.id]);
    await assert.rejects(() => reader.resolveIds([legacyAlias]), /别名/);
    assert.equal((await reader.read(legacyOne.id)).name, '旧别名一');
    await assert.rejects(() => reader.setAlias(legacyOne.id, legacyAlias), /别名/);
    await reader.setAlias(null, legacyAlias);
    const after = await reader.list();
    assert.equal(after.find((item) => item.id === legacyOne.id).alias, undefined);
    assert.equal(after.find((item) => item.id === legacyTwo.id).alias, 'normal');
  }

  // 并发 setAlias 与 move 后别名与组件归属保持一致。
  const racer = await projectAStore.create('并发迁移', counterHtml('race'));
  const [aliasResult, moveResult] = await Promise.allSettled([
    new Store(projectA).setAlias(racer.id, '并发别名'),
    projectAStore.move(racer.id, racer.version, racer.revision),
  ]);
  assert.equal(moveResult.status, 'fulfilled');
  assert.equal((await globalA.read(racer.id)).id, racer.id);
  await assertNoLock(join(globalDir, racer.id));
  if (aliasResult.status === 'fulfilled') {
    assert.deepEqual(await globalA.resolveIds(['并发别名']), [racer.id]);
  }
  await assert.rejects(() => new Store(projectA).resolveIds(['并发别名']), /未找到/);

  console.log('store 冒烟通过：创建、计数、换源码、历史、复制、归档、重命名、导入导出、作用域隔离与迁移');
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
