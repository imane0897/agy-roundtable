# Roundtable · AGY × Codex

一个原生 **Antigravity (AGY) MCP App 插件**，在右侧辅助面板中提供 **你 × AGY × 本地 Codex CLI** 三方圆桌会议室，同屏展示三方发言与实时思考轨迹。

## 核心能力

- **默认 AGY 无头（Headless）后台会话 + 独立选模型与思考强度**：
  - 默认以**无头后台**模式运行：每次 AGY 发言均在同项目下启动独立后台会话，完成后由 `Stop` 钩子自动归档，不污染左侧主会话；
  - 支持在面板浮层中独立切换 **AGY 模型**（`跟随主会话` / `Gemini Neon` / `Gemini Carbon` / `Gemini Helium` / `Gemini Hydrogen` / 自定义 slug）与 **思考强度**（`Low` / `Medium` / `High` / `XHigh`），通过 `PreInvocation` 零 token 路由到目标模型执行；
  - 实时展示 AGY 执行步骤，支持以只读方式参考主会话背景；也可随时切换为「左侧主会话」模式。
- **默认并行独立回答 + 多轮自动轮流交锋**：
  - 抛出议题后，后台同时调起本地 `codex exec`（支持多轮 `resume` 续接上下文）与 AGY，双方互不可见、避免观点锚定；
  - 支持在协作浮层中选择 **并行独立 / AGY 先答 / Codex 先答** 与 **自动轮流轮数**（`1 / 2 / 3 / 5 轮`），或通过底部 **「轮流」** 按钮基于当前上下文随时开启多轮交替交锋；
  - 轮流进行中在底部呈现进度条，支持 **暂停 / 继续 / +1 轮 / 结束**、**随时插话接管**，以及双方达成一致时通过 `[CONSENSUS]` 自动提前收尾；另提供一键 **「互评」** 展开单轮并行互评。
- **面板内实时切换 Codex 模型、推理强度与读写权限**：
  - 自动读取本地 `~/.codex/models_cache.json` 可用模型列表，支持自定义模型 slug 与推理强度（`Low` / `Medium` / `High` / `XHigh`）；
  - 可视化三卡片切换沙箱权限：**只读**（`read-only`，默认防并发改文件冲突）、**工作区可写**（`workspace-write`）、**完全权限**（`danger-full-access`）。
- **长对话阅读与交互优化**：
  - 支持 **群聊时间线** 与 **并排对照（PK）** 一键切换，自适应 Antigravity 浅色（Warm Paper）与深色（Warm Obsidian）主题；
  - 支持历史轮次智能折叠（长房间默认渲染最新 25 轮并按需展开）、`⌘K` 全文搜索与按角色筛选、浮动 `#轮次` 快速跳转、卡片一键 **引用追问**、代码块一键复制、横向滚动表格与 Markdown 纪要导出。
- **工作目录默认跟随主会话**：
  - 自动按对话绑定房间并同步当前工作目录，过滤后台子 Agent 干扰；也可在设置抽屉中一键切换已打开项目或手动指定目录。

## 目录结构

```text
agy-roundtable/
├── plugin.json                # AGY 插件清单
├── mcp_config.json            # MCP Server 启动配置
├── hooks.json                 # SessionStart / PreInvocation / Stop 钩子
├── assets/logo.svg            # 光学双尺寸自适应插件图标
├── bin/start-server.sh        # 兼容 GUI PATH 的启动脚本
├── hooks/run_hook.py          # 生命周期钩子（上下文同步 + 零 token 模型路由 + Stop 兜底）
├── rules/AGENTS.md            # 圆桌协作规则
├── skills/roundtable/SKILL.md # 圆桌引导技能
├── src/
│   ├── shared/types.ts        # 前后端共享协议类型
│   ├── server/                # MCP Server + Codex 流式执行器 + 状态存储
│   └── ui/                    # React + @modelcontextprotocol/ext-apps 单文件面板
└── tests/
    └── integration.test.mjs   # 端到端协议、Hook 与 Codex 集成测试
```

## 前置要求

- Node.js >= 20
- Python 3
- 本地已安装并登录 [Codex CLI](https://github.com/openai/codex)（`codex` 在 `PATH` 中可用）

## 安装与构建

```bash
git clone https://github.com/imane0897/agy-roundtable.git
cd agy-roundtable
npm install
npm run build
```

将本目录软链（或复制）到 Antigravity 插件目录：

```bash
ln -sfn "$(pwd)" ~/.gemini/config/plugins/roundtable
```

完成后在任意 Antigravity 对话右上角 **`+`** 菜单点击 **Roundtable**，或直接对 AGY 说「打开圆桌会议」即可使用。

## 开发与测试

```bash
npm run typecheck
npm run build
npm test
```
