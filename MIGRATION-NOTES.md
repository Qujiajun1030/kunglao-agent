# kunglao-agent → Pi 移植笔记（Claude Code → Pi Coding Agent）

本文档记录 kunglao-agent 从 Claude Code 插件移植为 Pi 包（`kunglao-agent-pi`）时的
全部构造映射、保真范围与运行时设计，供后续维护者核对。

## 1. 构造映射表：Claude Code → Pi

| Claude Code 构造 | Pi 等价物 | 说明 |
|---|---|---|
| `.claude-plugin/plugin.json`（插件清单） | `package.json`（`pi` 键） | `name/version/description/license/keywords` 平移；`pi.extensions` 指向扩展，`pi.skills` 指向 skills 目录，`pi.changelogPath` 指向 CHANGELOG |
| `.claude-plugin/marketplace.json` | **删除（退休）** | Pi 无市场发现概念；文件移入 `.claude-plugin/retired/` 留档 |
| `.claude/settings.json` hooks（UserPromptSubmit / PreToolUse / PostToolUse 等） | `extensions/kunglao-hooks.ts` 扩展桥 | 同一批 Python hook 脚本（`hooks/*.py`，字节不变）经扩展按 Pi 事件生命周期调用；workspace 根解析 + 激活交接见 §3 |
| `.claude/agents/*.md`（5 个代理定义） | `.pi/agents/*.md`（picc-subagents） | 文件名即代理类型名；frontmatter 映射：`description` 原样保留，`allowedTools`→`tools`，`disallowedTools`→`disallowed_tools`，`isolation: none` 省略 |
| `.mcp.json`（MCP 服务器注册） | `.pi/mcp.json` | 由 `init` 运行时自动生成（不入库） |
| AskUserQuestion 工具 | 直接在回复里提问 | init worker 的 pending 决策轮改为在最终回复里列出待决项 |
| `$ARGUMENTS`（skill 调用参数） | 调用参数（skill argv） | Pi skill 调用即带参 |
| Task / 子代理工具 | `Agent` 工具（picc-subagents `@ladbabynpm/picc-subagents`） | `Agent({ subagent_type: "<name>", prompt: ... })`；类型名 = `.pi/agents/` 文件名 |
| statusline（自定义状态行） | 扩展页脚 | `kunglao-hooks.ts` 扩展在页脚渲染状态行 |
| `hooks/lib_kunglao.py` 等 Python 钩子 | **不改变** | hooks 桥接层只做事件转发，Python 侧完全不动 |
| skills 的 `argument-hint` 等 Claude frontmatter 字段 | Pi skill frontmatter 约定 | 正文 prose 按 Pi 习惯微调，contract 注释块与文件契约不变 |

## 2. 逐文件代理转换

5 个 Claude Code 代理定义 → `.pi/agents/`，正文逐字保留（仅 frontmatter 转换 + 顶部
新增一行 Runtime 注记）：

| 上游文件 | Pi 类型 | tools 映射 |
|---|---|---|
| `agents/kunglao-worker.md` | `kunglao-worker` | `tools: "*"`（broadest needs） |
| `agents/kunglao-init-worker.md` | `kunglao-init-worker` | `tools: "*"`（broadest needs） |
| `agents/kunglao-redteam.md` | `kunglao-redteam` | curated：`read, glob, grep, bash` + MCP 条目原样（WebFetch/WebSearch→bash，Skill 丢弃） |
| `agents/kunglao-settler.md` | `kunglao-settler` | curated：`read, glob, grep, bash, write`；`disallowed_tools` 保留 Edit + MCP denylist 条目 |
| `agents/verdict-scorer.md` | `verdict-scorer` | curated：`read, glob, grep, bash, mcp__sequential-thinking__sequentialthinking`；`disallowed_tools` 保留 Write/Edit + MCP denylist 条目 |

工具名映射规则：Read→read、Glob→glob、Grep→grep、Write→write、Edit→edit、Bash→bash；
WebFetch/WebSearch→bash（Pi 无对应工具，模型经 bash 取网）；Skill→丢弃；
`mcp__*` 条目原样保留（如 `mcp__sequential-thinking__sequentialthinking`）。
NotebookEdit 丢弃（无 Pi 等价物）。**上游 `agents/` 原文件保留不动，作为 Claude Code
遗产**；`.pi/agents/` 是 Pi 原生副本。

## 3. hooks 桥接扩展的 workspace 根解析 + .hook_state.json 交接

Pi 没有 Claude Code 的 `.claude/settings.json` per-workspace hook 文件。`extensions/
kunglao-hooks.ts` 承担桥接：

1. **workspace 根解析**：扩展从当前 cwd 向上走（逐级到 git 根/文件系统根），命中
   首个含 `analysis_state.txt` 或 `.hook_state.json` 的目录即认定为 workspace 根；
   向后兼容：也认 `claim-register.yaml` + `bins/` 的旧布局。解析结果缓存在进程内，
   避免每个事件重复 walk。
2. **激活交接 `.hook_state.json`**：`init`（`kunglao-init.py`）在 scaffold 末尾写
   `.hook_state.json`，声明 workspace 根、armed hooks 列表与激活代次。扩展在
   `session_start` 时读它：armed 且代次匹配才真正武装对应 Python hook（经
   `uv run --project <skill_root> python hooks/<name>.py ...`，stdin 传 JSON 事件，
   stdout JSON 决策回流）。未武装/代次过期则事件放行直通，不阻断 Pi 本体行为。
   这保证：hook 激活是编排器专属（worker 不得自激活），且 CLI 与 agent 双通道
   共享同一激活态。
3. 决策回流：`PreToolUse` 类钩子返回 deny/allow；`PostToolUse`/`UserPromptSubmit`
   类钩子只做观测（写 `runs/` 状态、拦读屏障），不阻断。

## 4. 保真范围（byte-for-byte，不动）

- `scripts/`（313 个 Python 文件）——引擎全部；
- `hooks/`（29 个 Python hook 脚本）——行为不变，仅调用方从 Claude settings 换成扩展；
- `skills/` 的 SKILL.md 正文与契约注释块（`<!-- contract: ... -->`）；
- `references/`、`templates/`、`schemas/`、`rules/`、`tools/`；
- `pyproject.toml`、`uv.lock`、`.python-version`、`conftest.py`；
- 原始 `agents/*.md`（5 个，Claude Code 遗产原样）。

## 5. 新增/变更文件清单

- `package.json`（新增）—— Pi 包清单，`pi` 键声明扩展与 skills；
- `.pi/agents/`（新增，5 个）—— Pi 原生代理定义；
- `README-Pi.md`（新增）—— Pi 版快速上手（中文为主，英文速览）；
- `extensions/kunglao-hooks.ts`（新增，lead 侧）—— hook 事件桥接扩展；
- `.claude-plugin/retired/marketplace.json`（移入）—— Claude Code 市场发现
  退休，历史留档；**`plugin.json` 留在原位**——引擎仍把它当活数据源
  （`mcp_probe.plugin_declared_servers` 读取 camoufox-reverse 注册命令），
  `mcp_probe` 同时带 retired 回退读取，双保险；
- `scripts/hook_activation.py`、`scripts/kunglao-init.py`、
  `scripts/kunglao_upgrade.py`、`scripts/hooks_selfcheck.py`、
  `scripts/mcp_probe.py`（lead 侧手术）—— 运行时探测
  （`KUNGLAO_RUNTIME=pi` / `PI_CODING_AGENT*` 环境变量）：Pi 下
  `.claude/settings.json` 写入全部跳过，agents 部署到 `.pi/agents/`，
  MCP scaffold 镜像到 `.pi/mcp.json`，approval 面在 Pi 下原生通过；
- `skills/subcommands.yaml`、`SKILL.md`（根）、`README.md`、
  `scripts/README.md` —— 命令形式 `/kunglao-agent:*` → `/skill:kunglao-agent:*`。

## 6. 歧义与待确认项（不猜，报给 lead）

- **verdict-scorer 的 `Bash(python scripts/kunglao_wait.py:*)`**：Claude 语法是
  作用域限定 bash（只许跑 wait 脚本）。Pi 的 `bash` 无作用域概念；已按"curated
  list"放入 `tools: bash`，作用域约束退化为 prose 约束（正文仍写明只跑
  `kunglao_wait.py`）。若 picc-subagents 支持 ext 粒度选择器可收紧，但未验证。
- **settler 的 `disallowed_tools`**：原文 denylist 里 NotebookEdit/WebFetch/WebSearch
  无 Pi 等价物已丢弃；Edit 与 MCP 条目保留。若后续 picc-subagents 校验器拒绝
  `mcp__*` 通配条目，需对齐选择器格式。
- **`tools: "*"` 的两个 worker**：按任务要求取最宽；如需收紧到 curated list，
  与上游 allowedTools 逐条映射即可（同 redteam 规则）。
- **`verdict-scorer` 上游 extra frontmatter**（`triggers.pipeline_order`、
  `intent.must_any`）：picc-subagents 无对应字段，已丢弃；编排器侧的派发门
  （pipeline order）需在扩展/编排层另行实现。
- **rollout 定时器**：`CronCreate`/`CronDelete` 已映射为 Pi `Agent` 工具的
  `schedule` 参数（一次性后台唤醒）与 FleetView 停止；上游 `rollout-timer-wake.json`
  契约不变。
- **Windows 环境测试噪声**：`test_statusline_assembly_212`（GBK 解码）与
  `test_entry_registration_416`（子进程 stdout GBK 解码）在 Windows 本机失败，
  上游 CI（Linux）应通过——环境问题，非迁移回归。
