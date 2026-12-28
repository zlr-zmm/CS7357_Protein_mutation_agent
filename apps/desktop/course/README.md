# Protein code 0.2.6

在 Apple Silicon Mac 上通过 `node package-mac.mjs` 打包生成 **`Protein code.app`** 后双击即可启动（或从源码直接运行 `npm start`）。打包应用使用本机临时签名，未经 Apple 公证。

本项目对应两项课程工程方向：

- **方向二 · 蛋白质突变数据分析 Agent**　用自然语言调用本地工具，核查表格、筛选记录、Top-K 变体排名、分组统计、生成报告。展开回复下方的工具记录，可核对参数和实际返回值。
- **方向三 · 蛋白质适应度交互探索平台**　在同一对话里追加条件、切换图表、临时查看子集，并将图片和统计表导出。通用分析接受自带的 CSV / TSV（自动识别 UTF-8 / UTF-16 / GB18030）与 FASTA。GB1 是内置教学案例。

## 运行模式与模型 API 配置（自行填写 API）

点击输入框左下角显示当前模式名称的按钮打开「运行模式与模型 API 设置」，支持三种模式：

| 模式 | 适用范围 |
| --- | --- |
| **在线大模型（自配 API）** | 使用你自己填写的 OpenAI 兼容或 Anthropic 兼容 API 进行多步推理、流式回复、工具调用与科学解释。 |
| **联网工具** | 直接查询 UniProt、RCSB PDB、AlphaFold DB、Europe PMC 文献、公开网页或 MatVenus CLI，不消耗语言模型额度。 |
| **离线工具** | 100% 本机确定性统计、排序、绘图与本地结构查看，零外网传输，适合私有数据与离线复核。 |

### 如何填写模型 API

在设置窗口的 **「模型 API 配置」** 区域中，可以直接点击一键预设（`DeepSeek`、`Kimi (Moonshot)`、`OpenAI`、`Anthropic`、`Ollama 本地`）或手动填写以下四项：

- **协议**：选择 `OpenAI 兼容`（`/chat/completions`）或 `Anthropic 兼容`（`/v1/messages`）
- **Base URL**：服务端点基础地址
- **模型 ID**：要调用的模型名称
- **API Key**：你的 API 密钥（可选填自定义显示名称）

常见配置示例：

| 服务商 | 协议 | Base URL | 示例模型 ID | 说明 |
| --- | --- | --- | --- | --- |
| DeepSeek | `OpenAI 兼容` | `https://api.deepseek.com/v1` | `deepseek-chat` / `deepseek-reasoner` | 支持流式输出与思考过程折叠 |
| Kimi (Moonshot) | `OpenAI 兼容` | `https://api.moonshot.cn/v1` | `kimi-k2-0905-preview` | 支持多轮工具调用 |
| OpenAI | `OpenAI 兼容` | `https://api.openai.com/v1` | `gpt-4.1-mini` | 兼容标准 Chat Completions |
| Anthropic | `Anthropic 兼容` | `https://api.anthropic.com` | `claude-sonnet-4-5` | 自动追加 `/v1/messages` |
| Ollama 本地 | `OpenAI 兼容` | `http://127.0.0.1:11434/v1` | `qwen2.5:14b` | API Key 可填任意占位符如 `ollama` |

- **测试连接**：点击「测试连接」会向目标地址发送一次极轻量探测（10 秒超时），返回延迟或具体排错提示（如 401 密钥无效、404 模型不存在、无法连接等）。
- **本地持久化与权限**：点击「保存并启用」后，配置会保存在本机用户目录的 `provider-config.json`（桌面端位于 `~/Library/Application Support/Protein code/provider-config.json`，文件权限严格设为 `0600`，仅当前本机用户可读）。前端界面永远不会回显完整明文密钥，只展示脱敏预览（如 `sk-***abcd`）。
- **免重输密钥更新**：保存后如需切换模型 ID、Base URL 或显示名称，API Key 栏留空即可自动沿用已保存密钥。
- **一键清除 / 登出**：点击「清除配置」会立即删除本地 `provider-config.json` 并切回离线模式。
- **环境变量回退（可选）**：未在界面保存配置文件时，也支持通过启动环境变量 `PROTEIN_API_KEY`、`PROTEIN_API_BASE_URL`、`PROTEIN_API_MODEL`、`PROTEIN_API_PROTOCOL`（默认 `openai`）提供默认配置。

## MatVenus 开放平台与 CLI 安装

> **重要提示**：使用 MatVenus 开放平台登录、提交计算任务（如 ESMFold2 三维结构预测）和查询任务状态，**必须先在本机自行下载并安装官方 MatVenus CLI**，应用内不再提供开放平台 API Key 填写入口。匿名浏览开放平台公开工具目录与公开价格无需安装或登录 CLI。

### 安装与登录步骤

1. **环境要求**：已安装 Node.js 18 或更高版本（支持 macOS / Linux x64 & arm64、Windows x64）。
2. **安装官方 CLI**：在终端运行
   ```sh
   npm install -g @matwings/matvenus-cli
   ```
3. **核对版本**（需 `1.0.1` 及以上正式版）：
   ```sh
   matvenus --json --version
   ```
4. **终端登录**：运行以下命令并按提示在浏览器中完成授权
   ```sh
   matvenus login
   ```
5. **验证登录状态**：
   ```sh
   matvenus --json auth status
   ```
6. **回到 Protein code 刷新状态**：打开左下角设置面板，展开 **「MatVenus 开放平台 CLI」**，点击「联网检查」或「刷新」，看到「CLI 已登录」及版本号即可使用。

### 使用 MatVenus 功能

- **查工具与计费**：选择「联网工具」或在线大模型，发送「开放平台有哪些工具？」或「开放平台上 Foldseek 怎么计费？」。价格与预冻结金额以实时目录为准，实际扣费以平台结算为准。
- **提交 ESMFold2 结构预测**：支持任意 UniProt 登录号（不限物种或是否有实验结构）或直接提供氨基酸序列。
  - 在聊天中直接发送「用 MatVenus 的 ESMFold2 预测 P04040 的三维结构」，或查完序列后追问「用 ESMFold2 预测一下」；
  - 查询蛋白序列后，也可直接点击参考序列卡片上的 **「提交 ESMFold2 预测」** 按钮一键提交；
  - 提交后会展示任务回执卡片（含任务 UUID 与实时状态），点击 **「查询任务状态」** 或发送「查询 MatVenus 任务状态 `<UUID>`」即可跟踪进度。
- **Finder 启动兼容**：桌面端会自动在常见 npm、Homebrew、NVM、fnm、Volta 目录查找已安装的 `@matwings/matvenus-cli` 正式版（仅对接正式站 `https://open.matvenus.com`）。CLI 未登录时在终端完成 `matvenus login` 后点「刷新」即可，无需重启应用。

## 两段离线演示

点击左下角模式按钮选择「离线工具」。每行问题单独发送，等收到回复后再追问。按 Enter 发送，Shift + Enter 换行，⌘N 新建对话。

### 1. 用合成读数核对分组、换图和临时查看

将下面内容存为 UTF-8 的 `demo.csv`。点击回形针添加文件，或将文件拖入输入框。

```csv
编号,类别,时间,读数,批次
R01,甲,1,0,B1
R02,乙,1,2,B1
R03,甲,2,-2,B2
R04,乙,2,NA,B2
R05,甲,3,5,B1
R06,乙,3,4,B1
```

| 依次发送 | 可核对的结果 |
| --- | --- |
| 按类别分组统计读数，画柱状图 | 原表 6 行。甲有 3 个有效读数，均值 1。乙有 2 个，均值 3。 |
| 排除零值后，保持原分组，改成箱线图 | 留下 4 个非零读数，其中包括 −2。 |
| 只看类别为乙，保持当前范围不变，画读数直方图 | 本轮预览 2 行，当前分析范围仍为 4 行。 |
| 按当前范围生成报告 | 展开「查看分析报告」，核对原表 6 行、当前范围 4 行，再点「保存 Markdown 报告」。 |

继续发送「查询编号 R01、R99」可核对原表。R01 有观测值 0，R99 未收录。按编号查询不会改动筛选。需要回到全部 6 行时发送「取消筛选」或点击顶部范围条上的清除按钮。

### 2. 用内置 GB1 案例复核样本数与上位效应

新建对话，不添加附件。内置[课程表](data/README.md)共 8,733 条已发表的实测记录（四位点 39、40、41、54，参考变体 `VDGV` 适应度为 1.0，对应参考结构 **PDB 1PGA A 链**）。

| 依次发送 | 可核对的结果 |
| --- | --- |
| 比较单点和双点 | 单点 27 条，双点 396 条，合计 423 条。 |
| 只看双点且排除零值 | 393 条，零值 0 条。 |
| 恢复零值 | 仍只看双点，恢复到 396 条，其中有 3 条有效零值。 |
| 双点突变中适应度最高的 Top 10 变体是哪些？ | 返回精确排序表（`VWGF` 等前 10 名）。 |
| 按第 39 位和第 40 位画适应度热图 | 自动拆出派生位点列 `site_39` × `site_40` 并绘制上位效应均值热图。 |

`fitness` 是无量纲相对富集指标。表外记录保持未知，分组差异不能单独证明因果关系。

## 使用自己的表格与文件

表格第一行写不重复的列名。支持 UTF-8（含 BOM）、UTF-16 LE/BE、GB18030/GBK 编码，自动跳过开头 `#` 注释行。对话中尽量沿用原始列名，例如「核查表格缺失情况和重复项」「只看读数大于等于 0」「再限制读数小于 5」「哪些行有缺失值？」。

空单元格、NA、N/A、NaN 和 null 计为缺失。其他不能解析为有限数值的内容另计。均值与分位数只使用有限数值，默认保留零。存在缺失或非数值时，回复中会自动核验并给出精确分组计数表。

### 六种图表与导出

| 图表 | 输入示例 | 阅读方法 |
| --- | --- | --- |
| 柱状图 | 按类别分组统计读数，画柱状图 | 比较各组的均值和中位数。 |
| 箱线图 | 按类别画读数箱线图 | 箱体为 Q1 至 Q3，中线为中位数，须线为最小值和最大值。 |
| 直方图 | 按类别画读数直方图，分成 4 个区间 | 各组共用区间，左闭右开，末箱包含最大值。 |
| 散点图 | 横轴为时间，纵轴为读数，按类别画散点图 | 仅绘制横纵轴都有效的数值对。 |
| 折线图 | 按类别画时间和读数的折线图 | 每组按横轴数值排序后连线。 |
| 热图 | 按类别和批次画读数均值热图 | 颜色表示组内均值，空白表示没有可统计的读数。 |

- **导出这一轮**：在图形下方点「SVG」或「PNG」保存图片，点「CSV」保存该轮的统计表。
- **导出当前分析**：在右上角「导出」选择「生成 Markdown 报告」或「分组统计 · CSV」。
- **保留对话**：「保存对话 · Markdown」导出问答正文。「对话与工具记录 · JSON」包含完整工具调用参数与输出。

## 公开结构、网页和文献

不附加本地文件，选择「联网工具」或在线大模型。输入「介绍一下 P04040」，可继续说「P04040 的序列是什么」「下载结构」「只看 B 链，高亮 60 位」「换成 AlphaFold 预测模型」。也可直接说「打开 1DGF」「查询蛋白 human catalase」「搜索 catalase」「查文献 human catalase」或「读取 https://en.wikipedia.org/wiki/Catalase」。

默认从 UniProt 的 PDB 交叉引用中优先选择已报告分辨率数值最小的条目；无实验条目时读取 AlphaFold DB 公开模型。Mol* 显示第一模型坐标，支持保存 CIF / PDB。课程参考结构说明见 [1PGA 说明](public/structure/README.md)。

## 本机保存和恢复

对话支持在侧栏与右上角「导出」中保存、原地更新、重命名和删除，默认保存在 `~/Library/Application Support/Protein code/SavedChats/`（单份上限 8 MiB）。快照可回看问答、统计结果、Top-K 排名和图表，但不保存原始附件文件。

本地结构文件支持 PDB、CIF、mmCIF（最大 24 MiB）；CSV、TSV、FASTA、TXT、Markdown、JSON 最大 4 MiB（表格最多 10 万行、128 列、50 万单元格）。

## 隐私与上下文范围

使用在线大模型时，请求仅发送到你在设置中填写的 API Base URL。使用本地附件时默认暂停外网检索工具；如需私有文件完全不离开本机，请切换到「离线工具」。每轮推理带 90 秒超时保护，支持随时点击停止按钮中止在途请求。

## 从源码安装与运行

课程入口位于 [Kimi Code](https://github.com/MoonshotAI/kimi-code) 的 `apps/desktop`，复用 Vue、Vite、权限处理、Kimi Core 执行循环与 OpenAI / Anthropic 协议栈。`engine.ts` 解析[应用技能](skills/)，`provider.mjs` 管理自配模型 API，`agent.mjs` 编排工具执行，`tables.mjs` 处理表格对话，`analysis.mjs` 计算统计结果。

在 `KimiCode-GB1` 仓库根目录执行（开发环境 Node.js 24.16.0、pnpm 10.33.0）：

```sh
pnpm --store-dir "$PWD/.pnpm-store" --filter kimi-code-app... install --frozen-lockfile --ignore-scripts
cd apps/desktop
(cd course && npm ci)
pnpm run build:course
pnpm run start:course
```

## 验证与打包

以下命令均在 `KimiCode-GB1/apps/desktop/course` 执行。桌面测试使用独立的用户目录。三个 Python 复核脚本只需 Python 3.8 及以上标准库。

### 离线与单元检查

```sh
node --test tests/*.test.mjs
node tests/smoke.mjs
node tests/markdown-smoke.mjs
python3 tests/reproduce.py evidence/session.json
```

综合端到端与图形/计数复核：

```sh
APP="./dist/Protein code.app/Contents/MacOS/Protein code"
CHECK_DIR="$(mktemp -d)"
EVIDENCE_DIR="$CHECK_DIR" node tests/integrated-smoke.mjs "$APP"
python3 tests/verify-figures.py "$CHECK_DIR"
python3 tests/verify-counts.py "$CHECK_DIR"
```

### 按需联网检查

- `node tests/cli-smoke.mjs "$APP"`：在已安装并登录 `@matwings/matvenus-cli` 的 Mac 上验证 Finder 启动环境、CLI 状态刷新与公开目录查询（不消耗模型额度，不提交任务）。
- `node tests/reference-live.mjs "./dist/Protein code.app"`：验证真实 UniProt FASTA 序列查询、模拟 ESMFold2 提交流程、追问与离线拦截（省略路径时直接检查源码构建）。
- `node tests/research-smoke.mjs`：验证公开数据库、文献、网页、Mol* 渲染与文件保存。
- `node tests/matvenus-smoke.mjs`：读取官方公开工具目录（加 `--cli` 可附加验证本机 CLI 登录状态）。

### 打包 Apple Silicon Mac 应用

使用 arm64 Node.js 在 Apple Silicon Mac 上构建后，执行 `node package-mac.mjs` 生成已本机签名的 `Protein code.app`：

```sh
OUTPUT_DIR="$(mktemp -d)"
node package-mac.mjs "$OUTPUT_DIR"
node tests/smoke.mjs "$OUTPUT_DIR/Protein code.app/Contents/MacOS/Protein code"
```
