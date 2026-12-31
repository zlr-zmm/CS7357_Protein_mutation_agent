# CS7357_Protein_mutation_agent

SJTU CS7357（面向科学领域的智能算法）课程期末课程设计代码 —— **Protein code 0.3.3**：基于 [Kimi Code](https://github.com/MoonshotAI/kimi-code) 构建的蛋白质突变数据分析与三维结构探索桌面/Web 智能体。

完整使用指南、离线演示与复核步骤请直接阅读：[**`apps/desktop/course/README.md`**](apps/desktop/course/README.md)。

---

## 核心能力

- **多表联合分析**：选择在线模型后，可同时上传最多 8 张 CSV / TSV，在隔离的 Python 环境中关联、比较和汇总，生成图表和 Excel 文件。
- **工作区恢复**：自动在本机保存数据表、选区、命名中间表和分析产物。可以从历史记录恢复，也可以点击「复用工作区」在新对话中继续分析。保存内容未经加密，请妥善管理本机数据。
- **[Skill 自适应](apps/desktop/course/README.md#skill-自适应)**　Agent 可以从对话纠正中学习，也可以把成功的操作组合成独立 Skill。在新对话中输入技能名，即可按当前数据重新执行。
- **自定义多格式本地数据上传**：支持拖拽或选择本地 CSV / TSV（自动识别 UTF-8 / UTF-16 LE/BE / GB18030/GBK，跳过 `#` 注释行）、FASTA、PDB / mmCIF 及文本文件。
- **交互式分析与六种统计图表**：支持自然语言条件筛选、顶部交互式范围条（Scope Bar 单条件移除 / 一键重置）、Top-K 变体排序、缺失行检出，以及柱状图、箱线图、直方图、散点图、折线图、位点热图六种图表，支持 SVG / PNG / CSV / Markdown 报告 / JSON 完整工具记录导出。
- **三维结构可视化**：内嵌 Mol* 渲染器，支持本地 PDB/mmCIF 以及 UniProt / RCSB PDB / AlphaFold DB 公开结构的链切换、残基高亮与坐标下载。
- **实时流式体验与确定性离线复核**：在线大模型采用 SSE 实时流式输出（思考过程折叠、实时工具进度条、随时中断停止）；离线模式 100% 本机确定性计算、零外网传输，并通过独立 Python 脚本可复现核验。
- **MatVenus 开放平台与 ESMFold2 预测**：支持公开工具与计费查询、对话或一键提交 ESMFold2 三维结构预测（支持任意 UniProt 登录号或直接输入氨基酸序列）以及实时任务状态跟踪。

---

## 快速开始

使用 Node.js 24.16.0 和 pnpm 10.33.0 构建。离线复算仅依赖 Python 3.8 及以上版本的标准库。

### 1. 安装依赖

```sh
pnpm --filter kimi-code-app... install --frozen-lockfile --ignore-scripts
(cd apps/desktop/course && npm ci && npm run prepare:python)
```

### 2. 构建前端界面与 Agent 引擎

```sh
pnpm -C apps/desktop run build:course
```

> 该命令会依次构建 Vue + Vite 课程界面（`KIMI_COURSE=1 vite build`）以及 `apps/desktop/course/build.mjs`（编译 `dist/engine.mjs`、`dist/permissions.cjs` 与 `dist/molstar.js`）。

### 3. 运行桌面端或 Web 端

- **启动 Electron 桌面应用**：
  ```sh
  npm --prefix apps/desktop/course start
  ```
- **仅启动本地 Web 服务**（默认监听随机本地端口并输出访问地址）：
  ```sh
  npm --prefix apps/desktop/course run web
  ```

### 4. 打包 Apple Silicon macOS 应用（可选）

```sh
cd apps/desktop/course
node package-mac.mjs
```

默认输出本机临时签名的 `apps/desktop/course/dist/Protein code.app`。

### 5. 运行测试与可复现核验

```sh
cd apps/desktop/course
npm test                                    # 全量单元测试
node tests/gemini-demo.mjs --replay evidence/gemini   # 本机回放四轮对话，无需模型账号
python3 -B tests/verify-course.py evidence/demo --gemini evidence/gemini
node tests/smoke.mjs                        # 可选，启动 Electron 做端到端检查
python3 tests/reproduce.py evidence/session.json  # 独立 Python 复算 GB1 统计与直方图
```

---

## 模型 API 配置（自配 OpenAI / Anthropic 兼容接口）

应用默认以**离线工具**模式启动，点击左下角模式按钮或首页「配置模型 API」即可进入设置面板，自行填写自己的大模型 API：

- **支持协议**：`OpenAI 兼容`（`/chat/completions`）与 `Anthropic 兼容`（`/v1/messages`）
- **内置快捷预设**：`DeepSeek`、`Kimi (Moonshot)`、`OpenAI`、`Anthropic`、`Ollama 本地`
- **必填字段**：协议、Base URL、模型 ID、API Key（可选显示名称；Ollama 本地可填任意占位符如 `ollama`）
- **连接测试与本地安全持久化**：
  - 点击 **「测试连接」** 发送极轻量探测（10 秒超时），即时反馈延迟或具体错误提示；
  - 点击 **「保存并启用」** 后配置持久化在本机 `provider-config.json`（严格 `0600` 权限，仅当前系统用户可读），前端仅显示脱敏预览（如 `sk-***abcd`）；
  - 后续修改模型 ID、Base URL 或显示名称时，API Key 栏留空即可沿用已保存密钥；
  - 点击 **「清除配置」** 可一键删除本地配置文件并切回离线模式；
  - 也支持通过环境变量 `PROTEIN_API_KEY`、`PROTEIN_API_BASE_URL`、`PROTEIN_API_MODEL`、`PROTEIN_API_PROTOCOL`（默认 `openai`）提供默认配置。

---

## MatVenus 开放平台与 CLI 安装（重要）

> **注意**：使用 MatVenus 开放平台的**账号登录、ESMFold2 三维结构预测任务提交与任务状态查询**功能，**必须先在本机自行下载并安装官方 MatVenus CLI**。本应用已移除应用内开放平台 API Key 填写入口；匿名查看开放平台公开工具目录与公开计费无需登录 CLI。

安装与登录步骤（需要 **Node.js 18 或更高版本**）：

```sh
# 1. 全局安装官方 MatVenus CLI（需 1.0.1 及以上正式版）
npm install -g @matwings/matvenus-cli

# 2. 核对版本
matvenus --json --version

# 3. 终端登录（按提示在浏览器完成授权）
matvenus login

# 4. 验证登录状态
matvenus --json auth status
```

完成后回到 Protein code 设置面板展开 **「MatVenus 开放平台 CLI」**，点击 **「联网检查」** 或 **「刷新」**，确认显示「CLI 已登录」及版本号即可使用。

---

## 仓库结构

```text
.
├── apps/desktop/
│   ├── course/                 # Protein code 后端服务、Agent 编排、工具、技能、Electron 入口与测试
│   │   ├── README.md           # 详细使用指南、离线演示与完整验证说明
│   │   ├── provider.mjs        # 自配模型 API 持久化（0600）与连接探测
│   │   ├── engine.ts           # 基于 Kimi Core 的流式/工具执行引擎
│   │   ├── agent.mjs           # 多步工具调度、知识问答与离线规则编排
│   │   ├── server.mjs          # 本地 HTTP / SSE 服务
│   │   ├── tables.mjs          # 通用表格解析、自然语言分析与上位效应位点拆分
│   │   ├── analysis.mjs        # 确定性统计、Top-K 排序与六种图表数据生成
│   │   ├── tools/              # UniProt / RCSB / AlphaFold / Europe PMC / MatVenus CLI / 文件解析
│   │   ├── skills/             # 各能力 SKILL.md 定义
│   │   ├── data/               # 内置 GB1 课程数据集（8,733 条记录）
│   │   ├── public/structure/   # 内置 1PGA 参考结构
│   │   └── tests/              # 单元测试、Playwright 冒烟测试与 Python 复核脚本
│   └── src/renderer/course/    # Protein code Vue 3 交互界面、图表、3D Mol* 与设置弹窗
├── packages/                   # 复用的 Kimi Core（LLM 协议栈、执行循环、工具执行器、技能解析）
├── LICENSE                     # 项目 MIT 许可证
└── LICENSE.kimi-code           # 上游 Kimi Code (Moonshot AI) MIT 许可证归属
```

---

## 开源许可与致谢

- 本项目基于 [Kimi Code](https://github.com/MoonshotAI/kimi-code) 二次开发，保留上游 MIT 许可声明于 [`LICENSE.kimi-code`](LICENSE.kimi-code)。
- 课程项目新增与修改代码采用 MIT License，详见 [`LICENSE`](LICENSE)。
