# RSPi 全局架构设计

> 轻量化通用遥感 Agent 系统。基座：`@earendil-works/pi-coding-agent` **1.6.1**（2026-11-25 核实为 npm 最新版）。
> 能力来源：Pi 原生能力 + RSPi 扩展（Pi Extension）+ 可选外部 MCP 服务（核心能力完全本地运行，不依赖任何外部 MCP）。
>
> v2 变更来源：[architecture-review.md](./archive/architecture-review.md) 评审意见（取舍见附录 A）+ 对 Pi 源码的进一步核实。
> v3 变更：交互界面由终端 TUI 改为 **Web 界面**（变更清单见附录 B）；2026-12 进一步精简为去外部 MCP 依赖的轻量化通用遥感 Agent（移除传输适配器、重型计算层预留、前端资产面板与 `/todos`，并以内置 `SYSTEM.md` 直接替换 Pi 默认系统提示词），同时将任务规划重构为「Plan Mode + 轻量 Checklist」双轨解耦架构（移除重型 DAG 计划状态机与右侧计划页签）。

---

## 1. 设计原则

1. **薄壳 + 扩展**：`rspi` 只是 Pi `main()` 的一层薄封装，所有 RSPi 能力以 Pi Extension（inline extension factory）实现。Pi 原生已有的能力一律直接复用，内置 `SYSTEM.md` 直接替换 Pi 默认编程助手系统提示词（用户自定义优先）。
2. **本地独立、可选 MCP 扩展**：核心遥感数据勘查、轻量指数计算、矢量分析、视觉核验与报告交付完全在本地运行，不依赖任何外部 MCP 服务；保留 Pi 原生 MCP 连接能力供按需接入外部工具，核心代码不绑定任何特定服务或传输协议。
3. **内部资产账本治理**：输入数据、中间结果与本地产物登记在后端与扩展内部维护的地理资产账本（SQLite WAL）中，供模型通过稳定的 `assetId` 或工作区路径准确引用数据并执行 `display_only` 守卫，不在前端暴露资产面板或资产感知。
4. **先勘查、后规划**：先对数据做只读勘查并登记资产，在规划模式下基于核实过的属性澄清关键决策并形成完备分析方案。
5. **视觉核验闭环**：快速浏览整景（Look）→ 局部放大（Zoom）→ 叠加结果核验（Overlay），坐标映射可逆；同时控制图像在上下文中的占用。
6. **证据可追溯**：每个任务有独立产物目录，导出 manifest，报告中的每条结论都标注证据状态。
7. **模块完备、克制精简**：围绕轻量化通用遥感分析聚焦核心模块，不保留无实现的重型计算层或冗余传输协议。
8. **Web 优先、本地优先**：用户通过浏览器操作（对话 + 地图 + 文件 + 报告，规划方案与执行清单内联于对话区），服务运行在用户本机。Pi 的 RPC 协议是 Web 后端与 Agent 之间唯一的通信方式，扩展不依赖任何终端界面能力。
9. **锁定上游版本**：Pi 几乎每周发版且会有破坏性变更，依赖锁定到精确版本，升级需人工评估。

---

## 2. 决策速览

| 维度       | 决策                                                                                                                                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 运行位置   | 本地运行 Agent 与 Web 工作台，核心计算基于纯 TS 遥感工具与本机环境；可选连接外部 MCP 服务（HTTP / Stdio）                                                                                                                              |
| 交互形态   | **Web 界面**：`rspi web` 启动本地服务并自动打开浏览器（默认只监听 127.0.0.1，可配置为局域网访问 + token）；保留 `rspi` 命令行（rpc/json/print 模式作为底层，Pi 自带的 TUI 只留作调试）                                                 |
| 前端       | React + Vite + TS + Tailwind + Zustand（遵循 [DESIGN.md](../DESIGN.md)，Geist 字体 + Reicon 图标）；地图用 OpenLayers（GeoTIFF 统一经后端 `/views` 按路径渲染概览与窗口 PNG、GeoJSON 矢量图层、proj4 离线投影；默认无底图，支持在线地图 Esri 影像/OSM 与天地图影像/矢量切换） |
| Web 后端   | Hono + @hono/node-server；每个会话由 `RpcClient` 启动一个 `rspi --mode rpc` 子进程；前后端之间每会话一条 WebSocket，其余走 REST                                                                                                        |
| 断线策略   | 关闭标签页任务照常运行，待审批请求一直保留；重连后用游标恢复界面；只有空闲超时的会话才回收子进程                                                                                                                                       |
| 用户范围   | 单用户 / 小团队，不做账号体系                                                                                                                                                                                                          |
| LLM        | 支持 Pi 内置预设厂商（目录内模型的视觉输入 `input` 与深度推理 `reasoning` 自动读取，禁止同 ID 覆盖，可附加目录外模型）与自定义 OpenAI 兼容服务（支持手动配置能力）；按角色配置模型（`roles.vision`/`compaction`/`title`）                |
| 视觉       | 模型具备视觉能力（`input` 含 `"image"`）时，视图以图像块送入模型；纯文本模型自动降级，并可由 `roles.vision` 生成文字描述                                                                                                               |
| MCP        | 可选扩展能力；Pi 原生 MCP（支持 HTTP / Stdio、`exposure: "deferred"` + `tool_search`、原生 `read_mcp_resource`）；核心工作流不依赖 MCP，不含传输适配器；v1 **不支持** MCP prompts                                                    |
| 资产账本   | **内部地理资产账本**（SQLite WAL `v3`，不含 `remote_refs`/`transfer_usage`），伴随文件自动发现与复合哈希缓存；仅由 Agent 与扩展内部使用，前端无资产面板与 `@assetId` 附件协议；`display_only` 资产禁入定量工具                        |
| 本地工具   | 纯 TS 只读勘查、轻量统计、窗口级遥感指数、坐标转换、带 CRS 守卫的矢量工具与视图渲染；不设重型计算层或 `ComputeBackend`                                                                                                                 |
| 视觉核验   | `geo_view`：整景概览 / 按窗口或 bbox 放大 / 叠加 GeoJSON 或掩膜；四种拉伸方式；图像上下文预算（只保留最近 N 张原图）                                                                                                                   |
| 记忆       | 短期用 Pi 会话树；长期用 Markdown 记忆 + memory 工具；会话历史用 SQLite FTS5 全文检索                                                                                                                                                  |
| 上下文     | Pi 默认自动压缩 + 关键状态放在 system prompt sections 中 + 图像预算                                                                                                                                                                    |
| 规划       | **双轨解耦模式**（`default` / `plan` 协作模式，经 `rspi-mode` 持久化）：Plan Mode 采用纯 Prompt 软约束引导只读勘查，经 `request_user_input` 结构化澄清并输出 `<proposed_plan>` 非阻塞方案卡片；Default 执行期通过 `update_plan` 维护扁平进度清单（`rspi-checklist`），两者与轻量任务目录容器 `outputs/<task-id>/` 完全解耦 |
| 子智能体   | 子进程模式（`rspi --mode json -p` / 预热 Worker 池）；在 `agents/*.md` 定义角色；`dispatch` 与规划解耦，直接自由并行派遣独立子任务（1–8 个任务、最多 4 个并发、深度 1）；子智能体继承角色中立的 `SYSTEM.md` 并通过 `--append-system-prompt` 追加角色指令                     |
| 审批       | 先按配置规则判定，没有命中再参考 MCP 注解；bash 默认需确认，白名单会拦截 Shell 元字符；`/yolo` 全部放行；子进程中的 ask 一律按 deny 处理；配置严格校验（无 `uploadConfirmBytes`）                                                      |
| 提示词     | **直接替换** Pi 默认系统提示词：随 CLI 分发内置 `SYSTEM.md`，未检测到用户自定义 `~/.rspi/SYSTEM.md`（或 `--system-prompt` / `.pi/SYSTEM.md`）时写入 `customPrompt`；`rspi init` 不复制提示词；保留 `appendSystemPrompt` 供子智能体与项目追加；项目上下文用 `AGENTS.md` |
| Skills     | 不内置任何 skill，使用 Pi 原生加载机制（将来用于承载行业 SOP）                                                                                                                                                                         |
| 目录       | 全局 `~/.rspi/`；项目 `.pi/`；产物放在工作区根目录 `outputs/<task-id>/`                                                                                                                                                                |
| 可观测     | Pi 会话 JSONL；子智能体用量计入父会话；`manifest.json` 中记录任务级轻量指标字段（模型、token）                                                                                                                                      |
| 工程       | TypeScript + Node 24 LTS + pnpm monorepo + vitest + tsup                                                                                                                                                                               |

---

## 3. 总体架构

```mermaid
flowchart TB
  subgraph BROWSER["浏览器（packages/web）"]
    WEB["React 工作台<br/>对话 / 地图 / 文件 / 报告 / 设置"]
  end

  subgraph SRV["rspi web 后端（packages/server, Hono）"]
    API["REST API（项目 / 会话 / 任务 / 文件 / 视图 / 设置）"]
    WS["WebSocket 网关"]
    SM["会话管理器<br/>RpcClient 进程池 / 事件缓冲 / TTL"]
    VIEWS["文件服务 / 按路径栅格视图渲染与缓存"]
  end

  subgraph UI["Agent 进程入口（rspi CLI）"]
    RPC["--mode rpc（每会话一个）"]
    PJ["--mode json -p（子智能体）"]
  end

  subgraph PI["Pi 运行时 1.6.1（原生，不改动）"]
    SYS["SYSTEM.md（用户自定义优先，否则内置；直接替换默认提示词）"]
    LOOP["Agent 循环 / 会话树 / 自动压缩"]
    RES["Skills / AGENTS.md / prompts"]
    MCPN["原生 MCP（可选）+ tool_search + read_mcp_resource"]
    BT["内置工具 read/bash/edit/write/grep/find/ls"]
    MODELS["pi-ai 多模型与内置目录"]
  end

  subgraph EXT["RSPi 扩展层（按加载顺序）"]
    PERM["1 permission 审批"]
    ASSET["2 assets 内部资产账本与守卫"]
    GEO["3 geo 本地遥感工具 + 视觉"]
    PLAN["4 plan 双轨协作规划与清单"]
    SUB["5 subagent 子智能体"]
    MEM["6 memory 记忆"]
    RPT["7 report 交付"]
    CTX["8 context 图像预算"]
    PROMPT["9 prompt SYSTEM.md 替换 + 动态 sections"]
  end

  subgraph STORE["本地状态"]
    DB[("index.db（WAL）<br/>内部资产账本 / 任务 / FTS5")]
    OUT[["outputs/<task-id>/"]]
  end

  MCPEXT["可选外部 MCP 服务（按需连接）"]

  WEB <-- "REST / WebSocket" --> API & WS
  WS --- SM
  SM -- "RpcClient：命令 / 事件 / 扩展 UI 子协议" --> RPC
  API --> VIEWS
  API -- "只读查询（任务 / 缓存哈希）" --> DB
  UI --> LOOP
  SYS --> LOOP
  LOOP --> RES & MCPN & BT & MODELS
  EXT -. "pi.on / registerTool / registerCommand" .-> LOOP
  MCPN -. "可选连接" .-> MCPEXT
  ASSET & GEO & SUB & MEM & RPT --> DB
  RPT --> OUT
  SUB -- "spawn rspi --mode json -p" --> LOOP
```

**分层职责**

| 层             | 职责                                                             | v1                         |
| -------------- | ---------------------------------------------------------------- | -------------------------- |
| Web 前端       | 人机交互、内联方案与执行清单、地图可视化（3 个工作面板页签，无前端资产感知） | 自研（React + OpenLayers） |
| Web 后端       | 会话进程管理、协议桥接、文件与按路径视图服务、设置读写           | 自研（Hono）               |
| Agent 进程入口 | rpc（Web 会话）、json/print（子智能体、脚本）                    | Pi 原生 `main()`           |
| Pi 运行时      | Agent 循环、会话、压缩、模型目录、可选原生 MCP、Skills           | 原生                       |
| RSPi 扩展层    | 内部资产账本、本地遥感与视觉核验、规划、子智能体、记忆、审批、交付、系统提示词替换 | 9 个 inline extension      |
| 本地状态       | 内部账本、视图缓存、FTS 索引、任务产物                           | SQLite（WAL）+ 文件系统    |

---

## 4. 仓库结构

```
rspi/
├── package.json                 # pnpm workspace 根；engines.node >= 24
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── packages/
│   ├── cli/
│   │   └── src/
│   │       ├── bin.ts           # 设置环境变量 → 迁移遗留提示词 → 分发 init/web/doctor → 调用 Pi main()
│   │       ├── extensions.ts    # 按顺序组装 inline extensions
│   │       ├── init.ts          # 生成 ~/.rspi 骨架（不复制提示词）与 migrateLegacyPrompt()
│   │       ├── web.ts           # rspi web 参数解析、服务启动与浏览器打开
│   │       └── doctor.ts        # 检查 Node、rspi.json 严格配置、遗留提示词、SQLite FTS5、Pi RPC 探针与可选 MCP 状态
│   ├── server/                  # rspi web 后端（Hono + @hono/node-server + ws）
│   │   └── src/
│   │       ├── app.ts           # 路由组装、CRS 接口、静态资源（web 构建产物）与优雅关闭
│   │       ├── security.ts      # token/cookie 鉴权、本地 Host/同源校验与路径安全拦截
│   │       ├── sessions/        # 会话管理器：RpcClient 进程池、事件缓冲、游标恢复、首句自动命名（auto-title）、对话生命周期与 TTL 回收
│   │       ├── ws/              # 每会话 WebSocket 网关：事件/历史/工作区变更下行、命令和 UI 响应上行
│   │       ├── routes/          # projects / sessions / catalog（含 session-meta.json 归档）/ ledger（任务与按路径视图）/ settings（model-providers、pi-mcp、agents、skills、tools、map、permissions）
│   │       ├── files/           # 文件服务（支持 HTTP Range）、路径白名单、上传落盘（支持自动重命名）、inputs/ 删除与项目记忆文件
│   │       └── views/           # node:worker_threads 按文件路径栅格视图渲染与缓存
│   ├── web/                     # 前端（React + Vite + Tailwind + Zustand + OpenLayers + Geist + Reicon）
│   │   └── src/
│   │       ├── app/             # 可拖拽/折叠三栏布局、会话侧栏、对话主区（含可折叠进度清单条）、工作区面板（3 页签：地图/文件/报告）、偏好设置弹窗与 Toast
│   │       ├── stores/          # session / chat / plan（轻量任务报告 + 会话清单与方案态） / map / ui-requests / layout / workspace
│   │       ├── protocol/        # REST 客户端、自动重连 WS 客户端、事件路由
│   │       ├── chat/            # 消息流（含流式 <proposed_plan> 方案卡片）、工具卡片注册表（含 update_plan 卡片）、可折叠进度清单条、输入框（+ 菜单、/ 斜杠命令面板、模型/思考强度、规划模式与权限切换器、Shift+Tab）
│   │       ├── components/      # Reicon 图标包装、Markdown 渲染、分组工具选择器（tool-picker）、基础 UI 控件（含带安全三角区的多级级联菜单 menu-sub）
│   │       ├── map/             # OpenLayers 全画幅图层管理、按路径概览/窗口栅格与矢量图层、在线/天地图底图与投影注册
│   │       ├── panels/          # files / report / settings（model&agent / connectors&skills / map / permissions / memory）
│   │       └── dialogs/         # 非阻塞内联审批卡片、多题结构化澄清问答卡片（UserInputCard）与回退弹窗
│   ├── protocol/                # 前后端共享的 TS 类型：WS 消息、REST DTO、rspi-* 条目结构
│   ├── core/                    # 不依赖 Pi UI 的共享基础设施
│   │   └── src/
│   │       ├── config.ts        # rspi.json 加载、合并与 TypeBox 严格校验（additionalProperties: false）
│   │       ├── paths.ts         # 全局/项目/任务路径
│   │       ├── db/              # node:sqlite 连接（WAL + busy_timeout）、v3 迁移、各表 DAO
│   │       ├── registry/        # GeoAsset 内部账本、伴随文件发现与复合哈希缓存（files.ts）、登记与查询
│   │       ├── task-store.ts    # 轻量任务目录容器（SQLite tasks 表 + rspi-task 条目，无重型计划状态机）
│   │       ├── tool-catalog.ts  # 静态工具目录单一事实来源（供后端工具列表与 CLI 审计共享）
│   │       ├── subagent-roles.ts # 子智能体角色 Markdown 解析、校验与安全 YAML 序列化
│   │       └── policy.ts        # 审批规则匹配、bash 解析、会话级协作模式与权限模式存取
│   ├── extensions/              # 每个目录导出一个 ExtensionFactory
│   │   ├── permission/
│   │   ├── assets/
│   │   ├── plan/
│   │   ├── subagent/
│   │   ├── memory/
│   │   ├── report/
│   │   ├── context/
│   │   └── prompt/
│   └── geo/                     # 本地遥感工具库（纯 TS）+ 注册这些工具的扩展
│       └── src/
│           ├── raster/          # geotiff.js：元数据、窗口读取、概览层、统计、窗口级指数
│           ├── vector/          # 带 CRS 守卫的矢量量算、空间关系、IO
│           ├── crs/             # proj4 + EPSG 定义、坐标框架
│           ├── view/            # 视图渲染：拉伸、合成、叠加、可逆映射、PNG 编码
│           └── extension.ts
├── resources/                   # 内置系统提示词与 rspi init 模板
│   ├── SYSTEM.md                # 内置角色中立系统提示词（随 CLI 构建复制到 dist/，rspi init 不复制）
│   ├── agents/                  # data-inspector / rs-analyst / reporter
│   └── settings.json / models.json / mcp.json / rspi.json
├── DESIGN.md                    # 前端界面设计规范（眠海 / Sleeping Sea）
└── docs/
```

---

## 5. 运行时目录布局

```
~/.rspi/                         # Pi agentDir（通过 PI_CODING_AGENT_DIR 指定）
├── settings.json                # Pi 设置：sessionDir、defaultTools、compaction 等
├── models.json / mcp.json       # 模型提供方覆盖/自定义模型 / 可选 MCP 服务器
├── auth.json / mcp-auth.json    # 凭据（由 Pi 管理）
├── SYSTEM.md（可选） / AGENTS.md # SYSTEM.md 仅在用户自定义系统提示词时存在
├── rspi.json                    # RSPi 专有配置（严格校验）
├── projects.json / session-meta.json  # Web 登记项目与非侵入式会话归档状态
├── agents/*.md  skills/  prompts/
└── memory/{user,lessons}.md

<workspace>/
├── AGENTS.md
├── .pi/
│   ├── settings.json / mcp.json / rspi.json / skills/ / prompts/ / agents/   # 项目覆盖（需项目信任）
│   ├── sessions/                # 会话 JSONL
│   └── rspi/
│       ├── memory/{project,datasets,lessons}.md
│       ├── views-cache/         # 按路径与文件版本缓存的栅格视图 PNG
│       └── index.db             # 内部资产账本 / 哈希缓存 / FTS / 任务索引（user_version=3）
└── outputs/<task-id>/           # 轻量任务产物目录容器（例：t-a1b2c3d4e5f6）
    ├── manifest.json            # 任务结束或报告写入时从账本导出
    ├── report.md
    ├── artifacts/               # 任务产物
    ├── views/                   # geo_view 生成的 PNG 和对应的映射 JSON
    └── steps/step-<n>/          # 子智能体独立工作目录（由 dispatch 递增分配）
```

> [!NOTE]
> Pi 的项目配置目录名 `.pi` 是写死的（`CONFIG_DIR_NAME` 读取的是 Pi 自身的 `piConfig`），因此 RSPi 的项目数据放在 `.pi/rspi/` 下。

---

## 6. 模块设计

### M0 · CLI 启动器（`packages/cli`）

```ts
// bin.ts（示意）
process.env.PI_CODING_AGENT_DIR ??= join(homedir(), ".rspi");
await migrateLegacyPrompt(process.env.PI_CODING_AGENT_DIR); // 清理空或未修改的遗留 APPEND_SYSTEM.md
const [sub, ...rest] = process.argv.slice(2);
if (sub === "init")        await runInit(rest);
else if (sub === "web")    await runWeb(rest);     // packages/server
else if (sub === "doctor") await runDoctor(rest);
else {
  const { main } = await import("@earendil-works/pi-coding-agent");
  // 已核实签名：main(args: string[], options?: { extensionFactories?: InlineExtension[] })
  await main(process.argv.slice(2), { extensionFactories: buildExtensions() });
}
```

- 自动获得 Pi 原生的全部能力：`--mode rpc|json`、`-p`、会话与分支、斜杠命令（`/compact`、`/model` 等，Web 端通过 `prompt` 命令发送）、`rspi mcp list|add`。Pi 自带的交互式 TUI 仍然可以运行，但只用于调试，**不做任何 TUI 专属开发**；扩展只使用 RPC 模式下可用的 UI 能力（`select/confirm/input/editor/notify/setStatus`）。
- `rspi web [--host 127.0.0.1] [--port 8765] [--no-open] [--token TOKEN] [--data-root DIR ...] [--max-sessions 4] [--idle-ttl-ms 1800000]`：启动 Web 后端并自动打开浏览器；绑定非 `127.0.0.1` 地址时必须提供 `--token` 或 `RSPI_WEB_TOKEN`。
- `buildExtensions()` 返回 `{ name, factory }[]`。**加载顺序有语义**（见 §8）。
- 环境变量 `RSPI_SUBAGENT=1` 表示子进程模式：不注册 `dispatch`，审批改为无人值守。
- `rspi doctor` 检查：Node 版本（≥24）、`rspi.json` 严格配置校验（`loadConfig` 存在非法/遗留字段时输出 `FAIL` 并逐条列出）、遗留系统提示词检查（若存在用户修改过的 `~/.rspi/APPEND_SYSTEM.md` 输出 `SKIP` 提示）、`node:sqlite` 是否支持 FTS5（缺失时报告降级为 LIKE）、Pi RPC 探针（`get_state`、`entry_appended`、`get_entries` 回放与扩展 UI 通知），以及已启用可选 MCP 服务的状态（未启用任何服务时 `SKIP`）。

### M1 · 模型与角色路由

`~/.rspi/models.json` 存放用户提供方配置与覆盖：对 Pi 内置预设厂商，目录内模型的视觉输入（`input`）与深度推理（`reasoning`）由 Pi 模型目录自动提供，后端禁止以同 ID 覆盖目录模型（保存时自动清理历史同 ID 覆盖并保留用户附加的目录外模型）；自定义 OpenAI 兼容服务支持手动配置能力，并由远端发现接口按「已核实的原生字段（首期 OpenRouter）→ Pi 目录匹配 → 名称启发式」提供初始值。

| 角色                  | 生效方式                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 主智能体（规划/执行） | Pi `defaultModel` / `/model`                                                                                                                                                                       |
| 视觉核验              | `rspi.json → roles.vision`：主模型不支持图像时，`geo_view` 可调用该模型生成文字描述返回（v1 可选）                                                                                                |
| 子智能体角色          | 由 `agents/*.md` 的 `model:` 指定，未指定则继承父会话；以 `--model` 传给子进程                                                                                                                   |
| 压缩摘要              | `roles.compaction`：在 `session_before_compact` 中改用该模型（参照官方 custom-compaction 示例）；未配置则走 Pi 默认                                                                                |
| 会话标题              | Web 后端 `sessions/auto-title.ts` 在未命名会话的首条真实用户消息后，使用当前活动模型（回退全局默认模型）异步生成简短标题并写入 `session_info`；`rspi.json → roles.title` 预留为专用小模型配置位 |

### M2 · 可选 MCP 连接（Pi 原生）

核心能力完全本地运行，默认 `~/.rspi/mcp.json` 中 `mcpServers` 为空。需要扩展外部工具时，用户可按需配置 HTTP 或 Stdio MCP 服务：

```json
{
  "autoEnableCodemode": false,
  "mcpServers": {
    "my-mcp": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${MY_MCP_TOKEN}" },
      "exposure": "deferred",
      "toolExposure": {},
      "timeout": 600,
      "description": "Optional external MCP server"
    }
  }
}
```

- **工具发现**：`deferred` 工具不预先声明；`tool_search`（BM25）搜到后，Pi 在下一次请求中声明其 schema。高频工具可通过 `toolExposure` 设为 `direct`。
- **资源**：使用原生 `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource`。
- **长任务与大结果**：按服务器配置 `timeout`，progress 通知重置超时；Esc 中止时发送 cancel；**Pi 不会自动重试 tool call**，仅重试连接与资源读取。超过 20KB 的文本结果由原生截断中间部分，全文另存为临时文件。
- **边界**：RSPi 仅保留 Pi 原生 MCP 连接能力，不内置远程文件传输适配器，也不对任何特定 MCP 服务的路径格式或产物协议做硬编码假设。

### M3 · 内部地理资产账本（`core/registry` + `extensions/assets`）

资产账本仅在后端与扩展内部运行，供 Agent 与子智能体记录、检索与校验遥感数据属性，**不向前端暴露资产面板或 REST 资产接口**。

#### 3.1 GeoAsset 数据结构

```ts
interface GeoAsset {
  assetId: string;                       // 项目内稳定 ID：a1, a2, ...
  taskId?: string;
  localPath?: string;                    // 相对工作区
  companions?: string[];                 // 伴随文件
  compositeHash?: string;                // sha256(主文件 + 已排序的伴随文件)
  kind: "raster" | "vector" | "image" | "table" | "report" | "other";
  dataRole?: "quantitative" | "categorical" | "display_only" | "metadata";  // v1 不自动推断
  spatial?: {
    frame: "pixel" | "projected" | "geographic";
    crs: string | null;                  // EPSG:32650 / EPSG:4326 / null
    width?: number; height?: number;
    pixelSize?: [number, number];
    bboxWgs84?: [number, number, number, number];
    parentTransform?: { parentId: string; affine: number[] };  // 裁剪/视图回溯
  };
  spectral?: { bandCount: number; dtype: string; nodata?: number | null;
               validRatio?: number; bandSemantics?: string[] };  // bandSemantics v1 不自动推断
  producedBy?: { tool: string; toolCallId: string; stepId?: string; args?: unknown };
  notes?: string;
}
```

**SQLite 表**（`index.db`，`user_version = 3`，`journal_mode=WAL`，`busy_timeout=5000`）：`assets`、`asset_files`（每个文件的 realpath/size/mtime/sha256）、`hash_cache`、`tasks`（向后兼容保留 `plan_json` 列，新代码仅写 `status ∈ {running, done, failed}` 且 `plan_json = NULL`）、`sessions_fts`。旧版（`v1`/`v2`）升级至 `v3` 时自动删除历史 `remote_refs` 与 `transfer_usage` 表并保留既有资产与任务记录。

#### 3.2 资产的登记时机

| 时机     | 来源                                                                  |
| -------- | --------------------------------------------------------------------- |
| 勘查     | 对本地文件调用 `geo_inspect`，自动登记并补全 spatial/spectral 字段  |
| 本地生成 | geo 工具的输出（窗口指数、视图 PNG 等）登记为对应角色（视图为 `display_only`） |
| 手工     | `asset_annotate` 补充 `dataRole`、`bandSemantics`、`notes`    |

#### 3.3 资产工具

| 工具               | 说明                                     |
| ------------------ | ---------------------------------------- |
| `asset_list`     | 按任务、类型或关键词列出内部资产（精简格式） |
| `asset_info`     | 查看完整资产记录                         |
| `asset_annotate` | 补充语义字段（`dataRole`/`bandSemantics`/`notes`） |

**上下文注入**：`before_agent_start` 写入 `sections["rspi_assets"]`，优先注入当前活动任务关联的资产；若无活动任务（例如 Plan Mode 只读勘查期）或当前任务尚无关联资产，则回退注入项目最近勘查的资产摘要，一行一个，最多约 40 行，其余资产通过 `asset_list` 查询：

```
a1 raster  data/scene.tif  EPSG:32650 4b uint16 10980x10980 10m
a2 raster  outputs/t1/ndvi.tif  EPSG:32650 1b float32  (by geo_index)
```

#### 3.4 `display_only` 定量守卫

`extensions/assets` 的 `tool_call` 钩子仅负责 `display_only` 守卫：当调用定量分析工具（`geo_index`、`geo_band_stats` 或非查看类 `mcp__*` 工具）时，检查入参（跳过 `output*` / `out_*` / `dest*` 等输出类字段）是否引用了 `dataRole === "display_only"` 或由 `geo_view` 生成的视图 PNG，命中则拦截并提示改用原始定量影像。不再执行任何路径自动上传、句柄改写或 `tool_result` 远程下载。

#### 3.5 伴随文件与复合哈希（`packages/core/src/registry/files.ts`）

| 类别     | 随主文件关联登记                                                                                                                                                                                                |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 栅格     | `.aux.xml`、World File `.tfw/.tifw/.jgw/.pgw/.wld`、RPC `.rpc/.rpb/_rpc.txt`、外部掩膜 `.msk`、ENVI `.hdr`（同时支持无扩展名 ENVI 主文件自动发现 `.hdr`/`.aux.xml`/`.msk` 并归类为 `raster`） |
| 矢量     | Shapefile `.shx/.dbf/.prj/.cpg/.qix`                                                                                                                                                                          |
| 不纳入哈希 | `.ovr` 金字塔                                                                                                                                                                                                 |

- `compositeHash` = sha256（主文件哈希 + 按名称排序的伴随文件哈希）。任何一个伴随文件变化，缓存都会失效。
- 单个文件的哈希通过 `hash_cache(realpath, size, mtime) → sha256` 缓存，文件未变化时不重复计算。

### M4 · 本地遥感基础工具（`packages/geo`）

**定位**：纯 TS、零原生依赖，**只负责轻量本地遥感分析**（不设未实现的重型计算后端层）。依赖 `geotiff`、`proj4`（附 EPSG 定义）、`@turf/turf`、`pngjs`。

| 工具                   | 功能                                                                                                                        | 边界                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `geo_inspect`        | 尺寸、波段、dtype、CRS/坐标框架、地理变换、bbox（原生坐标 + WGS84）、nodata、有效像元比例、概览层级；**自动登记资产** | 只读；只支持 GeoTIFF/COG                                                                                                     |
| `geo_band_stats`     | 逐波段统计、分位数、直方图，考虑 nodata；支持窗口/AOI                                                                       | 大图优先在概览层上采样                                                                                                       |
| `geo_index`          | NDVI/NDWI/MNDWI/NDBI/EVI/SAVI，统计结果 + 阈值面积                                                                          | **只处理窗口或下采样后不超过约 16MP 的数据**；超出时提示“运算超过像元上限，请缩小窗口或指定 maxSize”。输出小尺寸 GeoTIFF，标记为中间结果 |
| `geo_coords`         | 坐标系转换；像素 ↔ 地图坐标；**视图像素 ↔ 原图像素 ↔ 地图坐标**（通过 `viewId`）                                 | —                                                                                                                           |
| `geo_vector_measure` | 面积、长度、质心、外包框                                                                                                    | 必须声明坐标框架（见下）                                                                                                     |
| `geo_vector_relate`  | 相交、包含、在内、距离、缓冲区                                                                                              | 不同文件各自声明坐标框架。第二输入可从账本读取或用 `otherFrame` 与 `otherCrs` 指定                                           |
| `geo_vector_io`      | GeoJSON 读取、过滤、属性汇总、写出                                                                                          | —                                                                                                                           |

**CRS 守卫**（所有矢量工具）：

| 坐标框架                    | 计算方式                                                                             | 输出单位                                                           |
| --------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `geographic`（EPSG:4326） | turf 大地测量                                                                        | m / m²                                                            |
| `projected(EPSG:x)`       | 在投影平面上计算（同时给出单位）；需要大地测量值时先用 proj4 转到 4326 再计算        | 投影单位（通常为 m）                                               |
| `pixel`                   | 欧氏平面计算                                                                         | px / px²；**仅当提供 `pixelSize` 或地理变换时**才换算为米 |
| 未声明                      | 先从资产账本中读取坐标框架；读取不到就**拒绝输出米制结果**，返回需要补充的信息 | —                                                                 |

### M5 · 视觉感知与核验（`packages/geo/view` + `extensions/context`）

**`geo_view` 工具**

```ts
{
  asset: string;                                   // assetId 或路径
  mode: "overview" | "window" | "bbox";
  window?: [x: number, y: number, w: number, h: number];  // 原图像素
  bbox?: [number, number, number, number]; bboxCrs?: string;
  bands?: number[];                                // 1 个或 3 个
  stretch?: "rgb_percentile" | "false_color" | "sar_db" | "categorical";
  overlays?: Array<{ asset: string; style?: { color?: string; opacity?: number; fill?: boolean } }>;
  maxSize?: number;                                // 输出长边，默认 1024
  grid?: boolean;                                  // 叠加坐标网格和刻度
}
```

- **Look**：`overview` 优先读取概览层或下采样数据，叠加网格，便于后续按格子定位。
- **Zoom**：`window` / `bbox` 读取原分辨率窗口。每张视图生成一个 `viewId`，把映射关系（视图像素 → 原图像素 → 地图坐标）写入 `views/<viewId>.json`，并作为 `parentTransform` 登记。模型在图上指出位置后，可以通过 `geo_coords { viewId }` 换算回原图坐标。
- **Overlay**：可以叠加矢量（检测框、多边形、路网）或掩膜/分类栅格，用于结果的视觉自检。叠加前按 CRS 自动转换坐标；没有 CRS 时按像素框架叠加。
- **拉伸方式**：
  - `rgb_percentile`：光学影像，2–98 百分位拉伸；
  - `false_color`：多光谱影像，指定三个波段；
  - `sar_db`：先换算为 10·log10，再按百分位拉伸；
  - `categorical`：调色板着色，并附图例。
- **输出**：PNG 登记为 `display_only` 资产（不允许当作定量数据使用）。主模型支持图像时返回 `{type:"image"}` 块；不支持时，如果配置了 `roles.vision` 就返回视觉模型生成的文字描述，否则只返回映射信息和路径。

**图像上下文预算**（`extensions/context`，`context` 钩子，只修改发给模型的副本，不改动会话记录）：

- 只保留最近 `imageBudget.keep`（默认 3）个含图像消息里的原图，更早的图像块替换为 `[图像已省略：views/v12.png（viewId v12）]`。
- 为了减少缓存失效，按批次淘汰：图像数超过 `keep + slack`（默认 slack=3）时，才一次性淘汰到只剩 `keep` 张。

### M6 · 任务与规划（`extensions/plan`）

**核心设计**：采用 **「Plan Mode（纯 Prompt 软约束 + `request_user_input` + `<proposed_plan>` 非阻塞卡片）+ 轻量 Checklist（`update_plan`）」双轨解耦模式**，彻底移除重型 DAG 计划状态机与只读权限硬拦截；`core/task-store.ts` 退化为纯轻量的后端任务产物目录容器（`TaskRecord { taskId, goal, status: "running" | "done" | "failed" }`，对应 `outputs/<task-id>/`），通过 `ensureTask`/`saveTask` 供 `geo`、`dispatch`、`report` 与 `manifest.json` 复用。子智能体（`RSPI_SUBAGENT=1`）不加载该扩展。

```mermaid
flowchart LR
  subgraph Mode["协作模式切换 (rspi-mode 持久化)"]
    M1["/plan 命令 / 输入区按钮 / Shift+Tab"] --> M2["SessionState.collaborationMode (default / plan)"]
  end

  subgraph PlanTrack["轨道 A · Plan Mode (纯 Prompt 软约束)"]
    P1["只读勘查 (geo_inspect / geo_view / read)"] --> P2["结构化澄清 (request_user_input 多题卡片)"]
    P2 --> P3["输出 <proposed_plan> Markdown 方案"]
    P3 --> P4["非阻塞方案卡片 (批准并实施 / 继续修改)"]
  end

  subgraph ExecTrack["轨道 B · Default 执行期"]
    E1["轻量进度清单 (update_plan -> rspi-checklist)"]
    E2["自由并行派遣 (dispatch) 与地理分析 (geo_*)"]
    E3["轻量任务目录容器 (outputs/<task-id>/ + report_write + manifest.json)"]
  end

  M2 -- "plan" --> PlanTrack
  P4 -- "批准并实施 (切 default + 发送实施指令)" --> ExecTrack
  M2 -- "default" --> ExecTrack
```

**双轨机制与边界**：

- 一个会话可以承载一个或多个任务。RSPi 不提供分支会话。运行中请求切换协作模式时，先等待当前运行结束，再切换模式并发送附带的任务内容。等待期间仍可中止当前运行或回答澄清问题。
- **协作模式与上下文注入**：`CollaborationMode = "default" | "plan"` 写入会话自定义条目 `rspi-mode` 持久化，并在 `session_start` 时自动恢复、同步状态栏与 `SessionState.collaborationMode`。`before_agent_start` 按当前模式将模板写入 `sections["rspi_collaboration_mode"]`（不受压缩影响）：
  - **Plan Mode（纯 Prompt 软约束）**：`extensions/permission` 不再因规划模式硬拦截写类工具，由开发者指令软约束模型仅调用只读勘查工具，并明确“只有系统切换模式才能退出 Plan Mode（口头催促不切出）”；按「只读勘查 → `request_user_input` 结构化澄清 → 独立成行 `<proposed_plan>...</proposed_plan>` 输出决策完备方案」三阶段引导。
  - **Default Mode（执行期）**：解除规划限制，引导对 3 步以上复杂任务使用 `update_plan` 维护扁平进度清单。
- **控制工具硬门控**：`extensions/plan` 在 `tool_call` 钩子与工具执行内做双保险硬门控——Plan Mode 禁止调用 `update_plan`，Default 模式（及子智能体）禁止调用 `request_user_input`。
- **方案提取与确认流**：扩展与 Web 共用 `splitProposedPlanBlocks`，识别跨文本块、独立成行的 `<proposed_plan>` / `</proposed_plan>`，忽略代码围栏内的标签。规划回合正常结束后，扩展将最后一条助手消息中的最后一份完整非空方案写入 `pi.appendEntry("rspi-proposed-plan", { text, messageEntryId })`。
  - **Web 端（`ctx.mode === "rpc"`）**：保持非阻塞，对话流实时流式渲染内联 `ProposedPlanCard`（底部提供「批准并实施」与「继续修改」：前者切回 `default` 并发送 `"请按上述方案开始实施。"`，后者收起操作栏并聚焦输入框）。
  - **TUI 调试模式（`ctx.mode === "tui"`）**：自动弹出 `ctx.ui.select("实施该方案？", ["批准并实施", "继续修改"])`，选前者即切回 `default` 并派发实施指令。
- **`request_user_input` 零侵入传输**：校验 1–3 题、ID 唯一、每题 2–4 个互斥选项 `{ label, description }`（推荐项置顶加 `(Recommended)`，自动置 `isOther: true`）。RPC 模式复用 Pi 原生 `ctx.ui.editor("需要确认方案细节", JSON.stringify({ kind: "rspi-user-input", questions }), { signal, blockedKind: "question" })` 透传给 Web 前端渲染多题内联问答卡片（`UserInputCard`），返回 `{ answers: Record<id, { answers: string[] }> }` JSON；TUI 模式自动降级为逐题 `ctx.ui.select` + 「其他（自定义输入）」`ctx.ui.input`。

| 工具/命令            | 说明                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `request_user_input` | 仅 Plan Mode 主会话可用；发起 1–3 个结构化多选澄清问题（RPC 走 `editor` 透传内联问答卡片，TUI 走 `select`/`input` 降级）                                                  |
| `update_plan`        | 仅 Default 模式可用；接受 `{ explanation?, plan: Array<{ step, status: "pending" \| "in_progress" \| "completed" }> }` 全量覆写扁平清单，后端零状态机校验，写 `rspi-checklist` |
| `/plan`              | 支持 `/plan [on\|plan\|off\|default\|<任务描述>]`：无参翻转 `default` ↔ `plan`；附带任务描述时切入 `plan` 并直接发送用户消息；每次切换持久化 `rspi-mode`              |

- **斜杠命令**：保留 `/plan`、`/yolo`、`/memory` 等扩展命令（已移除 `/todos`），Web 端通过输入框 `/` 向上展开的命令面板或 `+` 统一菜单触发，并与前端预置 `/compact` 及 RPC 动态发现的命令和 Skills 自动合并。

### M7 · 子智能体（`extensions/subagent`）

**执行模式**：子进程（默认经 `SubagentWorkerPool` 复用预热 Worker，不可用时回落 `rspi --mode json -p`）。选择理由：Node 是单线程，进程内的大图统计会阻塞整个会话进程；子进程有崩溃和内存隔离；预热池免去重复冷启动开销。

**角色定义**（`~/.rspi/agents/*.md`；项目里的 `.pi/agents/*.md` 需要项目信任）：

```markdown
---
name: rs-analyst
description: Execute remote sensing analysis and verification tasks
tools: read,grep,find,ls,tool_search,asset_list,asset_info,geo_*,mcp__*
maxTurns: 30
---
Carry out the assigned remote sensing task using local geo tools (and optional connected MCP tools when needed). Verify results against original imagery. Return the evidence asset IDs, methods, CRS, units and limitations.
```

模板角色：`data-inspector`、`rs-analyst`、`reporter`。

**`dispatch` 工具**：`{ tasks: Array<{ agent; prompt }> }`，已解除与计划步骤及 DAG 依赖的绑定，支持自由并行派遣独立子任务（一次 1–8 个任务，最多 4 个并发）。

- **启动方式**：调用轻量 `ensureTask(pi, ctx, "并行子任务")` 复用或创建任务容器 `taskId`，按已有目录递增分配独立 `stepId`（`step-1`、`step-2`…）与 `RSPI_STEP_DIR=outputs/<task-id>/steps/step-<n>`；通过预热 Worker 池或 `rspi --mode json -p --no-session [--approve] [--model <m>] --tools <list> --append-system-prompt <role.md>` 启动，设置 `RSPI_SUBAGENT=1`、`RSPI_TASK_ID`、`RSPI_STEP_ID`、`RSPI_STEP_DIR`。只有父会话已信任项目时才传 `--approve`，否则子进程会跳过 `.pi/mcp.json` 等项目资源。子进程继承同一份角色中立的 `SYSTEM.md`，并通过 `--append-system-prompt` 追加角色指令。
- **数据**：子进程的 `rspi_assets` 注入本任务的内部资产摘要（无任务关联资产时回退项目最近资产），可直接按工作区路径或内部 `assetId` 使用本地遥感工具（或按需调用可选已连接 MCP 工具）。
- **并发约束**：
  - 子进程只写账本（SQLite WAL）和 `RSPI_STEP_DIR`，并向父会话透传本任务的 `rspi-asset` / `rspi-report` 自定义条目；
  - 任务状态（SQLite `tasks` / `rspi-task`）与 `manifest.json` 仅由父会话写入与导出；
  - 子进程不加载 `plan` 与 `dispatch`，ask 一律按 deny 处理；默认不提供 bash；深度为 1。
- **回传**：最终摘要、新登记的 assetId 列表和 usage；每个任务的回传最多 50KB，完整事件流落盘至步骤目录日志并在 `details` 中返回。
- **中止**：先发 SIGTERM，5 秒后仍未退出则发 SIGKILL。
- **用量**：解析子进程事件中的 usage，累加到工具结果的 `usage`，计入父会话统计；各子任务的 tokens 与摘要随 `dispatch` 进度与结果详情返回。

### M8 · 记忆（`extensions/memory`）

| 层           | 载体                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| 工作记忆     | 当前会话分支（由压缩管理）                                                                            |
| 会话记忆     | `.pi/sessions/*.jsonl`（树状，支持 `/tree`、fork、resume）                                        |
| 长期（全局） | `~/.rspi/memory/{user,lessons}.md`                                                                  |
| 长期（项目） | `.pi/rspi/memory/{project,datasets,lessons}.md`（`datasets.md` 记录传感器、区域、数据特性等经验） |
| 历史检索     | `index.db` 中的 `sessions_fts`（FTS5）                                                            |

- **工具**：`memory_view`、`memory_write`（按标题追加或替换，并写明来源和日期）、`memory_search`（记忆文件 + 会话历史）。
- **注入**：`sections["rspi_memory"]` 只包含标题索引和摘要，上限约 2k token。
- **写入时机**：用户说“记住”，或模型发现可复用的经验时主动写入。`/memory` 可查看和编辑。会话结束时的反思提炼可选，默认关闭。
- **索引**：`message_end` 时增量写入；`session_start` 时补齐尚未索引的会话。

### M9 · 上下文管理

| 维度     | 机制                                                                                                                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 文本     | Pi 默认自动压缩；可通过 `compaction.modelOverrides` 按模型调整                                                                                                              |
| 图像     | M5 图像预算（`context` 钩子批次淘汰）                                                                                                                                     |
| 状态     | 协作模式指令、资产摘要、可用子智能体清单、记忆索引与环境信息都放在 system prompt sections 中（`rspi_collaboration_mode` / `rspi_assets` / `rspi_subagents` / `rspi_memory` / `rspi_env`），不受压缩影响，Pi 以差异方式更新，对缓存友好 |
| 工具输出 | MCP 结果在 20KB 处截断；geo 工具只返回摘要，全量结果落盘；子智能体回传上限 50KB                                                                                             |

### M10 · 权限审批（`extensions/permission`，第一个加载）

```json
{
  "permissions": {
    "rules": [
      { "tool": "bash", "action": "ask" },
      { "tool": "write", "action": "allow", "paths": ["./**"] },
      { "tool": "edit",  "action": "allow", "paths": ["./**"] }
    ],
    "bashAllowlist": ["ls", "cat", "head", "gdalinfo", "file", "du"]
  }
}
```

**判定顺序**：

1. 开启了 `/yolo` → 放行（支持 `/yolo [on|off|default|yolo]`，变更写入 `rspi-permission` 自定义条目并按会话持久化；Web 端亦可通过输入框权限按钮直接切换）。
2. 匹配 `rules`：精确工具名优先，其次按顺序取第一个匹配的通配规则；规则可以带路径条件。
3. 参考 MCP 注解：`readOnlyHint` 放行，`destructiveHint` 需确认。
4. 默认规则：只读内置工具放行；工作区内的写入放行，工作区外需确认；bash 需确认；其余可选 MCP 工具放行（如需区分高开销或写入类外部工具，可通过 `rules` 通配配置）。

> 注：权限扩展层**不再因 Plan Mode 硬拦截写工具**；Plan Mode 的只读约束由 M6 的开发者提示词负责，硬门控仅针对 `update_plan` 与 `request_user_input` 控制类工具。

**bash 白名单的安全匹配**：命令中出现任一 Shell 元字符（`; & | \` $ ( ) < >` 和换行）就**不走白名单**，直接进入 ask。没有元字符时用 shell-quote 拆分参数，只看第一个词是否在白名单中，并要求所有路径参数都位于工作区内。

**交互**：ask 通过 `ctx.ui.confirm(..., { blockedKind: "permission" })` 询问用户。Web 会话运行在 RPC 模式下（`ctx.hasUI === true`），询问会通过扩展 UI 子协议转给后端，再推送到浏览器弹窗。**不设超时**，浏览器断开时请求一直挂起，重连后再次弹出。没有界面时（子智能体的 json/print 模式）按 deny 处理，并返回原因。

### M11 · 系统提示词与上下文文件（`extensions/prompt`）

- **内置系统提示词（直接替换 Pi 默认提示词）**：
  - 随 CLI 构建将 `resources/SYSTEM.md` 复制到 `packages/cli/dist/SYSTEM.md`；`extensions/prompt` 固定从 `join(dirname(process.argv[1]), "SYSTEM.md")` 读取并缓存（不做仓库路径回退猜测）。
  - 在 `before_agent_start` 中，若 `!event.systemPromptOptions.customPrompt`（即未通过 `--system-prompt`、受信任项目 `.pi/SYSTEM.md` 或用户 `~/.rspi/SYSTEM.md` 提供自定义提示词），直接将内置 `SYSTEM.md` 写入 `event.systemPromptOptions.customPrompt`；内置文件缺失时不覆盖并通过 `ctx.ui.notify` 告警。由此保证默认绝不回落到 Pi 编程助手提示词。
  - **角色中立与自包含**：`SYSTEM.md` 由父会话与子智能体共用（不引用 `update_plan`、`request_user_input`、`dispatch`、`report_write` 等父会话专属工具），内容涵盖轻量化通用遥感 Agent 定位、工具使用规则（修改前先读取、优先专用工具、清晰给出路径、回复简洁）、先勘查后分析、`display_only` 守卫、空间坐标/CRS/波段与单位规范、五类证据状态（`observed` / `inferred` / `insufficient_evidence` / `not_observed` / `execution_failed`）与按配置语言回复。
  - **不清空 `appendSystemPrompt`**：子智能体 `--append-system-prompt` 角色指令与项目 `.pi/APPEND_SYSTEM.md` 均经由该字段注入。
- **分发与迁移**：`rspi init` 不复制提示词文件，`~/.rspi/SYSTEM.md` 仅在用户自定义后才存在，保证 RSPi 升级后内置提示词随版本更新。CLI 启动时调用 `migrateLegacyPrompt(agentDir)` 自动删除空文件或未修改的遗留 `~/.rspi/APPEND_SYSTEM.md`；用户修改过的则保留并由 `rspi doctor` 提示合并后删除。
- **动态部分**：通过 `before_agent_start` 更新 `systemPromptOptions.sections["rspi_env"]`，仅保留运行时事实（回复语言与父/子会话标识，不重复输出 `Workspace:`）；仅在 `RSPI_SUBAGENT !== "1"` 时注入简短的父会话专属流程（先勘查输入影像，复杂多步执行按需使用 `update_plan` 维护进度、`dispatch` 自由并行派发子任务与 `report_write` 交付结论）。协作模式指令由 `extensions/plan` 独立注入 `sections["rspi_collaboration_mode"]`。
- **项目上下文与可选 MCP**：使用原生 `AGENTS.md`；已连接外部 MCP 服务时由 Pi 原生写入 `mcp_servers` section。

### M12 · Skills

- 使用原生机制：`~/.rspi/skills/`、`.pi/skills/`、`.agents/skills/`；v1 不内置任何 skill。
- **定位**：将来承载行业分析 SOP（洪水评估、火烧迹地、建筑变化检测、SAR 目标判读等）。约定 SOP 类 skill 写明勘查阶段需核验的数据属性与推荐分析方案要点，与 M6、M3 衔接。

### M13 · 交付与报告（`extensions/report`）

- **轻量任务容器**：基于 `core/task-store`（`TaskRecord { taskId, goal, status: "running" | "done" | "failed" }`）与 `getTaskDir()` 管理 `outputs/<task-id>/` 目录。旧版 DAG 任务保留原状态及 `plan_json`，不参与任务复用和自动收口。传入 `taskId` 可显式修订旧任务已有的报告。
- **`manifest.json`**：写入报告与任务收口时，从账本导出本任务的资产及报告引用的原始影像、跨任务证据和视图，保留伴随文件、哈希、空间信息和来源。修订时按资产 ID 合并历史证据，保留原任务的模型和 token 用量。
- **`report_write`**：模型提供结构化结论（每条带证据状态和证据 assetId），工具生成 `report.md`，内容包括嵌入的视图、结论表、方法与工具链、核验情况和局限说明。若当前无活动任务或上一任务已在先前用户回合终结，则通过 `ensureTask` 自动创建新任务容器；父会话写出报告后将运行中任务标记为 `done` 并导出 `manifest.json`；修订此前完成的报告时传入 `taskId`。
- **任务自动收口**：父会话在 `agent_settled` 时，若当前存在 `status === "running"` 的活动任务容器，根据中止/错误状态自动收口为 `done` 或 `failed` 并导出 `manifest.json`，确保服务端 `activeTasks` 正常释放。
- **Web**：写入报告时追加 `rspi-report` 条目（报告路径和摘要），前端报告面板渲染 `report.md`，并直接基于 `report.artifacts` 提供产物下载。

### M14 · Web 后端（`packages/server`）

**进程模型**

```mermaid
flowchart LR
  B["浏览器标签页（可多个）"] <-- "WS /ws/sessions/:id" --> G["会话管理器"]
  G -- "RpcClient" --> P1["rspi --mode rpc<br/>会话 A（cwd=项目 1）"]
  G -- "RpcClient" --> P2["rspi --mode rpc<br/>会话 B（cwd=项目 2）"]
  P1 -- "spawn" --> C1["子智能体<br/>--mode json -p"]
```

- **会话管理器**：
  - 每个活动会话对应一个 `rspi --mode rpc` 子进程（cwd 为项目目录，`--session` 指向会话文件以便恢复）；
  - 最大活动会话数可配置（默认 4）；
  - 回收：会话**空闲**（没有任务在跑、也没有挂起的审批）超过 TTL（默认 30 分钟）才回收子进程，下次打开时从会话文件恢复；修改模型提供方或 MCP 配置后亦自动回收空闲会话以使新配置生效；
  - 归档只读：会话归档状态非侵入式存储于 `~/.rspi/session-meta.json`，归档时会立即关闭活动子进程并中止正在进行的打开请求；已归档会话禁止打开 RPC 进程或建立 WebSocket 连接（返回 HTTP 409），历史记录仅支持从磁盘只读读取；
  - 首句自动命名：对尚未命名的会话，首条真实用户消息发出后在后端异步调用当前活动模型（回退全局默认模型）生成简短标题并持久化；
  - 后端退出时结束所有子进程。
- **事件缓冲**：每个会话在内存中保留最近的事件环形缓冲（按序号），并记录最后一个会话条目 ID。多个标签页可以同时订阅同一会话。
- **断线恢复**：前端重连时带上 `lastSeq`（及可选 `lastEntryId`）→ 先补发缓冲中的事件；序号已超出缓冲范围时，用 RPC `get_entries { since }` 从会话文件补齐并下发 `history` 帧，再衔接未落盘的尾部实时事件，最后重新下发所有挂起的 `extension_ui_request`。
- **审批挂起**：扩展 UI 对话框请求在后端登记为“挂起”，直到有任意一个标签页回复、超时或结束（同时向其余标签页广播 `ui_resolved`）；未设超时时**不会自动超时拒绝**。

**结构化状态的三条通道**（RPC 扩展 UI 的 `setWidget` 只支持字符串行，不适合传结构化数据）：

| 通道             | 载体                                                                                              | 内容                                                                                                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 持久状态         | `pi.appendEntry("rspi-*")` → RPC `entry_appended` 事件（不进入模型上下文，写入会话，可重放） | `rspi-mode`（每会话协作模式 `default` / `plan`）、`rspi-checklist`（执行期扁平进度清单）、`rspi-proposed-plan`（Plan Mode 方案落盘记录）、`rspi-asset`（内部资产登记，前端仅用于触发文件树刷新）、`rspi-task`（轻量任务容器状态 `running` / `done` / `failed`）、`rspi-report`、`rspi-permission`（每会话默认/YOLO 模式） |
| 高频进度         | 工具的 `onUpdate` → `tool_execution_update`                                                  | 子智能体流式进度、长 MCP 调用进度                                                                                                                                                                                                                               |
| 交互与工作区变更 | 扩展 UI 子协议 + `project_change` 广播                                                          | 审批、结构化澄清问答（`request_user_input` 复用 `editor` 通道）、输入、通知、状态栏；文件（`rspi-files`）、项目记忆（`rspi-memory`）与设置（`rspi-settings`：`models`/`permissions`/`mcp`/`map`/`agents`/`skills`/`project-trust`）变更同步                   |

全量查询走 REST：后端以**只读方式**打开项目的 `index.db`（WAL 模式下读写互不阻塞），提供任务列表、任务详情（含 `manifest.json`）与视图缓存哈希查询（不再对外暴露 `/assets` REST 接口）；写入始终由 Agent 进程负责。

**WebSocket 消息**（`packages/protocol` 定义共享类型，连接路径 `/ws/sessions/:id?lastSeq=&lastEntryId=`）：

| 方向 | 类型                                                                                                         | 说明                                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 下行 | `event`                                                                                                    | `{ seq, payload, replayed? }`：透传 Pi 会话事件（message/tool/agent/compaction/entry_appended 等）                                                                |
| 下行 | `history`                                                                                                  | `{ seq, entries, leafId }`：缓冲未命中时按条目 ID 合并历史，再从 `seq` 衔接实时事件                                                                             |
| 下行 | `project_change`                                                                                           | `{ change }`：工作区文件、记忆或设置变更通知，驱动前端局部刷新                                                                                                    |
| 下行 | `ui_request`                                                                                               | 扩展对话框或通知                                                                                                                                                    |
| 下行 | `ui_resolved`                                                                                              | `{ id }`：对话框已被答复、超时或结束，通知其他订阅标签页关闭弹窗                                                                                                  |
| 下行 | `command_error`                                                                                            | `{ command?, message }`：上行命令校验或 RPC 执行失败时的错误反馈                                                                                                  |
| 下行 | `session_state`                                                                                                               | 运行中 / 空闲 / 已回收、`pendingUiCount`、模型、思考强度（`thinkingLevel` / `availableThinkingLevels`）、权限模式（`permissionMode`）、协作模式（`collaborationMode`）、上下文占用、累计用量 |
| 上行 | `prompt`                                                                                                                      | `{ text, images?, files?: string[], mode?: "steer" \| "followUp" }`                                                                                                                            |
| 上行 | `abort` / `ui_response` / `set_model` / `set_thinking_level` / `set_permission_mode` / `set_collaboration_mode` / `compact` | 对应 RPC 命令（`set_model` 可一并携带 `thinkingLevel`；`set_permission_mode` 切换并持久化会话权限模式；`set_collaboration_mode` 经 `/plan on` / `/plan off` 切换并持久化会话协作模式）      |

**REST API**

| 方法                        | 路径                                                                                    | 说明                                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| GET / POST / DELETE         | `/api/projects`（及 `DELETE /api/projects/:pid`）                                   | 项目（工作区目录）登记与列表（含 `trusted`/`needsTrust` 状态），存于 `~/.rspi/projects.json`；重复登记已存在路径时支持更新项目名称 |
| PUT                         | `/api/projects/:pid/trust`                                                            | 切换项目显式信任状态（`{ trusted: boolean }`），同步广播 `rspi-settings` 并更新会话池中该项目的运行策略                              |
| GET / POST                  | `/api/projects/:pid/sessions`                                                         | 列出会话（读取 `.pi/sessions` 并合并 `session-meta.json` 归档标记）/ 新建会话                                                        |
| GET / POST / PATCH / DELETE | `/api/sessions/:sid`                                                                  | 查询状态 / 打开恢复（已归档返回 409）/ 重命名或切换归档（`PATCH`）/ 关闭进程或永久删除（`DELETE ?permanent=true`）                   |
| GET                         | `/api/sessions/:sid/commands`                                                         | 动态查询当前活动会话可用的斜杠命令与 Skills 列表                                                                                         |
| GET                         | `/api/sessions/:sid/entries?since=`                                                   | 会话条目（用于首次加载历史；已归档会话直接从磁盘只读返回，不拉起 RPC 进程）                                                              |
| GET                         | `/api/projects/:pid/tasks` / `/tasks/:tid`                                          | 任务列表（支持 `status` 过滤）与单任务详情（`{ taskId, goal, status, manifest }`）                                                                                       |
| GET                         | `/api/projects/:pid/tree?path=`                                                       | 工作区文件树                                                                                                                             |
| POST                        | `/api/projects/:pid/uploads[?rename=true]`                                            | 上传文件写入 `inputs/`（支持 `?rename=true` 同名自动重命名），广播 `rspi-files` 并返回路径                                         |
| DELETE                      | `/api/projects/:pid/files/*`                                                          | 删除 `inputs/` 下已上传的普通文件（强制 `lstat`/`realpath` 校验，禁止符号链接与越界）                                              |
| GET                         | `/api/files/:pid/*`                                                                   | 文件读取（支持 HTTP Range 与 `?download` 下载）                                                                                          |
| GET                         | `/api/projects/:pid/views/overview?path=&size=&bands=`                                | 按项目相对路径或 `dataRoots` 下绝对路径生成或读取缓存的概览 PNG URL + 元数据（bbox / pixelWindow / crs / frame），强制 `realpath` 校验 |
| GET                         | `/api/projects/:pid/views/window?path=&bbox=&bboxCrs=&size=&bands=`                   | 按路径按需生成窗口视图                                                                                                                   |
| GET                         | `/api/crs/:code`                                                                      | 按数字 EPSG 编号获取 `{ crs, definition }`，供前端用 proj4 注册。例如 `/api/crs/4547`。缺少离线转换条件时返回 422                    |
| GET / PUT / POST / DELETE   | `/api/settings/models` 及 `/models/providers[/:id]`、`/models/providers/discover` | 已添加提供方/模型列表、默认模型与思考强度设置、提供方 CRUD（预设厂商拒绝同 ID 覆盖并仅允许附加目录外模型）及远端模型能力发现             |
| GET / PUT / POST            | `/api/settings/agent` 及 `/agent/prompt/reset`                                    | 主智能体设置（视觉核验模型、子智能体并发数、回复语言、自动反思开关）与全局 `SYSTEM.md`（`systemPrompt` / `systemPromptCustomized`）读写/重置删除 |
| GET / POST / PUT / DELETE   | `/api/settings/subagents` 及 `/subagents/:name[/reset]`                           | 全局与已信任项目级（`.pi/agents/*.md`）子智能体角色 CRUD 与内置默认角色恢复（带 `realpath` 与信任复核）                                |
| GET / PUT / POST / DELETE   | `/api/settings/mcp`、`/mcp/config` 及 `/mcp/servers[/:name]`                      | 可选外部连接器（MCP）运行态查询与启停、配置查询与 HTTP/Stdio 服务 CRUD（按项目信任范围隔离全局与 `.pi/mcp.json`）                        |
| GET / POST / PUT / DELETE   | `/api/settings/skills`、`/skills/:id[/enabled]` 及 `/skills/import`               | 基于 Pi 原生发现的全局/已信任项目级技能列表、作用域启停（写 `settings.json`）、托管技能 CRUD 及单 `.md`/文件夹导入                      |
| GET                         | `/api/settings/tools`                                                             | 零阻塞静态工具目录 + 当前信任作用域下已配置连接器通配符（`mcp__<ns>__*`）                                                               |
| GET / PUT                   | `/api/settings/map`                                                               | 天地图 API Key（支持 `RSPI_TIANDITU_TOKEN` 环境变量回退）与默认底图样式（`img`/`vec`）读写                                             |
| GET / PUT                   | `/api/settings/permissions`                                                       | 审批规则与 bash 白名单读写（写 `rspi.json`，严格校验下若全局配置含遗留字段返回 409）                                                     |
| GET / PUT                   | `/api/projects/:pid/memory/:file`                                                     | 查看和编辑项目记忆文件（`project.md` / `datasets.md` / `lessons.md`）                                                              |

**安全**：

- 默认只监听 `127.0.0.1`（并校验本地 Host 与同源 Origin / `Sec-Fetch-Site`）；绑定其他地址时必须通过 `--token` 或 `RSPI_WEB_TOKEN` 设置 token（Bearer 头，或首次通过 `/?token=` 换取 `HttpOnly` + `SameSite=Strict` cookie）。
- 文件接口与视图接口均限定在项目目录和配置的数据根目录内（`realpath` 校验），拒绝 `..` 和符号链接越界。
- Web 文件读取和栅格视图在启动时读取全局 `rspi.json` 的 `web.dataRoots`。相对路径以全局配置目录为基准，可重复传入的 `--data-root` 会替换该列表，其相对路径以启动目录为基准。
- 静态前端资源由同一个服务托管。

**视图生成**：概览图和窗口视图复用 `packages/geo/view` 的渲染逻辑，在后端的 worker 线程中执行（`node:worker_threads`，并发上限 2），避免阻塞事件循环；路由按 `local_path` 查询内部账本命中时复用 `compositeHash`，未命中时以文件版本标识 `[dev, ino, size, mtimeNs, ctimeNs]` 参与缓存键（免去多 GB 影像整文件 SHA256 等待），缓存到 `.pi/rspi/views-cache/` 并通过文件接口 URL 返回给前端。

### M15 · Web 前端（`packages/web`）

**视觉与交互规范**：遵循 [DESIGN.md](../DESIGN.md)（眠海 / Sleeping Sea 双主题极简风格：Geist / Geist Mono 字体、Reicon 图标、4px 间距栅格、90/10 中性色与单一强调色、按意图显隐次要控件、桌面端多级级联菜单安全三角区），由 `design-lint.test.ts` 进行自动化校验。

**布局**（左右栏均支持自由拖拽调宽、双击复位与折叠收起；工作区精简为 **3 个页签：地图 / 文件 / 报告**，无资产面板、无右侧计划页签与前端资产感知，分析方案与执行清单均内联于对话区；设置收拢至独立偏好设置弹窗）：

```
┌────────────┬───────────────────────────┬─────────────────────────────┐
│ 会话侧栏    │ 对话主区                   │ 工作面板（3 个标签页）        │
│ 项目切换    │ 流式 Markdown / 工具卡片   │ 地图 | 文件 | 报告           │
│ 草稿/会话   │ 内联方案卡片 / 审批与澄清  │                              │
│ 归档/重命名 │ 可折叠当前进度清单条       │                              │
│ 偏好设置入口│ 输入框：+菜单/斜杠/规划/权限│                              │
└────────────┴───────────────────────────┴─────────────────────────────┘
偏好设置弹窗（macOS 风格）：模型&智能体 | 连接器&技能 | 地图 | 安全与审批 | 项目记忆
```

**各模块**

| 模块           | v1 功能                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 会话侧栏       | 项目/工作区切换、登记、重命名与显式信任开关；新建会话默认进入本地草稿态（首次发消息才落盘，并同步草稿权限模式与协作模式）；会话列表支持自动命名展示、手动重命名、非侵入式归档与取消归档、永久删除、运行状态与待处理标记；支持拖拽调宽与折叠                                                                                                                                                                                                                          |
| 对话区         | 由 `message_update` 增量拼接流式文本、`message_end` 校正并支持 Markdown 渲染；流式解析 `<proposed_plan>` 为内联非阻塞方案卡片（`ProposedPlanCard`，规划态最新非流式助手消息底部提供「批准并实施」「继续修改」）；人性化工具卡片可折叠；运行中支持插话（`steer`）、排队（`followUp`）或中止；审批与 `request_user_input` 多题澄清以非阻塞内联卡片呈现（`UserInputCard` 支持多题页签、选项描述/推荐标识与「其他」自定义输入）；输入区上方挂载可折叠当前进度清单条（`ChecklistDock`，随 `rspi-checklist` 实时更新并在切换/新建会话时重置）；输入框提供统一 `+` 菜单（文件上传/引用项目文件/命令）、向上展开的 `/` 斜杠命令面板（含 `/compact` 拦截与动态命令合并，已移除 `/todos`）、模型与思考强度弹出选择器、「规划模式」切换按钮（支持 `Shift+Tab` 快捷键，并过滤重复的 `rspi-mode` 状态徽章）与会话级默认/YOLO 权限切换器；已归档会话自动进入只读浏览态 |
| 工具卡片渲染器 | 按工具名注册：`geo_view` 显示图片并可“在地图中打开”；`geo_inspect` 显示结构化元数据表；`dispatch` 显示子任务并行进度（来自 `tool_execution_update`）；`update_plan` 渲染 `ChecklistToolCard`（显示「已更新清单 · completed/total」、说明与步骤状态列表）；`mcp__*` 显示结构化结果和产物链接；其余显示默认卡片                                                                                                                                                         |
| 地图/影像      | 全画幅 OpenLayers 画布 + 浮层图层抽屉：GeoTIFF 统一经后端 `/views/overview?path=...` 加载概览 PNG 作为 `ImageStatic` 图层，缩放时按需请求 `/views/window?path=...`；支持 GeoJSON 矢量图层、静态图片与聊天 `geo_view` 视图按 `viewMetadata` 定位；点击「添加影像」直接触发本地上传并在成功后打开；支持图层显隐/透明度/排序/删除/清空与像素坐标系自动复位；EPSG 定义由后端提供并用 proj4 注册；底图默认无底图，支持在线地图（Esri 卫星影像 / OSM 矢量）与天地图（影像/矢量含注记）切换 |
| 文件与上传     | 工作区文件树；拖拽上传到 `inputs/`（支持自动重命名）；删除 `inputs/` 已上传文件；将文件引用插入输入框，或直接将 GeoTIFF / GeoJSON / 图片打开到地图（无需先勘查）                                                                                                                                                                                                                                                                                                |
| 报告面板       | 渲染 `report.md`（图片走文件接口）；直接基于 `report.artifacts` 展示产物列表与下载                                                                                                                                                                                                                                                                                                                                                                               |
| 偏好设置弹窗   | 模型&智能体（默认模型与思考强度、预设厂商只读目录能力说明与「附加模型」/自定义服务手动能力开关与远端发现、全局/已信任项目级子智能体角色管理与工具权限多选、视觉核验模型/并发上限/回复语言/自动反思/「系统提示词」编辑与恢复默认）；连接器&技能（可选 HTTP/Stdio 连接器 CRUD、运行态探测与启停，以及项目/全局技能列表、启停开关、新建/编辑/删除与本地文件/文件夹导入）；地图（天地图 API Key 与默认样式设置）；安全与审批（带可搜索分组工具选择器的可视化规则与命令白名单编辑器 + 高级 JSON 切换）；项目记忆（`project.md` / `datasets.md` / `lessons.md` 查看与编辑） |

**状态管理**（Zustand）：`sessionStore`（连接、序号、草稿态/归档态、运行状态、`collaborationMode` 与 `draftCollaborationMode`）、`chatStore`（消息和工具卡片）、`planStore`（项目级轻量任务/报告列表 + 会话级执行清单 `checklist` 与已收起方案确认记录 `dismissedPlanIds`，切换或新建会话时自动重置会话规划态）、`mapStore`（图层与底图设置）、`uiRequestStore`（挂起的审批与澄清对话框、通知）、`layoutStore`（面板宽度/折叠与设置弹窗状态，持久化到 localStorage）、`workspaceStore`（文件/记忆/设置变更版本号与地图打开请求）。所有业务 store 由 WS 事件驱动，首次加载时用 REST 填充；背景粒子海（L0）仅与运行状态和实时昼夜分界线联动，无前端资产足迹同步。

> v1 地图**只用于展示**：不做在地图上画 AOI 或点选位置再引用到对话（列为演进位）。

### M16 · 可观测（轻量）

- Pi 会话 JSONL 是完整记录。MCP 日志写入 `~/.rspi/mcp.log`。
- `manifest.json` 中的任务级指标（模型与 token 用量）与子任务执行日志，可以作为将来构建回归评测集的原始数据。v1 不做评测，也不接入外部平台。

---

## 7. 关键数据流

```mermaid
sequenceDiagram
  actor U as 用户
  participant M as 主智能体
  participant A as assets（内部账本）
  participant P as plan（双轨规划）
  participant S as subagent
  participant C as 子进程 rs-analyst

  U->>P: 切换 Plan Mode（/plan / 按钮 / Shift+Tab）→ rspi-mode=plan
  U->>M: 分析 ./scene.tif 的水体/洪水范围
  Note over M,P: 轨道 A · Plan Mode（只读勘查 + 澄清 + 方案卡片）
  M->>A: geo_inspect ./scene.tif → 登记内部资产 a1（EPSG:32650, 4b, 有效率 97%）
  M->>M: geo_view a1 overview（整景视觉核验）
  M->>P: request_user_input（澄清阈值口径与产出范围）
  P-->>U: 内联多题问答卡片（UserInputCard）
  U->>P: 提交回答
  M->>P: 输出 <proposed_plan> 完整方案 → 落盘 rspi-proposed-plan
  P-->>U: 对话流内联非阻塞方案卡片（ProposedPlanCard）
  U->>P: 点击「批准并实施」→ 切回 default（rspi-mode=default）并发送实施指令
  Note over M,C: 轨道 B · Default 执行期（轻量 Checklist + 自由并行派遣）
  M->>P: update_plan → 写 rspi-checklist（内联进度卡片 + 折叠清单条）
  M->>S: dispatch [{ agent: "rs-analyst", prompt }]（自动复用/创建轻量任务目录）
  S->>C: 运行（RSPI_TASK_ID / step-1，继承 SYSTEM.md + 角色指令）
  C->>A: 本地 geo_index / geo_vector_io → 登记 a2（ndwi.tif）、a3（water.geojson）
  C-->>S: 摘要 + [a2, a3] + usage（透传 rspi-asset）
  M->>M: geo_view a1 window + overlay a3 → 视觉核验并检查误检
  M->>P: update_plan（推进完成状态）
  M->>M: report_write（或 dispatch reporter）→ report.md；父会话标记 done 并导出 manifest.json
  M-->>U: 摘要 + outputs/<task-id>/
```

---

## 8. 扩展加载顺序与钩子编排

| 顺序 | 扩展       | `tool_call`                                                                   | `tool_result`              | `context` / 其他                                                                                                                  |
| ---- | ---------- | ----------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1    | permission | 审批 / 拦截（`/yolo`、规则与 bash 白名单；不含规划模式拦截）                  | —                          | `/yolo`、`rspi-permission`                                                                                                        |
| 2    | assets     | `display_only` 定量守卫                                                       | —                          | 内部资产工具（`asset_list`/`asset_info`/`asset_annotate`）、`before_agent_start`（`rspi_assets`，无活动任务时回退项目资产）        |
| 3    | geo        | —                                                                             | —                          | geo 工具（含 `geo_view`）                                                                                                         |
| 4    | plan       | 协作模式控制工具硬门控（Plan 禁 `update_plan`；非 Plan 禁 `request_user_input`） | —                          | `/plan`、`update_plan`、`request_user_input`、`session_start`（恢复 `rspi-mode`）、`before_agent_start`（`rspi_collaboration_mode`）、`agent_settled`（`<proposed_plan>` 落盘 `rspi-proposed-plan`，TUI 弹确认 / RPC 非阻塞）、`rspi-checklist` |
| 5    | subagent   | —                                                                             | —                          | `dispatch`（解除计划绑定、自由并行派遣，子进程不注册）、`before_agent_start`（`rspi_subagents` 角色清单注入）                      |
| 6    | memory     | —                                                                             | —                          | 记忆工具、`/memory`、`message_end` 索引、`rspi_memory`                                                                            |
| 7    | report     | —                                                                             | 报告写入后导出 `manifest.json` | `report_write`、`agent_settled`（父会话自动收口 `running` 任务并导出 `manifest.json`）、轻量任务目录                                |
| 8    | context    | —                                                                             | —                          | `context` 钩子：图像预算；`session_before_compact`：`roles.compaction` 压缩路由                                                   |
| 9    | prompt     | —                                                                             | —                          | `before_agent_start`：内置 `SYSTEM.md` 替换 `customPrompt`、`rspi_env` 等 sections 汇总                                           |

---

## 9. 配置汇总

| 文件                                             | 归属     | 关键内容                                                                                                                                                                                                                                                         |
| ------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.rspi/settings.json`                        | Pi       | `sessionDir: ".pi/sessions"`、`defaultTools`、`defaultModel`、`compaction.*`、`defaultProjectTrust`                                                                                                                                                    |
| `~/.rspi/models.json`                          | Pi       | provider 与模型覆盖/自定义模型（预设厂商目录模型能力由 Pi 目录自动提供，禁止同 ID 覆盖，仅允许附加目录外模型）                                                                                                                                                   |
| `~/.rspi/mcp.json`                             | Pi       | 可选外部 MCP 服务器、`exposure`/`toolExposure`、`autoEnableCodemode: false`                                                                                                                                                                                      |
| `~/.rspi/SYSTEM.md`                            | RSPi     | 可选的用户自定义系统提示词（仅自定义时存在；不存在时自动使用随 CLI 分发的内置 `SYSTEM.md` 直接替换 Pi 默认提示词）                                                                                                                                               |
| `~/.rspi/rspi.json`                            | RSPi     | `roles`、`permissions`（`rules` / `bashAllowlist`）、`imageBudget`、`memory`、`subagent`、`limits`（例如 `geo_index` 像元上限）、`web.dataRoots`、`map`（`tiandituToken` / `tiandituStyle`，前者支持环境变量 `RSPI_TIANDITU_TOKEN` 回退）、`language`            |
| `~/.rspi/projects.json`、`session-meta.json` | RSPi Web | 已登记工作区列表及非侵入式会话归档元数据                                                                                                                                                                                                                         |
| `.pi/*`                                        | 项目覆盖 | 按 Pi 规则覆盖（需显式项目信任）；`.pi/rspi.json` 与全局 `rspi.json` 深合并                                                                                                                                                                                      |

`rspi.json` 使用 TypeBox 严格 schema（`additionalProperties: false`）校验；遇到非法或旧版遗留字段（如已移除的 `transfer`、`permissions.uploadConfirmBytes`）时会跳过对应配置层并记录错误，可通过 `rspi doctor` 逐条排查（设置页保存全局配置亦返回 409）。

---

## 10. 风险与里程碑记录

| #  | 风险                                                     | 验证 / 缓解                                                                     |
| -- | -------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1  | Node 24 的 `node:sqlite` 是否带 FTS5，WAL 下多进程稳定性 | 由 `doctor` 检测；并发写入压测；FTS 不可用时降级为 LIKE                         |
| 2  | Pi 发版频繁                                              | 锁定 `1.6.1`；升级前通读 CHANGELOG 的 Breaking Changes                          |
| 3  | 子进程跳过项目资源                                       | 父会话已信任项目时传 `--approve`                                                |
| 4  | 横幅和环境变量名仍然是 `pi`                              | 可以接受                                                                        |
| 5  | geotiff.js 写出能力有限、大图可能 OOM                    | `geo_index` 设像元上限（超出时提示缩小窗口或指定 `maxSize`）                    |
| 6  | 图像淘汰导致缓存失效                                     | 按批次淘汰（keep + slack）                                                      |
| 7  | `entry_appended` 推送的 `rspi-*` 条目让会话文件变大      | 只在状态变更时写入（不写高频进度）；执行清单与方案仅在显式更新或回合落盘时写入最新快照 |
| 8  | 多 GB 栅格首次在地图打开时耗时过长                       | 后端 worker 线程按路径渲染概览/窗口 PNG，无账本哈希时以文件版本标识作缓存键     |
| 9  | 多个 RPC 子进程同时运行，再加上子智能体，内存占用较大    | 限制最大活动会话数；空闲回收                                                    |
| 10 | 审批无限期挂起，导致会话一直无法回收                     | 挂起期间不回收；前端在侧栏显示“待处理”标记                                      |
| 11 | 升级后旧配置含遗留字段导致配置层静默跳过                 | `rspi doctor` 新增严格配置校验与遗留 `APPEND_SYSTEM.md` 提示                    |

**阶段 0 实测（2026-11-26，Pi 1.6.1）**

- Node 24.22.3 的 `node:sqlite` 支持 FTS5 建表、写入和 `MATCH` 查询。10 轮并发验证中，每轮由 12 个独立进程打开同一新账本，累计写入 7,200 条记录。每轮的行数和 `integrity_check` 均通过。
- `rspi --mode rpc` 可响应 `get_state`。`RpcClient.onEvent` 收到的自定义条目形如 `{type: "entry_appended", entry: {type: "custom", customType: "rspi-task", id, data, …}}`。`get_entries` 返回的历史中含有相同 ID 的条目。
- `ctx.ui.notify` 和 `ctx.ui.confirm` 均产生独立的 `extension_ui_request`。已通过 RPC 标准输入发送带原请求 ID 和 `confirmed: true` 的 `extension_ui_response`，并验证扩展收到了确认。Pi 1.6.1 的 `RpcClient.onEvent` 监听器类型只声明了会话事件，且客户端缺少公开的 UI 回复方法。M14 实现审批桥接时需要访问 RPC 标准输入。
- 通过 Streamable HTTP 连接 ERS，Pi 与服务端协商使用 `2025-11-25`，`tools/list` 返回 37 个工具。可用 `pnpm rspi doctor` 对当前配置重新检查。

**阶段 1 实现（2026-11-26，Web 后端）**

- `packages/server`：完成 M14 Web 后端全部核心能力，包括安全策略（本地 Host/同源校验、`--token`/`RSPI_WEB_TOKEN` 与 cookie 鉴权、路径穿越拦截）、RPC 会话池与 `LiveSession`（事件环形缓冲、`lastSeq`/`lastEntryId` 游标及 `history` 恢复、多标签页审批挂起与 `ui_resolved` 同步、空闲 TTL 回收）、WebSocket 网关、项目/会话目录、只读账本与任务接口、支持 Range 的文件服务与上传、项目记忆读写、模型/MCP/权限设置接口、`node:worker_threads` 栅格视图渲染缓存与 `/api/crs/:code`。
- `packages/geo` / `packages/protocol` / `packages/core` / `packages/cli`：补齐 `geo/crs`（离线 `epsg-index` + `proj4`）与 `geo/view` 栅格视图渲染，扩展 WS 协议帧（`history`/`ui_resolved`/`command_error`），增加 `web.dataRoots` 配置与 `rspi web` 子命令。
- 已核实 Pi 1.6.1 行为：`session_start` 钩子返回后 RPC 才绑定 stdin 接收对话回复，后端已在启动握手中处理该场景。

---

**阶段 2 实现（2026-11-26，Web 前端）**

- `packages/web`：完成 M15 三栏工作台骨架与完整状态同步，包括 REST 客户端与断线自动重连 WebSocket 客户端、`chatStore`（流式增量拼接与重放去重）、`sessionStore` / `uiRequestStore` / `planStore` / `assetStore` / `mapStore`、流式对话与工具卡片注册表、`steer` / `followUp` 输入框与草稿保留、内联及弹窗审批/计划确认对话框。
- `packages/protocol` / `packages/server`：在会话状态中暴露 `pendingUiCount`，并在重连恢复阶段只恢复仍处于挂起状态的审批请求。

**阶段 3 实现（2026-11-27，遥感工具与工作面板）**

- CLI 通过 Pi 的内联工厂按 §8 的顺序装配九个扩展。父会话维护计划和清单，派遣的角色共享 WAL 账本，在各自步骤目录写入产物。初次概览产生的隐式任务可直接转为获批计划。
- Web 面板从 REST 读取项目账本，通过会话条目、工具进度和项目变更通知增量更新。地图支持 GeoTIFF Range 直读、按需概览和窗口 PNG、GeoJSON、图层控制及从聊天视图定位。两种运行方式和实测结果见[阶段 3 验证记录](./archive/stage3/verification.md)。

**真模型端到端联调修复（2026-11-27）**

- **跨模型 Schema 兼容**：替换 `geo` 与扩展工具参数中的 tuple `items` 和无类型 `enum`，并在 `packages/cli/src/extensions.test.ts` 中加入全量工具 JSON Schema 审计测试。
- **项目信任与项目级 MCP**：后端与前端落地显式项目信任生命周期（`PUT /api/projects/:pid/trust`）、项目重复登记重命名，以及按项目信任作用域隔离的 MCP 列表查询与启停（`GET/PUT /api/settings/mcp`）。
- **ENVI 暂存与计划体验**：`packages/core` 支持无扩展名 ENVI 主文件发现 `.hdr` 伴随文件并归类为 `raster`；`plan` / `subagent` 对自动完成计划发送通知，重复标记 `done` 保持幂等。
- **Web UI 优化**：对话消息支持 Markdown 格式化渲染，修复报告摘要重复、报告状态列换行、新建会话瞬时休眠闪烁，并补充 SVG Favicon。

**Web 工作台交互、设置管理与会话生命周期升级（2026-11-27）**

- **会话与文件完整生命周期**：新增会话重命名、基于 `~/.rspi/session-meta.json` 的非侵入式归档/取消归档、永久删除（`DELETE /api/sessions/:sid?permanent=true`）、首句异步自动命名（`sessions/auto-title.ts`）、动态斜杠命令发现（`GET /api/sessions/:sid/commands`），以及带 `lstat`/`realpath` 校验的 `inputs/` 文件删除与上传自动重命名。
- **偏好设置与模型/MCP 管理**：设置页从右侧标签栏迁入独立偏好设置弹窗；新增模型提供方 CRUD 与远端模型发现（`model-providers.ts`）、HTTP/Stdio MCP 服务 CRUD（支持全局与已信任项目级作用域）及可视化审批规则编辑器；修改模型/MCP 配置时自动回收空闲会话。
- **布局与输入体验**：左右两栏支持自由拖拽调宽与折叠并持久化至 `layoutStore`，移除底部状态栏；输入框升级为统一 `+` 菜单、向上展开的 `/` 斜杠命令面板（含 `/compact` 拦截）、模型与思考强度选择器以及按会话持久化（`rspi-permission`）的默认/YOLO 权限切换按钮；审批交互转为非阻塞内联卡片，地图升级为全画幅画布与浮层图层抽屉。

**Quiet Instrument 设计体系、天地图底图与稳定性修复（2026-11-28）**

- **前端设计规范落地**：新增 [DESIGN.md](../DESIGN.md) 并将全站重构为 Quiet Instrument 规范（Geist / Geist Mono 字体、Reicon 图标、4px 栅格、按意图显隐控件与带安全三角区的多级级联菜单 `menu-sub.tsx`），新增 `design-lint.test.ts` 进行自动审计。
- **天地图 API Key 与在线底图**：`rspi.json` 增加 `map` 配置段，新增 `GET/PUT /api/settings/map`（支持 `RSPI_TIANDITU_TOKEN` 回退）及偏好设置「地图」分页；地图面板支持无底图、在线地图（Esri 卫星影像 / OSM 矢量）与天地图（影像/矢量含注记）切换。
- **归档只读、草稿态与 `/plan` 增强**：归档会话在后端强制只读（拒绝打开 RPC/WS 并返回 409，历史直接从磁盘只读读取），前端切换为只读浏览模式；新建会话进入本地草稿态，首次发送消息时才落盘；`/plan <任务描述>` 支持自动进入只读规划模式并直接派发用户消息。

**偏好设置增强：模型&智能体、连接器&技能与工具选择器（2026-11-29）**

- **共享工具目录与角色解析**：`packages/core` 新增 `STATIC_TOOL_CATALOG` 与 `subagent-roles.ts`，CLI `extensions.test.ts` 增加全量扩展工具与静态工具目录的对齐审计；`packages/protocol` 扩展 `rspi-settings` 广播 `agents`/`skills` 分段；`subagent` 扩展在父会话 `before_agent_start` 注入生效子智能体清单，`context` 扩展与 `auto-title` 补齐 `roles.compaction`、`roles.title` 路由。
- **后端设置路由与安全守卫**：新增 `routes/agents.ts`（`/api/settings/agent`、`/api/settings/subagents`）、`routes/skills.ts`（基于 Pi 原生 `SettingsManager` / `DefaultPackageManager` 的发现、作用域启停、托管技能 CRUD 与 `busboy` 本地单 `.md` / 技能文件夹导入）及零阻塞 `/api/settings/tools` 接口；项目级配置严格校验项目信任与 `realpath`/防符号链接越界，变更后自动回收空闲会话。
- **前端面板升级与弹窗排版修复**：偏好设置导航更新为「模型&智能体」「连接器&技能」，页内采用单页纵向分区与吸顶标题；「安全与审批」工具规则与子智能体权限配置统一接入可搜索分组工具选择器（支持自由通配输入与异步并入在线连接器工具）；修复 `DialogContent` CSS Grid 隐式列宽导致的长文本横向溢出及关闭按钮层级遮挡问题。

**轻量化通用遥感 Agent 架构精简（2026-12-08）**

- **移除传输层与重型计算层预留**：彻底删除 `packages/core/src/transfer/`（`TransferAdapter` / `HttpTransferAdapter` / 暂存与自动下载）、`asset_stage`、`packages/geo/src/backend.ts`（`ComputeBackend`）、`PlanStep.server`、`bytesUp`/`bytesDown`、`rspi.json` 中的 `transfer` 与 `permissions.uploadConfirmBytes`，并将伴随文件发现迁移至 `packages/core/src/registry/files.ts`；SQLite 账本升至 `user_version = 3` 并清理 `remote_refs` / `transfer_usage` 表。
- **直接替换 Pi 默认系统提示词**：以随 CLI 构建分发的角色中立 `resources/SYSTEM.md` 取代 `APPEND_SYSTEM.md`；`extensions/prompt` 在未自定义时写入 `customPrompt` 且不清空 `appendSystemPrompt`；`rspi init` 不再复制提示词文件，启动时自动迁移未修改的遗留 `~/.rspi/APPEND_SYSTEM.md`；`rspi doctor` 增加严格配置校验与遗留提示词提示。
- **移除前端资产面板、`/todos` 与前端 COG 直读**：删除 `AssetPanel`、`useAssetStore`、`StageCard`、`GET /api/projects/:pid/assets*`、WS `attachments` 与 `/todos`；工作区精简为 4 个页签（地图 / 计划 / 文件 / 报告），地图统一经后端 `/views/overview?path=...` 与 `/views/window?path=...`（按文件版本标识缓存）渲染 GeoTIFF，「添加影像」改为上传后直接打开。
- **模型能力自动读取**：Pi 内置预设厂商目录模型的 `input` / `reasoning` 完全由目录自动提供，禁止同 ID 覆盖并保留目录外「附加模型」；自定义服务保留手动开关，远端发现优先使用经核实的 OpenRouter 原生字段与 Pi 目录匹配。

**任务规划双轨解耦重构（2026-12-12）**

- **双轨规划架构**：彻底废弃重型 DAG 计划状态机、只读规划权限硬拦截与右侧计划页签，改为「Plan Mode（纯 Prompt 软约束 + `request_user_input` 多题澄清 + `<proposed_plan>` 非阻塞方案卡片）+ 轻量 Checklist（`update_plan` 全量覆写扁平清单，零状态机校验）」双轨解耦模式；新增 `rspi-mode` / `rspi-checklist` / `rspi-proposed-plan` 条目与 `rspi_collaboration_mode` 动态提示词分段，CLI 注册工具总数更新为 18 并与 `STATIC_TOOL_CATALOG` 对齐。
- **周边扩展与轻量任务容器解耦**：`packages/core/src/task-store.ts` 退化为纯轻量任务目录容器（`TaskRecord` + `outputs/<task-id>/`，SQLite `tasks` 保留 `plan_json` 兼容列且新写入恒为 `NULL`）；`extensions/permission` 移除规划期写工具拦截；`extensions/subagent` 的 `dispatch` 解除计划步骤绑定转为自由并行派遣；`extensions/assets` 在无活动任务时回退注入项目最近勘查资产；`extensions/report` 在 `agent_settled` 自动收口运行中任务并导出 `manifest.json`。
- **前后端协作模式与内联工作流**：Web 后端新增 `set_collaboration_mode` 指令与 `rspi-mode` 恢复同步、精简 `/tasks/:tid` 响应；Web 前端右侧工作台精简为 3 页签（地图 / 文件 / 报告），对话区新增流式 `ProposedPlanCard`、`UserInputCard`、`ChecklistToolCard`、输入区上方可折叠 `ChecklistDock` 及「规划模式」切换按钮 / `Shift+Tab` 快捷键，并通过 `design-lint.test.ts` 零违规校验。

## 11. 演进路线（v1 不做，但已预留接口）

| 演进位                                               | 预留点                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| codemode 批处理（例如检测到 N 个目标后逐个裁剪分类） | Pi 原生 codemode，目前通过 `autoEnableCodemode: false` 关闭，将来改配置即可开启（v1.1 重点） |
| 大幅面分块 / 批量执行                                | 将来在 M7 增加 `tile` 派遣模式                                                                 |
| 异步长任务 + 幂等键                                  | 等可选 MCP 服务端提供“提交 / 查询 / 取消”能力后，在 M2 中实现                                  |
| MCP prompts                                          | 用 `@earendil-works/pi-mcp` 建一条辅助连接，映射为斜杠命令                                   |
| dataRole / bandSemantics 自动推断                    | 内部账本字段已预留                                                                             |
| 自动视觉自检流程                                     | 基于 `geo_view` 叠加结果 + 视觉角色                                                          |
| 行业 SOP Skills                                      | 见 M12 的约定                                                                                  |
| 评测集                                               | 利用 `manifest.json` 任务级指标与子任务日志数据                                                |
| 向量记忆                                             | 在 M8 增加检索后端                                                                             |
| 地图与对话双向联动                                   | 在地图上画 AOI 或点选位置并引用到对话                                                          |
| 多用户部署                                           | 用户体系、工作区隔离、服务器端部署（当前只做本地优先 + token 共享）                            |
| 后端瓦片服务                                         | 为超大栅格提供 XYZ 瓦片（目前用按路径的概览图 + 窗口视图代替）                                 |

---

## 附录 A · 评审意见取舍记录（历史归档）

> 注：下表记录 v1→v2 早期评审取舍；其中传输适配器、预暂存、重型计算层预留与特定外部服务接口约定已于 2026-12-08 轻量化精简中整体移除，重型 DAG 计划状态机已于 2026-12-12 任务规划双轨解耦重构中移除。

| 评审意见                       | 处理                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------- |
| 伴随文件不全 / 缓存失效        | ✅ 补全伴随文件、引入复合哈希和二级索引（M3 §3.5）                                |
| 多进程并发竞态                 | ✅ WAL、账本统一写入、plan 单点写入（M3、M7）                                     |
| 进程内子智能体                 | ❌ 保留子进程（理由见 M7）                                                        |
| Turf 坐标系陷阱                | ✅ CRS 守卫（M4）                                                                 |
| geotiff.js 能力越界            | ✅ 收缩边界并设像元上限（M4）                                                     |
| bashAllowlist 注入             | ✅ 元字符拦截 + 参数拆分匹配（M10）                                               |
| 未标注注解工具的默认策略       | ❌ 维持默认放行（用户决策），通过 rules 配置区分                                  |
| 核实 `main()` 签名           | ❌ 无需处理：已从 `main.d.ts` 核实                                              |
| 地理资产账本                   | ✅ 采纳为内部账本核心（M3）；dataRole 和 bandSemantics v1 不自动推断              |
| 视觉核验闭环                   | ✅ 轻量版 `geo_view` + 图像预算（M5）                                           |
| 先勘查后规划                   | ✅ 三阶段流程（M6）                                                               |
| 单独的领域护栏层               | ❌ 不单独分层；检查放进工具内部（CRS 守卫、勘查时的有效率警告），再配合提示词约束 |
| 分块 / codemode / 异步演进位   | ✅ 写入 §11                                                                      |
| 轻量指标字段                   | ✅ M6、M13、M16                                                                   |
| 记忆增加传感器/区域分类        | ❌ 由 `datasets.md` 覆盖                                                        |
| 纠正：tool call 不会自动重试   | ✅ M2（修正 v1 文档中的错误描述）                                                 |

---

## 附录 B · v3 变更清单（TUI → Web）

| 项               | 变更                                                                                                                                                                                                                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 交互形态         | 取消 TUI 专属开发；新增 `rspi web`；Pi 自带的 TUI 只留作调试                                                                                                                                                                                                                                                                                       |
| 仓库             | 新增 `packages/server`、`packages/web`、`packages/protocol`；删除 `cli/serve`                                                                                                                                                                                                                                                                |
| 接口层           | M14 改为 Web 后端，新增 M15 Web 前端，原 M15 可观测改为 M16                                                                                                                                                                                                                                                                                          |
| UI 状态推送      | 删除 widget 和 entry renderer；改为 `rspi-*` 条目（`entry_appended`）+ `tool_execution_update` + 扩展 UI 子协议                                                                                                                                                                                                                                |
| 审批             | 通过 Web 弹窗处理，不设超时，断线重连后再次弹出                                                                                                                                                                                                                                                                                                      |
| 断线             | 事件环形缓冲 + `get_entries { since }` 恢复；空闲 TTL 回收                                                                                                                                                                                                                                                                                         |
| 影像显示         | OpenLayers 直读 COG/小 GeoTIFF；大的非 COG 文件用概览图 + 窗口视图                                                                                                                                                                                                                                                                                   |
| 风险             | 新增 §10 第 12–15 项                                                                                                                                                                                                                                                                                                                               |
| 演进位           | 新增：地图与对话联动、多用户部署、后端瓦片服务                                                                                                                                                                                                                                                                                                       |
| 已核实的 Pi 事实 | RPC 扩展 UI 支持 `select/confirm/input/editor`（对话框）和 `notify/setStatus/setWidget/setTitle/set_editor_text`（单向通知），其中 `setWidget` 只支持字符串行；`pi.appendEntry()` 会产生 RPC `entry_appended` 事件且不进入模型上下文；`get_entries` 支持 `since` 游标；`@earendil-works/pi-web-ui` 停在 0.75.3，没有跟进 1.x，不采用 |
