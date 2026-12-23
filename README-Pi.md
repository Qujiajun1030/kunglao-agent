# kunglao-agent · Pi 版快速上手

> kunglao-agent 的 Pi Coding Agent 移植版。它把一个恶意样本（或任意逆向目标）收敛成
> **字节级可证明、经独立盲验证的事实库**：收敛循环 + 机械 oracle + maker-checker 分离 +
> 在线 RL 策略。Python 引擎保留上游主体，部分脚本加入了 Pi 运行时适配。Pi 侧新增
> hook 桥接扩展与 `.pi/agents/` 代理定义。

## 版本基线与配置边界

`config/pi-baseline.json` 记录 Windows 开发环境的精确对照版本。它用于检查差异，不会安装依赖、降级全局 Pi 或拦截启动。当前 Pi 版本的 Node 要求为 `>=22.19.0`，项目的 Python 要求为 `>=3.10`。基线比最低版本更严格。

在项目根目录使用 Node 运行 `node scripts/pi-environment.mjs --strict > pi-environment.json`，在控制台的“环境信息”选择生成的 UTF-8 文件。严格模式下四项版本有差异或未检测到时退出码为 1，仍会输出报告。去掉 `--strict` 仅查看。报告内的基线随生成时间固定，不会随页面刷新更新。

检查器从 PATH 上第一个 Pi 启动器附近的 npm 包清单读取版本，非标准安装可能显示未检测到。Python 取仓库的 `.venv`，uv 取 PATH。只有 `.pi/settings.json` 按运行命令的当前目录检查，因此从其他工作目录调用同一个脚本时，可区分项目环境与目录配置。只检查本目录的 JSON 格式及常见绝对路径，不推断上级目录、全局设置、信任或插件加载状态。

公共版本声明与 `uv.lock` 由 Git 管理，Python 依赖一致性可用 `uv lock --check --offline` 核对。根 npm 清单未声明运行依赖，当前没有 npm 锁文件。版本基线不锁定全局 Pi 的传递依赖。个人配置、授权、插件安装目录和环境报告留在本机。不要复制个人凭据或将开发机路径写进公共配置。

## 查看操作记录

控制台默认打开“会话概览”。它只回答当前会话的状态、记录范围、活动分布、最近异常和任务入口。示例会话通过空状态中的按钮主动打开，不与真实统计混合。顶部的“自动跟随”会优先选择在线会话，选择器手动切换后显示“恢复跟随”，避免轮询时跳回其他会话。

“活动明细”专门用于逐条查看调用。概览中的活动柱形可进入对应时段，支持“最近一小时”与“全部”切换。历史结果缺少可靠开始时间时，不绘制虚构耗时。页面显示的累计数和保留明细会分别标注，异常中心只把当前保留的调用作为可点击明细。

从概览可进入运行诊断、任务复盘、子代理、用量和异常中心。累计结果覆盖当前采集范围，保留明细只统计页面现有记录。异常中心按超时、中断、子任务异常、工具失败、非零退出码依次归类，每条只出现一次。非零退出码不一定表示失败。

在“本地归档”手动保存统计快照。每个浏览器站点最多 20 份，仅存时间、数字和模型结束状态，不含操作明细、项目名或对话。页面重载或服务重启后可以在同一浏览器、同一端口重新查看。切换端口不会共享归档。停止 Pi 共享不删除手动保存的快照，可在页面逐份删除。

“任务复盘”按用户输入分段，默认选中主工具结果最多的一段。接入时已在运行的片段可能缺少开头，跨段回执归入原派发段。保留最近 48 段汇总和最多 300 条活动明细，明细淘汰不影响累计用量。费用只累计 Pi 提供的正数估价，显示覆盖条数。主模型结束、子任务返回和独立判题分别展示，未接入外部判题时始终标记未核验。

在 Pi 会话中输入 `/kunglao-web`，打开 http://127.0.0.1:42732/ 查看此后发生的工具调用。页面优先跟随在线会话，未接入时可主动选择示例。暂停刷新不会暂停 Pi 或监视服务。

### 运行诊断与可选持久化

在“统计与复盘 → 运行诊断”选择一到两个共享窗口。窗口按共享 ID 划分，不能推断进程起止或任务验收。首次收到快照可能晚于共享启动。心跳只更新接收时间。已结束且有可靠时间的调用按区间并集计算覆盖，分位数按最近秩计算。累计耗时含并行重叠。未归因时长不能直接归给模型。所有资源采样只覆盖监视服务进程，保留最近 360 个五秒样本。

默认使用内存。若希望服务重启后继续查看诊断，在下次启动新版服务之前设置 `KUNGLAO_MONITOR_DB` 为个人私有目录内专用 SQLite 文件的绝对路径。PowerShell 示例适用于端口 42732 空闲时。

```powershell
$env:KUNGLAO_MONITOR_DB = Join-Path $env:LOCALAPPDATA 'kunglao-observations.sqlite'
node monitor/server.mjs
```

使用支持 `node:sqlite` 的 Node.js。打开文件失败时退回内存并显示异常；SQLite 不可用时原实时页面仍可用。仅本机查看旧版运行中的服务可用 `node monitor/server.mjs --preview`，在 http://127.0.0.1:42733/#diagnostics 查看。预览按浏览器请求读取旧服务的快照，只用内存，关闭页面后不会主动轮询。

诊断最多保留 40 个共享窗口，每个最近 10,000 个调用序号。重复快照按窗口和序号合并。窗口仅含标识、时间、数值、终态和固定异常类别，不保存目标、工具名、正文或路径。JSON 导出含选中窗口、累计指标及每个窗口最近 50 条状态。文件未加密，时间和随机标识可关联会话。`/kunglao-web off` 的移除请求送达时会删除对应诊断窗口，已下载报告和浏览器手动归档独立保留。正常结束共享的记录可继续查看。截断、取消和中途接入都可能导致累计结果和终态数不一致。

### Pi 进程与模型请求

在加载新版扩展的 Pi 中启用共享，进入“运行诊断”，选择“Pi 进程与环境”或“模型请求”。已有窗口缺失的运行时数据无法历史补录。默认每 5 秒随心跳采样，退出共享即停止。当前窗口和对照窗口可分别来自新旧版本。

- Pi 资源只覆盖加载扩展的 Node.js 进程，不含进程树、容器或整台主机。CPU 按单核 100% 计，多核可超过 100%。导出中的 `runtime.cpu` 和 `samples[].cpu` 单位为 0.1%，内存为字节，耗时为毫秒。保留最近 36 个采样点。采样峰值可能漏掉间隔内的短暂尖峰。
- 环境快照包括启动包可确认的 Pi 版本、扩展包版本、Node.js 版本、系统和架构。上下文占用来自 Pi 估计，压缩后可能暂时未知。压缩事件仅计共享后的完成或失败回调。
- 请求前事件、HTTP 回调、模型回复各自计数。HTTP 回调取决于传输方式，可能包括重试响应。429 属于 4xx。没有关联 ID 时不可据此计算重试次数。回复耗时取 Pi 的 `durationMs`，首段文本延迟取收到第一条文本增量的本地时间减去消息时间戳，包含扩展传递延迟。两项均按实际有数据的回复计算均值。
- 运行诊断与导出另含上述环境字段、资源采样、累计计数、最近 32 条 HTTP 状态及最近 32 条模型回复的数字和结束类别。不会采集请求正文、响应头、模型文本、思考过程或错误原文。

### 历史和会话信息

首次接入可用 `/kunglao-web history` 主动共享当前分支的已有结果摘要及模型用量。历史按结果时间排列，缺少开始时间的条目不计入耗时统计。切换采集范围前用 `/kunglao-web off` 移除当前共享。服务不保存命令、参数正文、提示词或工具输出。

“子代理”分开展示派发和回执，后台任务在收到可关联的完成通知前显示待回执。工具数、耗时和 Token 仅在插件提供时展示。页面无法逐条显示独立子进程内的操作。“模型用量”按主会话回复汇总，单列子代理上报量。破折号表示无数据。基础技能区按注册命令列出，项目经验技能另行统计。

“经验与技能”按当前目录的 `.pi/skill-staging`、`.pi/skills` 展示最多 100 个技能子目录，按 Pi 注册来源核对加载状态。每 5 秒共享名称、状态与各技能的经验日志条数，不发送正文、命令或证据路径。条数不代表验证通过次数。新晋升或降级的技能需重新加载 Pi 后核对。历史 `.claude` 内容不会自动移动。独立运行 Python 脚本时，Pi 工作区须设置 `KUNGLAO_RUNTIME=pi`。

`/kunglao-web off` 停止共享并移除当前会话。服务仅监听本机，同机其他程序也可以访问。普通退出后，操作摘要仍保留在服务内存中（最多 12 个会话，每个最近 300 条）。项目名、文件名和代理类型可能包含敏感信息。请勿转发端口，分享导出的 JSON 前请先检查内容。

Pi 交互终端在 kunglao 工作区默认显示最近 3 条操作。输入 `/kunglao-trace` 展开到 9 条或收起；其他项目用 `/kunglao-trace on` 开启。`/kunglao-trace off` 停止记录并清空面板。切换会话会重置记录。

时间为本地开始时间。`›` 执行中，`✓` 工具返回成功，`×` 工具出错，`–` 未收到完成事件。面板只显示工具名、文件名或代理类型、耗时和可用的退出码，不保存命令、正文或工具输出。文件名本身可能包含敏感信息。工具成功或本轮结束不代表任务通过检查。

## 如何判断任务是否通过检查

在 Pi 1.8.0 中，扩展在 `agent_before_settle` 事件里执行检查。请核对本轮工作区的 `.kunglao/stop-gate-result.json` 和时间戳。Pi 进程退出码为 0 也可能伴随 `blocked`。

- `passed` 表示本轮停止检查通过。
- `blocked` 表示有检查明确阻止完成。扩展最多追加一次模型请求来说明原因，这会消耗额外额度。仍被阻止时需人工复核。
- `error` 表示检查执行异常。若记录缺失、写入失败、已过期或会话取消，均不能据此认定成功。

启动提示通过 Pi 消息传递。可用 Node 26 运行 `node --test tests/pi-settlement.test.mjs`，此测试使用模拟钩子，不调用模型。

## 文档会话恢复测试

在仓库根目录用 PowerShell 7 运行。测试使用当前配置的模型，会消耗额度。它在临时目录创建两个项目，仅信任测试项目的局部配置，禁用工具和 MCP，并显式加载本仓库的桥接扩展。测试会终止自己启动的一个 Pi 子进程。输出目录保留会话和 `report.json`。

```powershell
node tests/pi-recovery.mjs "$(npm root -g)/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
```

测试先验证两个普通文档会话中已保存的编号各自可恢复、原始用户登记各出现一次。随后在其中一个项目启用工作区标记，触发手动压缩，重新打开后确认摘要保留编号，压缩提示只出现一次。测试范围不含外部工具写入去重、同目录多进程竞争或自动压缩的长时间运行。

## 安装

首次安装后，在目标项目中启动 Pi 并输入 `/kunglao-doctor`。也可以在终端运行下面的检查。`--no-mcp` 会阻止 Pi 在启动时连接 MCP 服务。

```bash
pi install git:github.com/Qujiajun1030/kunglao-agent
pi --no-session --no-mcp -p /kunglao-doctor
```

开发时也可以只安装本地副本。用 `pi list` 核对来源，避免同时注册本地和 Git 两个副本。

```bash
pi install ./path/to/kunglao-agent-pi
```

Pi 可注册 6 个 `/skill:` 命令。子代理依赖独立的 picc-subagents 扩展。0.1.3 版按当前项目及用户级目录发现角色。仅安装 Pi 包时，空白项目不会自动继承包内的 5 份角色定义。请在目标项目核对 `/agents` 中的角色列表。

### 如何读诊断结果

- `Skills 6/6` 统计当前 Pi 注册的命令。`uv` 检查 PATH 中的文件位置，未执行 Python。
- `Agent missing` 表示未注册该工具。若需要多代理，核对 `pi list` 中的 `@ladbabynpm/picc-subagents`。`inactive` 表示工具存在但当前未启用。`role files` 统计当前项目和用户目录里的角色文件，实际可用角色以 `/agents` 为准。
- `MCP user` 和 `MCP project` 分别检查用户配置和 `.pi/mcp.json` 的基本结构。`missing` 表示该层没有配置，`invalid` 是可疑条目数，`disabled` 是显式禁用数，`overrides` 是仅修改用户级设置的条目数。诊断不显示配置值，不执行其中的命令。Pi 默认忽略未信任项目的配置，旧版 `.mcp.json` 也不会自动生效。
- 需要连接验证时，先审阅配置，再用 `/mcp` 查看当前会话状态，或用 `pi mcp list --json` 查看文件配置的连接结果。后者可启动已启用的服务器，不加载扩展。

### 更新与卸载

更新包后，已有工作区需要另行检查。Pi 会话内可使用 `/skill:kunglao-agent-upgrade` 并带上工作区路径和 `--dry-run` 预览。在独立 PowerShell 中调用升级脚本前，请在当前进程设置 `$env:KUNGLAO_RUNTIME='pi'`。工作区沿用 `CLAUDE.md` 保存版本号，请保留该文件。

实际升级会补齐缺失配置，保留已有配置，并按包内版本刷新 5 个同名角色文件。自定义角色请另取文件名。同版本也可修复缺失文件，修复前请先提交或暂存工作区改动。升级完成后重启 Pi，用 `/kunglao-doctor` 核对当前会话。Pi 默认不提供 `skill-create`，缺少该工具时跳过自动创建，已有技能仍可加载。

Git 安装可用 `pi update git:github.com/Qujiajun1030/kunglao-agent` 更新。退出当前会话后重启，再运行诊断。卸载时运行 `pi remove git:github.com/Qujiajun1030/kunglao-agent` 并用 `pi list` 复核。其他独立安装的包需单独管理。

Windows 检出时报 `Filename too long` 时，可在新开的 PowerShell 窗口临时启用 Git 长路径支持。关闭窗口后设置失效。也可在较短的路径检出并按本地副本安装。

```powershell
$env:GIT_CONFIG_COUNT='1'
$env:GIT_CONFIG_KEY_0='core.longpaths'
$env:GIT_CONFIG_VALUE_0='true'
pi install git:github.com/Qujiajun1030/kunglao-agent
```

### 安装回归测试

在仓库根目录运行 `node tests/pi-installation.mjs "$(npm root -g)/@earendil-works/pi-coding-agent/dist/bundle/cli.js"`。可选第二个参数是已下载的 picc-subagents 扩展入口路径。测试使用临时 Pi 配置和本地示例 MCP 服务，无需模型。输出的临时目录保留用于复核。

### 文档协作测试

在 Windows PowerShell 7 中从仓库根目录运行以下命令。使用已配置模型的 Pi 1.8.0，测试会消耗模型额度。请避免同时全局加载另一份 picc-subagents。脚本在当前目录创建独立测试目录并保留报告，建议从仓库外运行测试以免提交临时产物。

```powershell
$runner = (Resolve-Path ./tests/pi-docs/run.ps1).Path
Push-Location ..
try {
  npm install --prefix ./pi-doc-check --ignore-scripts --legacy-peer-deps --no-audit --no-fund @ladbabynpm/picc-subagents@0.1.3
  & $runner -PluginDirectory ./pi-doc-check/node_modules/@ladbabynpm/picc-subagents
} finally { Pop-Location }
```

`discovery.json` 记录项目与空目录的角色发现结果。`report.json` 检查三个读取会话的运行时间重叠、复核总数 28 和取消回调。`negative.txt` 在主模型通过 Agent 工具正确转达错误文档的 FAIL 后生成。测试角色为 doc-reader 和 doc-checker，仓库内的五个角色只解析配置。测试依赖 0.1.3 的内部管理器接口，升级后需复测。

## 前置条件

- **uv**（Python 3.10+）——引擎全部走 `uv run`，不裸 pip。
- **RE 工具链（与上游同一套）**：Ghidra / IDA（视 lane）、MCP 服务器 `ghidra` 与
  `sequential-thinking`；web lane 另需 `camoufox-reverse`。
- **VM 通道**（仅动态 lane，T2/T3）：VMware + `vmr-shell`，或 ssh/docker 控制面 ——
  样本永远在 VM 里跑，绝不在宿主机执行。

## 工作流

```bash
# 1) 初始化工作区（type-aware + 工具链门禁）
/skill:kunglao-agent-init ~/cases/my-target --type windows

# 2) 启动收敛分析（写入 claim-register，编排器自动跑循环）
/skill:kunglao-agent-analysis ~/cases/my-target
```

首次运行请人工核对角色可用性和本轮停止记录。文档协作测试不覆盖所有业务角色。

交付物：

- `claim-register.yaml` —— 声明式 claim 账本；
- `facts/` —— 带 frontmatter 契约、字节锚定的事实文件（`F<NNN>-<slug>.md`）；
- `evidence/_index.json` —— 事实 → 原始 artifact 的路径 + sha256 索引（可复算）。

## 与上游 Claude Code 版的差异

| Claude Code 版 | Pi 版 |
|---|---|
| `.claude/settings.json` hooks | `extensions/kunglao-hooks.ts` 扩展桥接（同一批 Python hook 脚本，经 uv 调用） |
| `.claude/agents/*.md` | `.pi/agents/*.md`（picc-subagents，文件名即代理类型名） |
| `.mcp.json` | `.pi/mcp.json`（init 时自动生成） |
| AskUserQuestion 工具 | 直接在回复里提问（init worker 的 pending 决策轮） |
| skill 调用 | `/skill:` 前缀命令 |
| `$ARGUMENTS` | 调用参数（skill argv） |
| Task / 子代理工具 | `Agent` 工具（picc-subagents，分发 `subagent_type`） |
| statusline | 扩展页脚状态行 |

技能正文按 Pi 习惯做了 prose 调整（frontmatter 的 `argument-hint` 等 Claude 专属字段
改为 Pi 的 skill frontmatter 约定），文件契约、契约注释块（`<!-- contract: ... -->`）、
hooks 行为均保持不变。

## 安全声明（来自上游 README，原样保留）

> Authorized analysis only. You are responsible for defining and enforcing
> the allowed scope; sandbox boundaries reduce risk but never replace host
> isolation; the software is provided "AS IS".

只分析你获得授权的目标；VM 红线不变——样本绝不在宿主机执行，静态-only 的 `local`
通道同样受此约束。

---

## English quickstart

Install with `pi install git:github.com/Qujiajun1030/kunglao-agent` or use a local checkout with `pi install ./path/to/kunglao-agent-pi`. Run `pi --no-session --no-mcp -p /kunglao-doctor` for a local diagnostic.

Prereqs: uv (Python 3.10+), the same RE toolchain as upstream (Ghidra/IDA, MCP servers
`ghidra` + `sequential-thinking`; `camoufox-reverse` for web), and a VM channel
(VMware + vmr-shell) for dynamic lanes.

Workflow: `/skill:kunglao-agent-init <workspace> --type windows` →
`/skill:kunglao-agent-analysis <workspace>` → leave it running. Deliverables:
`claim-register.yaml`, `facts/`, `evidence/_index.json`.

Differences vs upstream: hooks bridged by `kunglao-hooks.ts`; agents at `.pi/agents/`;
MCP at `.pi/mcp.json` (auto-generated by init); AskUserQuestion replaced by direct
questions in-reply; skills invoked as `/skill:` commands; `$ARGUMENTS` removed;
Task → the picc-subagents `Agent` tool; statusline → extension footer.

Safety (verbatim from upstream): authorized analysis only; you define and enforce the
allowed scope; sandbox boundaries reduce risk but never replace host isolation;
provided "AS IS".
