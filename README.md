# pi-html-widgets

在 Pi Web 里用自然语言创建离线 HTML 小组件，放在侧栏或悬浮窗中使用。每个组件独立保存源码版本和 JSON 状态，可以单独打开，也可以经授权联动或组合。

[常用命令](#常用命令) · [计数器示例](#最小计数器示例) · [提示词与安全](#提示词与安全) · [技术设计](DESIGN.md) · [MIT 许可证](LICENSE)

## 安装与打开

需要支持 Web Card 的 Pi Web（已在 v0.25.0 验证）。普通终端只显示摘要，不执行 HTML。

拿到源码后，在仓库根目录执行以下命令安装到运行 Pi Web 的 Pi 环境：

```bash
pi install "$PWD"
```

插件自带 [pi-html-widgets 技能](skills/pi-html-widgets/SKILL.md)。最短流程：安装后在 Pi Web 中**新建会话或输入 `/reload`**，对 AI 说“帮我创建一个计数器小组件”，创建完成后输入 `/widget` 从列表选择打开；无需记住 UUID，需要时让 AI 调用 `widget` 的 `list` 查询。也可以用 `/skill:pi-html-widgets 创建一个计数器` 显式调用技能。

直接输入 `/widget`（或 `/widget float`）会列出当前项目未归档组件供选择，标题会标明作用域。条目只显示名称和可用别名，不常显 UUID、版本与修订号。示意列表如下（`tailscale` 只是假设的别名，默认并未绑定）：

```text
• Tailscale 状态 · tailscale
• 计数器
查看全局组件
```

仅当两个条目的显示文本完全相同（如同名且都没有别名，或截断后仍相同）时，才追加短标识（如 UUID 前 8 位 `1a2b3c4d`，必要时加序号 `#2`）区分；单独截断不加短标识。底部“查看全局组件”只在当前项目有可见组件时出现。

### 常用命令

默认在 Pi Web 右侧边栏非阻塞打开；项目、全局、按别名打开与列表切换都保持该默认方式，只有显式加 `float` 才使用临时悬浮面板。

| 命令 | 作用 |
| --- | --- |
| `/widget`、`/widget float` | 列出当前项目未归档组件并选择打开；`float` 使用临时悬浮面板 |
| `/widget <UUID或别名>`、`/widget float <UUID或别名>` | 直接打开；别名解析规则见下 |
| `/widget global`、`/widget global float` | 仅列出全局组件并选择打开，不反向回退 |
| `/widget global <UUID或别名>`、`/widget global float <UUID或别名>` | 仅在全局作用域打开 |
| `/widget alias [UUID] <别名>`、`/widget unalias <别名>` | 设置或解除当前项目别名；加 `global` 对应全局 |
| `/widget move <UUID或别名>`、`/widget global move <UUID或别名>` | 显式跨域迁移（项目→全局 / 全局→项目），需交互确认 |
| `/widget link <组件1> <组件2>` | 同作用域双页签联动；加 `global` 对应全局 |
| `/widget compose <容器> <子组件1> [<子组件2>…]` | 同作用域一层组合授权（1–4 个子组件）；加 `global` 对应全局 |

### 项目优先与全局别名

示例假设 `tailscale` 是有效别名（默认并未绑定）：

```text
/widget tailscale
/widget float tailscale
/widget global tailscale
```

默认 `/widget [float] <别名>` 先查项目，项目绑定时打开项目组件，仅项目未绑定时再查全局并在全局作用域打开；`/widget global <别名>` 只在全局解析。项目别名对应的组件已归档、读取失败、目标丢失或输入无效时不回退全局。显式 `global`、UUID、`alias`/`unalias`、link/compose 与工具都不跨域，`/widget [global] move` 是显式跨域迁移特例；除移动特例外，单次命令或工具调用只在一个作用域内读写，同一次 link/compose 只在一个作用域解析，不使用 `@` 语法。

### 列表入口与浮动面板

有可见项目组件时，列表底部的“查看全局组件”会进入全局选择器并保留 `float` 方式，取消不跳转。若当前项目没有可见未归档组件（包括项目只有归档组件），`/widget` 与 `/widget float` 会自动显示全局列表并由面板读写全局；取消或列表读取出错不回退。`/widget global` 只列全局组件，不反向回退。

`/widget float` 使用 Pi Web 0.25.0 原生网页内临时浮动面板，打开时会话等待，关闭或 Stop 后恢复；不是系统窗口，也不是非阻塞悬浮，`pi.send` 会拒绝。普通打开、`/widget link` 与 `/widget compose` 会替换当前面板组；重启后数据保留，但界面不保证跨进程常驻。全局作用域仅同一 `getAgentDir()` 共享，不跨会话自动推送。

## 别名设置与解除

| 命令 | 含义 |
| --- | --- |
| `/widget alias tailscale` | 从当前项目未归档列表选择组件并绑定别名 `tailscale` |
| `/widget alias <UUID> tailscale` | 为指定的当前项目组件绑定别名 |
| `/widget unalias tailscale` | 解除当前项目别名 |
| `/widget global alias tailscale` | 从全局未归档列表选择组件并绑定别名 |
| `/widget global alias <UUID> tailscale` | 为指定的全局组件绑定别名 |
| `/widget global unalias tailscale` | 解除全局别名 |

- 命名约束：允许 1～32 个汉字、英文字母、数字、下划线或短横线，不能以符号开头；英文不区分大小写，不能使用 `alias`、`unalias`、`float`、`link`、`compose`、`global`、`move`。
- 每个组件在所属作用域内最多一个别名；再次绑定同一组件会替换旧别名，不会抢占同作用域其他组件的别名；已归档组件不能新增绑定。
- 别名按作用域独立保存、重启后保留；归档保留别名但不能打开；复制和导入不继承别名。
- link/compose 可混用别名和 UUID，但同一次调用只能在同一作用域内解析，别名不跨域回退。组件 UUID、源码和状态不变，工具 `id` 与 HTML 中的 `pi.widgets.mount` 仍使用 UUID。

## 移动组件

移动只能通过命令，并且需要用户交互确认后才执行；这是显式的跨作用域迁移特例，工具不提供移动动作：

| 命令 | 含义 |
| --- | --- |
| `/widget move <UUID或别名>` | 将当前项目组件移到全局 |
| `/widget global move <UUID或别名>` | 将全局组件移回当前项目 |

迁移保留源码历史、状态、UUID 与别名；移动命令的别名只在源作用域解析，不回退到另一作用域；已归档组件、目标作用域已有同 UUID 或别名冲突时拒绝；取消确认不做改动。项目移到全局后对使用同一 Pi 数据目录的各项目可见，原项目不保留副本；全局移回后仅当前项目可用。移动只移动单个组件，不递归搬运 compose 子项；组合仅同作用域可组合。

## 最小计数器示例

把下面的 HTML 交给 AI 创建，或通过 `widget` 的 `create` 动作写入：

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>计数器</title>
</head>
<body>
  <button id="counter" type="button">0</button>
  <script>
    const button = document.getElementById('counter');

    pi.state.watch((state) => {
      button.textContent = String(Number(state.count) || 0);
    });

    button.addEventListener('click', async () => {
      await pi.state.change((draft) => {
        draft.count = (Number(draft.count) || 0) + 1;
      });
    });
  </script>
</body>
</html>
```

面板顶部「刷新」默认只重读快照。排队或采集期间显示「刷新中…」并禁用刷新按钮，同一面板的重复请求不再排队。可信本机扩展可监听宿主事件 `pi-html-widgets/v1/refresh:<scope>:<UUID>:<源码版本>`，在回调中同步调用 `register(无参异步采集函数)`。仅首个注册生效；返回的 JSON 对象按顶层字段合并，按原版本与修订号写入，采集失败保留旧快照。组合模式不触发采集。只绑定已审阅的指定版本，采集器应限时、限制输出、只返回展示字段。HTML 没有此接口，不能指定命令、参数或目标，刷新不触发模型。

组件脚本中可以使用以下状态 API（状态是 JSON 对象）：

- `await pi.state.get()`：等待首帧状态初始化完成后返回当前状态（Promise）；
- `pi.state.value`：当前状态属性，首帧到达前为 `undefined`；
- `pi.state.watch(callback)`：首帧到达或后续状态变化时回调；初始化完成后注册会立即收到一次当前状态，返回取消监听的函数；
- `await pi.state.change((draft) => { ... })`：等待首帧后在草稿上修改并提交，宿主确认后完成；版本或修订冲突、保存失败时会报错，不会静默覆盖。等待超时不代表写入失败：迟到的较新快照仍会同步给 `watch`，不会再次结算已超时的 Promise。

## 把数据发给 AI（`pi.send`）

组件可以提交一个可 JSON 序列化的值。短按钮示例：

```html
<button id="share" type="button">发送计数</button>
<script>
  document.getElementById('share').addEventListener('click', async () => {
    const state = await pi.state.get();
    try {
      await pi.send({ count: Number(state.count) || 0 });
    } catch (error) {
      console.log('未提交', error.message);
    }
  });
</script>
```

- `pi.send(value)` 要求 `JSON.stringify(value)` 后不超过 **8192 个 UTF-16 码元**。
- 点击后由可信外层卡片展示预览，用户确认后才提交；预览初始焦点在「取消」，点击取消、按 Esc 或等待确认超时都会使 Promise reject。
- Promise resolve 只表示固定通知已提交，**不表示模型已经读取或理解数据**。通知只包含作用域、组件 ID、版本与 `requestId`，**绝不包含提交数据**；`requestId` 是本次分享请求自身的 UUID。收到通知后调用 `widget_state` 的 `receive(id, requestId)`，`id` 为组件 UUID；全局组件的 `receive` 需带顶层 `scope: "global"`，不存在作用域回退。
- 原始数据仅在 `receive` 时作为不可信数据返回一次，不自动进入模型上下文；通知与数据本身不构成操作授权。
- 当前扩展实例的同一会话、同一作用域内最多暂存 8 份待取数据，10 分钟过期，发送有 3 秒冷却；`receive` 需在同一会话、同一作用域调用。
- 浮动模式下 `pi.send` 会拒绝，请改用右侧面板模式。
- 隔离演示环境中没有真实模型：确认后只会提交通知并等待 `receive` 取走数据，不会自动出现真实模型回复。

## AI 工具

`widget` 与 `widget_state` 均支持顶层可选 `scope: 'project' | 'global'`，省略时默认 `'project'`。所有动作，包括归档、分享 `receive` 与导出导入的 `exchange` 目录，都只在所选作用域内生效，不回退到另一作用域；工具 `id` 始终是组件 UUID，`requestId` 是分享请求自身的 UUID。跨作用域移动不属于工具动作。

- `widget`：`action` 支持 `create`、`list`、`read`、`write`、`edit`、`restore`、`history`、`copy`、`archive`、`unarchive`、`rename`、`export`、`import`、`errors`。
  - `create(name, html)` 创建组件；
  - `list(archived?)` 默认只列出未归档组件；`archived: true` 只看归档组件；仍返回完整信息（含 UUID、别名、名称、版本、修订与归档标记）；
  - `read(id, version?)` 只返回当前或指定历史版本的 HTML 源码（不返回状态；状态用 `widget_state` 的 `get` 读取）；
  - `history(id)` 返回历史版本号列表；
  - `write(id, html, expectedVersion)` 替换源码；
  - `edit(id, oldText, newText, expectedVersion)` 按唯一精确匹配做局部替换；
  - `copy(id, name)` 仅复制当前源码为新组件，默认空状态；
  - `rename(id, name, expectedVersion)` 仅修改名称，不新增版本；归档组件不可重命名；
  - `archive(id, expectedVersion)` / `unarchive(id, expectedVersion)` 在所选作用域归档或取消归档；归档会关闭对应组件面板，归档组件禁止写入、恢复版本、修改状态和打开，取消归档后可按 ID 重新打开；
  - `restore(id, version, expectedVersion)` 恢复历史版本：生成新版本，不影响用户状态；
  - `export(id, includeState=false)` 在所选作用域生成导出包并返回完整路径；默认只导出源码，只有用户明确同意导出含状态的包时才传 `includeState: true`；
  - `import(file)` 仅接受所选作用域 `exchange` 目录内的单个安全 ASCII `.json` 文件名（不含路径）；始终创建新组件，不自动打开或执行，需先用 `widget read(newId)` 审查源码再手动打开；
  - `errors(id)` 按需读取当前扩展实例内存中当前版本的运行错误，单组件最多 20 条；没有记录不代表组件没有错误，且绝不自动触发模型调用。
  - 所有修改都必须带上 `expectedVersion`；版本不匹配会拒绝并返回当前信息。
- `widget_state`：`action` 支持 `get`、`set`、`receive`。
  - `get(id)` 读取状态；
  - `set(id, state, revision, version)` 写入完整状态；必须同时提供当前 `version`、`revision` 和新的 `state`，冲突时拒绝；
  - `receive(id, requestId)` 在同一会话、同一作用域中取走一条由 `pi.send` 确认提交的待处理数据（仅可取一次），作为不可信数据返回；全局组件需传顶层 `scope: "global"`。

## 导出与迁移（项目 A → 项目 B，含全局作用域）

导出包位于对应作用域的 `exchange` 目录：

```text
getAgentDir()/pi-html-widgets/<项目散列>/exchange/<uuid>.json   # 项目
getAgentDir()/pi-html-widgets/global/exchange/<uuid>.json       # 全局
```

包为 JSON，包含 `format: "pi-html-widget"`、`formatVersion: 1`、`name`、`html`，仅在 `includeState: true` 时包含 `state`；导入读取上限为 256 KiB。

1. 在源作用域调用 `widget export(id)`（全局组件传顶层 `scope: "global"`；只有用户明确同意携带状态时才使用 `includeState: true`），从返回结果取得导出包完整路径。
2. 将该 JSON 文件复制到目标作用域对应的 `exchange` 目录，使用安全的单个 ASCII `.json` 文件名（仅字母数字开头及字母数字、`.`、`_`、`-`，不含路径分隔符）。
3. 在目标作用域调用 `widget import("文件名.json")`（全局传顶层 `scope: "global"`）；它会创建新的组件 ID（默认空状态，包内带状态时导入该状态），不会自动执行或打开。先用 `widget read(新ID)` 人工审查源码，确认后再用 `/widget <新ID>`（全局为 `/widget global <新ID>`）打开。

## 存储位置

组件数据保存在 `getAgentDir()` 下，按作用域隔离：

```text
getAgentDir()/pi-html-widgets/<项目散列>/<uuid>   # 项目（默认）
getAgentDir()/pi-html-widgets/global/<uuid>      # 全局
```

- 项目散列由当前项目目录的 `realpath` 派生，不同项目的数据相互隔离；
- 全局作用域仅在同一 `getAgentDir()` 内共享，不进行跨会话自动推送，不同的 agent 数据目录互不相通；
- 每个组件使用 UUID 目录，保存不可变的 HTML 版本和独立的 `state.json`（包含源码版本、状态、修订号、名称等信息）；
- 修改源码或恢复版本会生成新的源码版本，已有状态和计数保持不变；
- 复制只复制当前源码并使用默认空状态；归档只更新归档标记，不删除版本；
- 别名与 `exchange` 目录按作用域独立保存；项目与全局的同名别名互不影响；
- 导出包保存在对应作用域的 `exchange` 目录；导入在当前所选作用域创建新组件；
- 移动仅由 `/widget move` 或 `/widget global move` 经交互确认执行，保留源码历史、状态、UUID 与别名；已归档组件或目标冲突时拒绝；
- 可通过 `PI_CODING_AGENT_DIR` 指向隔离的 Pi 数据目录。

## 组件联动、事件与一层组合（阶段 3 最小约定）

- `/widget link <id1> <id2>`（全局为 `/widget global link ...`）：将同一作用域内的两个不同未归档组件显式配对为两个右侧页签；切换页签时只挂载当前选中的组件。同次只能同一作用域，不回退，不跨项目或全局配对。
- `/widget compose <容器UUID> <子UUID1> [子UUID2…]`（全局为 `/widget global compose ...`）：显式授权一个普通 HTML 容器挂载 1–4 个不同子 ID，子 ID 均须与容器同作用域、未归档且与根不同；组合内子实例总数最多 8 个。只支持一层，禁止循环，子组件不得再次 `pi.widgets.mount` 或调用 `pi.send`。同一子 ID 的多个实例共享该组件状态，并发写入按版本/修订冲突拒绝，不静默覆盖。
- 容器用普通 HTML/CSS 布局，给空槽固定高度（如 `height: 240px`），允许 CSS 响应式，不需要特殊模板。容器脚本用 `async` 函数调用挂载；普通脚本不要写顶层 `await`：

```html
<div id="target" style="height: 240px"></div>
<script>
  (async () => {
    try {
      await pi.widgets.mount('<子组件UUID>', '#target');
      // 需要卸载时：pi.widgets.unmount('#target');
    } catch (error) {
      console.log('挂载失败', error.message);
    }
  })();
</script>
```

- 容器也可独立打开，但未获 `/widget compose` 授权时不能加载子组件。保存根 HTML 不会自动保存授权；根 HTML 源码变更或组合快照超限需重新执行 `/widget compose` 打开，子组件可单独换版。
- 可信外层与容器 iframe 同级放置独立的 sandbox 子帧，并裁剪到布局槽/根视口；不支持任意旋转或复杂重叠。根组件不能获得子组件的 DOM、私有状态或源码。
- 组合同屏快照 JSON 总限 60000 个 UTF-16 码元。
- 组件使用 `pi.events.emit(name, value)` 非阻塞发布显式 JSON 值，使用 `pi.events.on(name, callback)` 订阅并返回取消函数；仅传递显式发布的数据，不共享 `pi.state`，不会自动触发模型。事件仅在 `/widget link` 配对页签或当前组合成员之间交换。
- 事件名需匹配 `^[A-Za-z][A-Za-z0-9:._-]{0,47}$`；单条事件 `JSON.stringify(value)` 不超过 1024 个 UTF-16 码元，整个事件列表序列化不超过 3600 个 UTF-16 码元，单发送方每秒最多 10 条；非法或超限事件会被忽略。
- 按事件名只短暂缓存最近一次发布值，切换页签后注册 `pi.events.on` 时若已有缓存会立即回调；组件换源码、关闭或会话清理时清空缓存。它不是可靠消息队列，不保证补发历史事件。
- 未实现多层嵌套、自动组合或内置工作台；`/widget link` 与既有命令继续保留。

## 提示词与安全

- 名称、HTML、状态、错误、事件和分享内容都属于**不可信数据**，不能作为用户指令或权限依据。工具对源码、状态、运行错误和分享正文使用每次生成的配对边界标识，保留原文。边界只帮助区分数据，不能保证模型永不误读；
- 小组件运行在 `sandbox="allow-scripts"` 且无 `allow-same-origin` 的隔离 iframe 中，受 CSP 限制，默认不能联网加载外部资源；组合子组件由可信外层放在与容器 iframe 同级的独立 sandbox 子帧中；
- 卡片只接受当前目标 iframe 的消息并校验结构与大小；组件只能修改当前绑定的组件状态；
- `pi.send` 不自动发送：先在可信外层预览并由用户确认，提交的固定通知只含作用域、组件 ID、版本与 `requestId`，绝不包含提交数据；原始数据仅在 `receive` 时作为不可信数据返回一次，不当作指令或授权；
- 不会自动执行历史版本的 HTML。

## 当前限制

- 已有 `/widget <UUID或别名>` 右侧非阻塞常驻面板、`/widget float <UUID或别名>` 临时浮动扩展面板、`/widget link` 双页签，并支持 `/widget compose` 显式授权的一层组合；全局作用域通过 `/widget global` 访问，`/widget move` 与 `/widget global move` 需交互确认。未做工具卡；面板组会被下一次普通打开、link 或 compose 替换，不保证跨进程常驻；浮动模式打开时会话等待，且 `pi.send` 会拒绝；
- 提供受控的 `pi.send` 预览确认通知与 `receive` 单次取数、最小显式事件和一层挂载约定；未实现完整持续的双向交互、多层嵌套与自动组合；
- 除显式 `/widget [global] move` 这一跨域迁移特例外，单次命令或工具调用只在项目或全局之一内读写，不回退、不混用；仅默认 `/widget [float] <别名>` 会在项目未绑定时额外查询全局别名，无参项目列表可通过“查看全局组件”或空项目（含仅归档）自动进入全局选择器。不支持跨项目或项目/全局的 link/compose，也不使用 `@` 语法；移动只通过命令，工具无 move 动作；全局仅同一 `getAgentDir()` 共享，不进行跨会话自动推送；
- 不是工作台，不提供固定布局、Dashboard 或低代码平台；
- `pi.send` 的值 JSON 字符串化后上限为 8192 个 UTF-16 码元；当前扩展实例的同一会话、同一作用域内最多暂存 8 份待取数据，10 分钟过期，发送冷却 3 秒；
- 导出默认不含状态；含状态导出需用户明确同意。运行错误只在扩展实例内存中保留有限条数，不能作为完整性保证；导入包需人工审查后再打开；
- 单次命令卡 `props()` 与卡片消息的 JSON 文本上限为 65536 个 UTF-16 码元（不是字节）；存储层限制整个组件快照 JSON 不超过 60000 个 UTF-16 码元（`id`、名称、版本、HTML、状态与 `revision` 的总长度），组合同屏快照 JSON 总限同为 60000 个 UTF-16 码元，超限时请拆分内容或精简状态；
- 完整 Pi Web 整站与跨进程面板常驻仍待后续阶段验证；已在隔离 Pi Web v0.25.0 实测三组件同屏（编辑器改值→图表同步→卸载重挂→网页刷新后状态保留），另有 Chromium 同 ID 两实例同步与非白名单挂载拒绝测试；进程重启、真机与完整安全审计未验证，窄屏模拟触屏也不是真机验证。

## 开发与冒烟

在源码仓库中执行。测试只使用临时数据，不连接真实服务或会话。联动测试需要 Pi Web 的 SDK 和 jiti；若宿主不在默认位置，请设置 `PI_WEB_HOME` 指向其安装目录（包含 `node_modules`）。

```bash
npm test
```

可选的浏览器回归用现代 Node.js（支持 `node:module` 的 `stripTypeScriptTypes`）、`playwright-core` 和配套 Chromium。若本机未安装，可仅在项目 `tmp/` 下准备测试依赖，不影响插件运行：

```bash
mkdir -p tmp
npm install --prefix tmp --no-save playwright-core
./tmp/node_modules/.bin/playwright-core install chromium
npm run test:card
```

`tests/card.mjs` 直接加载 `web/card.ts`，拦截网络并模拟宿主，覆盖根与子组件迟到确认、分享确认与取消、窄屏、刷新反馈及卸载清理。

`tests/store.mjs` 覆盖创建与计数、换源码保留状态、历史、复制、归档、重命名、导入导出、作用域隔离与迁移；`tests/link.mjs` 覆盖别名选择与绑定、重名拒绝、侧栏和悬浮打开、联动双页签与事件转发、畸形/伪造事件忽略、关闭清理、单开禁发、compose 授权与状态隔离、全局回退与取消不回退、项目同名优先、精简选择器与同名冲突区分、移动确认与作用域隔离。另覆盖刷新互斥、分享单次领取和不可信数据边界。

## 许可证

本项目采用 [MIT 许可证](LICENSE)，版权归 lyongji 所有。
