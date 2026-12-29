# Pi HTML 小组件技术设计与验证记录

## 1. 目标与边界

做一个**独立、普通 HTML 小组件**：由用户或工具创建一段 HTML 与少量 JSON 状态，在 Pi 扩展加载的 Pi Web 卡片中展示、交互并持久化。它是可复用的积木，不是工作台、Dashboard 框架、低代码平台、IDE 或插件市场，也不把 HTML 当成可信应用。

阶段 1 的 MVP 已完成最小可用闭环，阶段 2 已实现部分能力，阶段 3 加入了最小事件、双页签联动与一层组合约定，组件与状态支持项目（默认）和全局作用域，阶段 4 尚未开始。本文把**阶段 0 的原型验证结论**与**当前实现口径**分开记录；阶段 0 未覆盖的整站、跨进程与真机移动端验证按阶段 4 继续。

## 2. 阶段 0 基线与原型范围

- 本机：Node `22.24.0`，Chromium `161.0.8219.4`。
- `tmp/pi-web`：Pi Web `v0.25.0`，commit `167d493`；自带 `@earendil-works/pi-coding-agent` `1.11.0`。
- Roam `1.12.0` 在本机安装目录可见，但无明确包授权；**只参考设计，不复用代码或产物**。
- 官方 Web Card 相关 4 组测试共 **31 项通过**（合计数由各组测试定义核对：`lib/web-plugins.test.mjs` 9、`lib/web-plugins.integration.test.mjs` 7、`lib/web-plugins-ask-user.integration.test.mjs` 11、`lib/web-plugins-tic-tac-toe.integration.test.mjs` 4）。
- `tmp/test.mjs` 使用隔离 Chromium（`390x844`、触摸模拟），真实加载 `WebCardFrame`、`PluginUiCard`/`PluginToolCard`，以及真实 `AgentSessionWrapper` + `fauxProvider`。页面请求由中间 `route`/`relay` 适配，**不是完整 HTTP/SSE 整站环境**。
- 原型已通过的探针范围：工具结束后 `card.send`/`card.done` 均返回 `false`；`/probe` 以非阻塞 `panel` 打开；`srcdoc` 内联脚本可运行；子 iframe 嵌套通信正常；刷新后重挂并读取待处理快照；可信点击后计数写入磁盘并回显；可信层确认后由模拟工具更新 HTML（换色）且保留计数；关闭再打开恢复；同进程新建 SDK 会话后仍能读取和操作。
- **原型不等于产品**：未验证完整 Pi Web 站点加载、进程重启后的恢复、多用户/真实网络边界，也未完成完整安全审计。这些结论只覆盖阶段 0 的临时原型，不代表阶段 1 实现已经通过同样验证。

## 3. 平台事实与限制（阶段 0 核对）

- 命令卡 `props()` 与卡片 `send` 消息的 JSON 文本上限都是 **65536 个 UTF-16 码元**（宿主按 `String.length` 检查），**不是 65536 字节**。超过上限的 `props` 沿用上一次有效值；阶段 0 探针中未观察到 `extension_error`，但宿主文档称会报告错误，不能假定总是静默或可靠。
- 卡片外壳是 `sandbox="allow-scripts"` 且无 `allow-same-origin` 的 `srcDoc` iframe，CSP 禁止网络/连接。探针中只有 `srcdoc` 子帧成功；`blob:`/`data:` 子帧失败。嵌套通信只在 `srcdoc` 路径验证。
- 来源校验要区分层级：宿主页（`WebCardFrame`）只按 `event.source === frame.contentWindow` 校验外层卡片 iframe 的消息，并校验消息结构与大小，不在此层检查 origin；外层卡片 shell 只接受 `event.source === parent` 的消息；内层组件 iframe 的桥接才同时校验 `event.source === iframe.contentWindow` 与 `event.origin === "null"`（无 `allow-same-origin` 的不透明源）。不能把内层 origin 校验说成宿主校验。
- 沙箱文档的 `document.baseURI` 可见；不是保密边界。不执行历史 HTML/脚本，不自动打开或自动唤起工具。
- 宿主消息超时或发生异常会回退 TUI 面板；仍不能把卡片内容视为可信输入。
- 会话可能被 idle 回收；探针只覆盖关闭重开与同进程新会话，**没有覆盖进程重启或回收后的正式行为**。
- 提示词安全：SDK 的 `custom` 消息进入模型上下文时按 user 角色呈现，不能等同于用户本人指令。默认不向模型发送任何内容；推荐由**可信宿主层**展示预览并确认，确认后仅发送固定通知（作用域、组件 ID、版本与 `requestId`，绝不包含提交数据），具体数据由工具按需读取。标注、长度限额、HTML 转义只能降低风险，**不等于彻底防注入**；不得自动运行历史记录。

## 4. 当前实现口径（阶段 1 MVP、阶段 2 部分与阶段 3 最小约定）

根目录实现文件：`index.ts`（Pi 扩展入口）、`store.ts`（存储）、`web/card.ts`（自包含命令卡模块）、`package.json`、`tests/store.mjs`、`tests/link.mjs`。

- **存储契约**：存储按单一作用域实例化（默认项目，可选全局）；`create(name, html)`、`write(id, html, expectedVersion)`、`read(id, version?)`、`history(id)`、`copy(id, name)`、`list(archived?: boolean)`、`setArchived(id, archived, expectedVersion)`、`restore(id, version, expectedVersion)`、`change(id, { state, revision, version })` 等操作均返回 `Promise<Snapshot>`（`list` 返回摘要列表），`Snapshot` 包含 `id`、`name`、`version`、`html`、`revision`、`state` 与归档标记。`list` 默认只返回未归档组件，`archived: true` 只返回归档组件。
- **数据路径与快照上限**：项目数据位于 `getAgentDir()/pi-html-widgets/<项目散列>/<uuid>`，项目散列由项目目录的 `realpath` 派生；全局数据位于 `getAgentDir()/pi-html-widgets/global/<uuid>`，仅在同一 `getAgentDir()` 内共享，不进行跨会话自动推送。别名与 `exchange` 目录按作用域独立；组件保存不可变 HTML 版本与独立状态元数据，并使用锁、版本/修订检查和原子替换；源码更新或恢复生成新版本并保留状态。整个组件快照的 JSON 文本总长限制为 **60000 个 UTF-16 码元**（`JSON.stringify(snapshot).length`，包含元信息、HTML 与状态）。
- **工具注册**：只注册 `widget`（`action` 为 `create`/`list`/`read`/`write`/`edit`/`restore`/`history`/`copy`/`archive`/`unarchive`/`rename`/`export`/`import`/`errors`；`list` 仍返回完整摘要（含 UUID、别名、名称、版本、修订与归档标记）；修改操作携带 `expectedVersion`；`edit` 使用 `oldText`/`newText` 精确唯一匹配；`read(id, version?)` 只返回当前或指定历史版本的 HTML 源码，不返回状态；`history(id)` 返回历史版本号；`copy(id, name)` 仅复制当前源码并默认空状态；`rename(id, name, expectedVersion)` 仅改名、不新增版本；`archive`/`unarchive` 需要 `expectedVersion`）和 `widget_state`（`action` 为 `get`/`set`/`receive`；`get` 读取状态；`set` 必须携带 `version`、`revision`、`state`；`receive(id, requestId)` 取走一次提交数据）。两个工具均支持顶层可选 `scope: 'project' | 'global'`，默认 `project`；所有动作（含归档、分享 `receive`、export/import 的 `exchange`）均按所选作用域处理且不回退，工具 `id` 始终为组件 UUID，`requestId` 是分享请求自身的 UUID；移动只能由用户通过命令完成，工具不提供 move。不注册其他工具。
- **命令别名**：`/widget alias [UUID] <别名>`、`/widget global alias [UUID] <别名>` 和对应的 `/widget [global] unalias <别名>` 通过对应作用域锁原子更新该作用域的 `aliases.json`（UUID ↔ 别名，一对一）；项目与全局绑定独立，同名互不影响，保留字增加 `global`、`move`。别名与组件快照、历史和导出包分离。默认 `/widget <别名>` 与 `/widget float <别名>` 先查项目别名，仅项目未绑定时再查全局别名；找到后只在该作用域解析并打开。不因归档、读错、别名目标丢失或无效输入回退；显式 `global`、UUID、修改与管理命令、link/compose 与工具只在指定或当前作用域解析，不跨域。别名解析后再按 UUID 去重、检查归档和组合授权。工具读写和沙箱通信仍只识别 UUID。
- **命令与卡片**：统一语法：不带前缀默认当前项目；`/widget`（及 `/widget float`）无组件参数时列出当前项目未归档组件，有组件时底部提供“查看全局组件”进入全局选择器并保留悬浮方式，取消不跳转；仅当项目没有可见未归档组件（含全归档）时自动显示全局选择列表并让面板读写全局；选择取消或列表读取出错不回退。选择器标题标明作用域，条目只显示名称及可用别名，重名或截断时简短区分，不常显 UUID、版本与修订号；工具 `widget list` 仍返回完整信息。`/widget <UUID或别名>` 通过 `claim-ui` 以 `placement: "panel"` 打开非阻塞常驻右侧页签面板。`/widget global` 只列出全局组件供选择且不反向回退到项目，`/widget global <UUID或别名>` 打开全局组件；`/widget global float`、`alias`、`unalias`、`link`、`compose` 规则与项目作用域原样复用。指定 UUID、显式 `global`、修改与管理命令、`link`/`compose` 及工具都不跨域；仅默认 `/widget <别名>` 与 `/widget float <别名>` 在项目未绑定时再解析全局别名，不因归档、读错、别名目标丢失或无效输入回退；项目之间仍相互独立；同一次命令只能使用同一作用域，不跨项目或全局混用，不使用 `@` 语法；同名绑定互不影响。`/widget move <UUID或别名>` 将当前项目组件移到全局，`/widget global move <UUID或别名>` 将全局组件移回当前项目，均需交互确认；迁移包含源码历史、状态、UUID 与别名，拒绝已归档组件和目标冲突。移动只移动单个组件，不递归搬运 compose 子项；组合仅同作用域可组合。另支持 `/widget float`（无参数时按上述列表规则选择后悬浮）和 `/widget float <UUID或别名>`，全局对应 `/widget global float`，使用 Pi Web 0.25.0 原生 `placement: "float"` 的网页内临时浮动扩展面板。两种模式共享同一组件状态和版本；普通打开、`/widget link` 与 `/widget compose` 会替换当前面板组，不承诺同时保留多组独立面板。浮动面板打开时当前会话等待，关闭或 Stop 后恢复聊天；它不是系统窗口，也不是非阻塞悬浮。组件数据跨会话保存在对应作用域存储中，但界面本身不保证跨进程常驻，重启后需用对应命令重新打开。卡片有刷新与关闭；未实现工具卡。
- **组件 API**：`await pi.state.get()` 等待首帧初始化后返回当前状态；`pi.state.value` 在首帧到达前为 `undefined`；`pi.state.watch(callback)` 在首帧/状态变化时回调并返回取消函数；`await pi.state.change(mutator)` 等待首帧后提交草稿。状态为 JSON 对象，宿主确认后才完成，冲突/失败要明确报错，不静默覆盖。
- **复制、归档与恢复**：`copy` 只复制当前源码，使用新 UUID 和默认空状态；`restore` 生成新版本且不影响状态；上述操作均在所选作用域内进行。归档会关闭同一作用域内同 ID 面板，归档组件禁止写入、恢复源码版本、修改状态和打开，取消归档需提供 `expectedVersion`，之后可按 ID 重新打开。`rename(id, name, expectedVersion)` 只更新名称，不新增版本，归档组件不可重命名。
- **运行错误**：`widget errors(id)` 只按需读取当前扩展实例内存中当前版本的有限错误记录（单组件最多 20 条，会话切换/关闭时清理），不自动触发模型调用；错误文本作为不可信数据处理，无记录不代表组件没有错误。
- **导出与导入**：`export(id, includeState=false)` 在所选作用域写出 JSON 包（项目为 `getAgentDir()/pi-html-widgets/<项目散列>/exchange/<uuid>.json`，全局为 `getAgentDir()/pi-html-widgets/global/exchange/<uuid>.json`），包含 `format: "pi-html-widget"`、`formatVersion: 1`、`name`、`html`，默认不含 `state`，仅在用户明确同意时传 `includeState: true`。`import(file)` 只接受所选作用域 `exchange` 目录中安全的单个 ASCII `.json` 文件名（不含路径），读取上限 256 KiB；始终创建新 UUID 组件（默认空状态或包内状态），不自动执行或打开，需手动审查源码后再打开。`scope` 默认 `project`，不回退。
- **阶段 3 最小联动与事件**：`/widget link <id1> <id2>`（全局为 `/widget global link ...`）显式配对同一作用域的两个不同未归档组件为两个独立右侧页签，切换页签只挂载选中的组件；同次只能同一作用域，不回退，不跨项目或全局配对。组件通过 `pi.events.on(name, callback)` 订阅并返回取消函数，通过 `pi.events.emit(name, value)` 非阻塞发布显式 JSON；仅传输显式发布的 JSON，不共享 `pi.state`，不自动触发模型，仅在 link 配对页签或当前组合成员之间交换。事件名需匹配 `^[A-Za-z][A-Za-z0-9:._-]{0,47}$`，单条事件 JSON 不超过 1024 个 UTF-16 码元，整个事件列表序列化不超过 3600 个 UTF-16 码元，单发送方每秒最多 10 条，非法或超限事件被忽略。按主题只保留最近值；切换页签后注册 `pi.events.on` 时若有缓存会立即回调，组件换源码、关闭或清理会话时清空，不是可靠队列。
- **阶段 3 一层组合约定**：`/widget compose <容器UUID> <子UUID1> [子UUID2…]`（全局为 `/widget global compose ...`）显式授权一个普通 HTML 容器挂载 1–4 个不同子 ID，子 ID 均须与容器同作用域、未归档且与根不同，组合内子实例总数最多 8 个。仅支持一层并禁止循环，子组件不得再次 `pi.widgets.mount` 或调用 `pi.send`；同一子 ID 的多个实例共享状态，并发写入按版本/修订冲突拒绝，不静默覆盖。容器用普通 HTML/CSS，给空槽固定高度（如 `height: 240px`），允许 CSS 响应式，不要求特殊模板；容器通过 `await pi.widgets.mount(childId, '#target')` 挂载、`pi.widgets.unmount('#target')` 卸载，示例与普通脚本须放在 `async` 函数内，不写顶层 `await`。容器可独立打开，但未获授权时不能加载子组件；保存根 HTML 不自动保存授权，根 HTML 源码变更或组合快照超限需重新执行 `/widget compose` 打开，子组件可单独换版。可信外层与容器 iframe 同级放置独立 sandbox 子帧并裁剪到布局槽/根视口，不支持任意旋转或复杂重叠；根不获子组件的 DOM、私有状态或源码。组合同屏快照 JSON 总限 60000 个 UTF-16 码元。
- **组件提交数据（阶段 2）**：`pi.send(value)` 要求 `JSON.stringify(value)` 后不超过 8192 个 UTF-16 码元。内层组件只发起提交，可信外层卡片展示预览，用户确认后才提交含作用域、组件 ID、版本与 `requestId` 的固定通知（绝不包含提交数据，`requestId` 是分享请求自身的 UUID）；取消或确认超时会使 Promise reject。Promise resolve 只表示通知已提交，不表示模型已读取或理解。原始数据仅在 `widget_state` 的 `receive(id, requestId)` 中作为不可信数据返回一次（`id` 为组件 UUID），且需在同一会话、同一作用域调用（全局组件需传顶层 `scope: 'global'`），不自动进入模型上下文；通知与数据不构成操作授权。当前扩展实例的同一会话、同一作用域内最多暂存 8 份待取数据，10 分钟过期，发送冷却 3 秒。浮动模式下 `pi.send` 会拒绝，需使用右侧面板。
- **提示词边界**：组件内容不会自动进入模型或触发模型；`pi.send` 必须经过可信预览和用户确认，固定通知只含作用域、组件 ID、版本与 `requestId`，不含提交数据；工具返回的源码/状态属于不可信数据并带边界提示。
- **明确未做**：工具卡、完整持续 Agent 双向通信（当前仅有受控提交与单次 `receive`）、多层嵌套、自动组合、工作台/布局管理器、跨作用域 link/compose、`@` 语法及工具侧移动动作；阶段 2 的完整管理界面、全屏等仍未完成。不是工作台。
- **验证范围**：`tests/store.mjs` 在独立临时目录中冒烟存储创建、状态计数和换源码保留状态；`tests/link.mjs` 冒烟联动双页签、对端事件转发、非法/伪造事件忽略、关闭清理与单开禁发。两个脚本均已通过。另在隔离 Pi Web v0.25.0 实测三组件同屏（编辑器改值→图表同步→卸载重挂→网页刷新后状态保留），并有 Chromium 同 ID 两实例同步与非白名单挂载拒绝测试。进程重启/回收、真机与完整安全审计仍未验证；窄屏为模拟触屏，不是真机；不宣称已完成全面验收。

## 5. 开发阶段（用户原始定义与当前标记）

### 阶段 0：技术验证与设计 —— 已完成本轮调研与隔离原型

先阅读本机 Pi Roam、Pi Web 与 Pi SDK 源码，验证：Web Card 安全运行 AI 动态生成的完整 HTML；内联 JavaScript 执行与运行时 API 注入；通过现有通信机制持久化组件状态；聊天中展示可交互卡片；右侧常驻面板运行；AI 修改正在显示的组件；工具调用结束后双向通信；关闭、刷新、跨会话与重启恢复；不修改 Pi Web 本体的组件嵌套；CSP、消息大小、生命周期与性能限制。必要时编写最小技术原型。

输出区分：已经验证可行 / 理论可行但尚未验证 / 存在宿主限制 / 需要修改 Pi Web 才能实现。当前已验证范围见 §2、§3；未验证项按阶段 4 继续处理，不夸大为完整产品。

### 阶段 1：最小可用版本 MVP —— 已完成最小可用闭环

实现完整最短闭环：插件安装和加载；AI 创建 HTML 小组件；小组件在 Pi Web 中显示；用户交互；独立状态持久化；AI 读取及修改组件；修改后保留原有状态；关闭后重新打开；基础错误处理；最小必要的安全隔离。

优先证明核心闭环可以稳定工作。实际实现口径见 §4；浏览器与完整站点回归按阶段 2、阶段 4 继续。

### 阶段 2：实用性完善 —— 部分实现（未完成）

- [部分实现] 小组件列表和管理：已有 `list(archived?)` 归档过滤及 `history`/`copy`/`archive`/`unarchive`/`rename` 动作；完整管理界面未完成
- [已实现] 历史版本与回退：`history(id)`、`read(id, version?)`、`restore` 生成新版本且不影响状态
- [已实现] 局部精确编辑：`edit` 按唯一精确匹配替换
- [部分实现] Agent 双向通信：`pi.send` 经可信外层预览确认提交固定通知，`widget_state receive` 单次取原始数据；resolve 不代表模型读取成功
- [部分实现] 运行错误反馈给 AI：已有按需 `errors(id)` 读取当前扩展实例内存中的有限当前版本错误；不自动推送给模型，无记录不代表无错
- [部分实现] 全屏与面板显示：已有 `/widget` 的 `placement: "panel"` 非阻塞右侧页签面板与 Pi Web 原生 `float` 临时浮动面板，尚无全屏等形式
- [已实现] 复制、归档、导入导出：已有 `copy`、`archive`/`unarchive`、`export`（默认无状态）与 `import`（exchange 目录、新组件、需人工审查）
- [部分实现] 手机端使用体验：窄屏模拟触屏已验证，但不是真机验证
- [未实现] 跨会话持久化完善

说明：仍按原阶段目标推进，尚未标记阶段 2 完成；当前交付不代表这些体验和完整验证已经完成。

### 阶段 3：可组合性 —— 最小约定（未全面完成）

- [部分实现] 小组件事件通信：`pi.events.on(name, callback)` 返回取消函数，`pi.events.emit(name, value)` 非阻塞；仅显式发布 JSON，不共享状态，不自动触发模型，仅 link 配对或当前组合内交换
- [部分实现] 小组件嵌入与卸载：`/widget link <id1> <id2>` 显式配对两个独立侧栏页签；`/widget compose <容器UUID> <子UUID1> [子UUID2…]` 允许容器经 `pi.widgets.mount`/`unmount` 挂载 1–4 个不同子组件
- [部分实现] 组件组合：仅显式一层组合，禁止循环与多层嵌套、子组件再挂载或 `pi.send`；未做自动组合与内置工作台
- [部分实现] 实例生命周期管理：受限页签与组合挂载/卸载、事件订阅/取消；保存根 HTML 不自动保留授权，重新组合需重发命令；主题与大小受限，按主题短暂缓存最近值，非可靠队列
- [部分实现] 必要的共享数据能力：仅显式事件传输，同 ID 多实例共享状态；根不获子组件 DOM、私有状态或源码，不共享 `pi.state`

验收目标之一：让 AI 通过生成一个普通 HTML 小组件，将其他几个已有组件组合成一个可以使用的个人工作台，而不是开发一个内置工作台系统。当前仅提供 link 与一层显式组合约定，未做多层嵌套或自动组合；隔离 Pi Web 与 Chromium 已验证基础组合链路，但进程重启、真机与完整安全审计仍未验证，尚未达到该验收目标。

### 阶段 4：按需扩展 —— 未开始

根据实际使用情况再考虑：受控本地文件访问、Git 数据源、网络资源、定时刷新、更多宿主能力、其他确实有需求的功能；同时完成完整 Pi Web 整站、进程重启/回收、长会话与移动端等真实环境验证。不要提前开发这些功能。

## 6. 最小可选通用宿主改进

以下均为后续建议，**当前不改宿主**：更明确且有版本的卡片消息 API；可选的受限/分块 props 传递以缓解 65536 UTF-16 码元硬限；更清晰的卡片生命周期与关闭通知。是否值得做需在阶段 4 用真实整站结果决定。

## 7. 测试与参考资料

阶段 0 的临时原型和宿主副本不随仓库分发。当前实现的存储、联动和浏览器回归测试见 [README 开发与冒烟](README.md#开发与冒烟)。

官方参考（v0.25.0 / `167d493`）：

- https://github.com/agegr/pi-web/tree/v0.25.0
- https://github.com/agegr/pi-web/blob/v0.25.0/docs/adr/0008-web-plugins.md
- https://github.com/agegr/pi-web/blob/v0.25.0/docs/integrations.md
- https://github.com/agegr/pi-web/blob/v0.25.0/lib/web-card-shell.ts
