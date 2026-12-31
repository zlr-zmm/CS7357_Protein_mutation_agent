# Protein code 0.3.3

基于 Kimi Code 的课程独立入口。使用内置示例和复算脚本无需模型权重、账号或 GPU。另行提供的 Apple Silicon 应用为本机临时签名，未经 Apple 公证，请核对版本 0.3.3。

本项目对应两项课程工程方向：

- **方向二 · 蛋白质突变数据分析 Agent**　用自然语言调用本地工具，核查表格、筛选记录、Top-K 变体排名、分组统计、生成报告。展开回复下方的工具记录，可核对参数和实际返回值。
- **方向三 · 蛋白质适应度交互探索平台**　在同一对话里追加条件、切换图表、临时查看子集，并将图片和统计表导出。通用分析接受自带的 CSV / TSV（自动识别 UTF-8 / UTF-16 / GB18030）与 FASTA。GB1 是内置教学案例。

## 多表和本地工作区

首页不再显示示例卡片。多选、拖入或粘贴最多 8 份不同文件名的 CSV、TSV，每份最大 4 MiB。联合分析需选择在线模型，描述连接键、如何处理未匹配行以及希望生成的结果即可。单表仍可离线使用。

工作区在添加表格和每轮分析结束后自动保存。重启恢复最近更新的工作区，也可从侧栏重新打开。点击「复用工作区」会在新对话沿用原表、当前范围和已保存的中间表，原对话保留历史产物。变更附件组合会重置选区和中间表。要保留原分析进度，请先复用工作区。

Python 通过 tables 按文件名读取各原表，df 为当前范围，previous 为最后展示表。需要复用的中间表用 remember('名称', frame) 保存，后续通过 frames['名称'] 取用，最多 16 张。恢复列和值，不恢复 Python 进程、任意变量、特殊索引或对象类型。重要索引请先转成列。

## 计算环境

- Python 读表保留极小数，超过 JavaScript 安全整数范围的整型编号以文本跨轮传递。仍采用浮点计算，超高精度十进制测量值需另作处理。
- Python 仅预载 Pandas 和 NumPy，按脚本依赖加载绘图、统计及 Excel 库。Excel 支持 openpyxl 3.1.5 和 XlsxWriter。图像默认使用紧边界保存。
- 没有表格或文件时，直接传给 finish 的常量文本交回模型结合计算输出作答。已计算完成但模型超时的请求保留输出。工作区会预热独立的下一个运行环境。
- 单独筛选无匹配时可以进入 0 行选区。临时查询以及筛选并生成报告的组合请求仍保留原有保护，失败时不覆盖现有选区。

## 0.3.3 自主编程分析

桌面版选择在线模型后，通过 Kimi Code 工具循环调用 run_python。模型能检查列、写代码、读取执行错误并重试。可在折叠的执行记录中查看脚本和标准输出。普通聊天不强制计算。离线模式保留原有表格工具，在线分析失败不会自动切到离线模式。

- 装有 CC Switch 的 Mac 可以手选「DeepSeek Flash · Qoder CN」。仅选中并发送请求时读取对应本地代理的令牌，限定 127.0.0.1:18789，不保存令牌副本。其他模型仍在设置中自行配置。
- 计算环境内置 Python 3.12、Pandas、NumPy、SciPy、Matplotlib、XlsxWriter。每次运行使用独立的 Worker，限制 30 秒。本地运行不需要另外安装 Python。Pyodide 版本为 [0.27.7](https://github.com/pyodide/pyodide/tree/0.27.7)，随附 MPL 2.0 许可。
- raw 为当前文件全表，df 为当前选区，previous 为上次显示的数据表。preview 不修改范围，replace 要求 select 明确更新选区。display 发布可下载的 CSV，chart 发布交互式散点或折线图。PNG 直接预览，Excel、PDF、Markdown 等可下载。接口详见 [Python 分析技能](skills/python-analysis/SKILL.md)。
- 在线模型能收到列名、脚本、标准输出与报错，可能含行数据。敏感表格请用离线模式。自动保存的本地工作区包括 CSV / TSV 原表、计算快照、图表和生成文件。压缩保存，未加密，文件权限为 0600。工作区序列化上限 192 MiB，运行时缓存上限 128 MiB 或 256 项。若提示保存失败，请立即下载重要文件。
- 从源码运行网页开发版还需先安装 Playwright Chromium。直接嵌入后端时需传入 runtime 才能启用 Python，未传的兼容接口沿用原工具集合。

## Skill 自适应

桌面和 Web 在线模式会将匹配的纠正经验和已保存步骤作为参考传给所选模型，由模型结合当前工作区编写 Python。在线模式不会自动重放离线命令。离线工作流仅支持本地已核验的单表操作。附件自动经验按有序表头组合匹配，同结构表格可复用。手动添加的通用偏好可跨表使用，请避免记录敏感信息。

右上角的「Skill 自适应」可管理纠正经验和自建 Skill。关闭「应用已学经验」可暂停学习与调用，已保存的内容仍会保留。

### 从纠正中学习

开启「自动学习对话中的纠正」后，Agent 会比较纠正前后的工具调用，将成功的做法关联到相应技能。也可以在回答下点击「纠正回答」，手动填写规则或让模型提炼。能在本地验证的指令会在新数据上重算，其他规则只作为在线模型的提示。

例如，使用内置表和「离线工具」，依次发送「只看双点且排除零值」「看晨报」「不对，按适应度从高到低列出前5行」。学会后，新建对话，先发「只看三点且排除零值」，再发「看晨报」，即可从新选区取前五行。若学错了，可在回答下点「撤销学习」，或在面板中编辑和删除经验。

离线分析内置表时，还可以用「记住纠正」临时记住一次移除筛选条件的操作。在相同筛选范围下输入相似问法时，点「采用并发送」应用建议。刷新窗口即清除这条临时记录。

### 创建和复用 Skill

- **直接教给 Agent**　发送「以后我说生成周报，就先检查数据质量，再画箱线图，最后生成报告」。全部步骤成功后，输入「生成周报」即可再次运行。质量检查覆盖全表，箱线图和报告按当前范围计算。
- **从对话选择**　在回答下点击「创建 Skill」，选择最近连续的操作，核对步骤并命名。最多可组合 8 条指令。
- **自动创建**　在面板中勾选「自动从成功的多工具任务创建 Skill」。开启后，Agent 可将本地能复现的多工具任务命名并保存。此选项默认关闭。

在面板中展开技能可以核对已保存的指令和工具，确认没有遗漏步骤。自建 Skill 支持运行、重命名和删除。「重置经验」只清除纠正规则。使用上传表格创建的 Skill 需要相同的列名和列顺序。运行中某一步无法复现时，原分析范围保持不变。

## 运行模式与模型 API 配置（自行填写 API）

点击输入框左下角显示当前模式名称的按钮打开「运行模式与模型 API 设置」，可选择以下模式：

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
- **免重输密钥更新**：保存后如需切换模型 ID、同站点路径或显示名称，API Key 栏留空即可沿用。桌面和命令行服务更换协议地址、域名或端口时必须重填。Base URL 不接受查询参数或片段。推荐仅使用 HTTPS 或本机回环服务。配置文件是明文，0600 为文件访问权限。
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
- **提交 ESMFold2 结构预测**：需明确提交意图和单一目标。只在已授权使用平台额度的情况下使用。正式任务不属于课堂复核流程。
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

### 2. 用内置 GB1 案例复核样本数与位点组合

新建对话，不添加附件。内置[课程表](data/README.md)共 8,733 条已发表的实测记录（四位点 39、40、41、54，参考变体 `VDGV` 适应度为 1.0，对应参考结构 **PDB 1PGA A 链**）。

| 依次发送 | 可核对的结果 |
| --- | --- |
| 比较单点和双点 | 单点 27 条，双点 396 条，合计 423 条。 |
| 只看双点且排除零值 | 393 条，零值 0 条。 |
| 恢复零值 | 仍只看双点，恢复到 396 条，其中有 3 条有效零值。 |
| 双点突变中适应度最高的 Top 10 变体是哪些？ | 返回精确排序表（`VWGF` 等前 10 名）。 |
| 按第 39 位和第 40 位画适应度热图 | 自动拆出派生位点列 `site_39` × `site_40` 并绘制组内均值热图。双点样本覆盖 192 种组合，其中 164 格仅有 1 条记录。 |

`fitness` 是无量纲相对富集指标。表外记录保持未知，分组差异不能单独证明因果关系或上位效应。继续发送「查询课程原表是否收录 VDGV、IDHV、ADGV」，分别得到参考值 1、观测零和未收录。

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

不附加本地文件，选择「联网工具」或在线大模型。输入「介绍一下 P04040」，可继续说「P04040 的序列是什么」「下载结构」「只看 B 链，高亮 60 位」「换成 AlphaFold 预测模型」。也可直接说「打开 1DGF」「查询蛋白 human catalase」「搜索 catalase」「查文献 human catalase」或「读取 https://www.rcsb.org/structure/1DGF」。

默认从 UniProt 的 PDB 交叉引用中优先选择已报告分辨率数值最小的条目；无实验条目时读取 AlphaFold DB 公开模型。Mol* 显示第一模型坐标，支持保存 CIF / PDB。课程参考结构说明见 [1PGA 说明](public/structure/README.md)。

## 本机保存和恢复

对话支持在侧栏与右上角「导出」中保存、原地更新、重命名和删除，默认保存在 `~/Library/Application Support/Protein code/SavedChats/`（单份上限 8 MiB）。分析工作区另存为同目录的 .workspace 文件。删除对应本地记录时同时移除工作区。旧记录中从未保存的附件仍需重新添加。

本地结构文件支持 PDB、CIF、mmCIF（最大 24 MiB）；CSV、TSV、FASTA、TXT、Markdown、JSON 最大 4 MiB（表格最多 10 万行、128 列、50 万单元格）。

## 隐私与上下文范围

自建 Skill 将名称、操作指令原文、工具名和复用配置明文写入本机配置目录的 `created-skills/<id>/SKILL.md`。上传表格只记录表头指纹，文件不另存工具输出或数据行。指令中包含的文字和数值仍会保留，请避免输入敏感信息。开启自动创建并使用模型时，可能额外将指令和工具名发给当前模型命名。

Skill 经验在当前配置目录的 `skill-memory.json` 中明文保存，可跨对话复用。离线自动学习无需模型。连续两轮使用模型且检测到有效纠正时，可能额外发送原问题、纠正内容、技能名、工具名和变化的参数名，用于提炼规则。此步骤不附加工具输出、附件内容或原始工具参数值。点击「用模型提炼」会向当前模型发送技能名、问题摘录和纠正意见。后续在线提问可能附上匹配的规则。请先移除敏感内容。切换模型时仍使用同一份经验库，可以在「Skill 自适应」中暂停。

在线大模型会接收提问、历史、工具说明、相关上下文和工具结果，可能包含表头、统计量、排名行或文件片段。联网工具还可能向对应数据库发送检索词或标识符。使用本地附件时默认暂停外网检索工具；如需私有文件完全不离开本机，请切换到「离线工具」。每轮推理带 90 秒超时保护，支持随时点击停止按钮中止在途请求。

## 从源码安装与运行

课程入口位于 [Kimi Code](https://github.com/MoonshotAI/kimi-code) 的 `apps/desktop`，复用 Vue、Vite、权限处理、Kimi Core 执行循环与 OpenAI / Anthropic 协议栈。`engine.ts` 解析[应用技能](skills/)，`provider.mjs` 管理自配模型 API，`agent.mjs` 编排工具执行，`tables.mjs` 处理表格对话，`analysis.mjs` 计算统计结果。

从仓库根目录执行。源码安装要求 Node.js ≥ 24.16.0（见 `.nvmrc` 和根目录 `package.json`）。干净构建使用 Node.js 24.16.0、pnpm 10.33.0 和 npm 11.12.1。

```sh
pnpm --filter kimi-code-app... install --frozen-lockfile --ignore-scripts
cd apps/desktop
(cd course && npm ci && npm run prepare:python)
pnpm run build:course
pnpm run start:course
```

## 验证与打包

以下命令均在 `apps/desktop/course` 执行。桌面测试使用独立用户目录。Python 复算仅依赖 3.8 及以上版本的标准库。

### 无界面的课堂复现

执行上面的安装和构建，到 `pnpm run build:course` 即可。若只需后端，可在仓库根目录先按上节安装工作区依赖，然后执行 `cd apps/desktop/course && npm ci --ignore-scripts && node build.mjs`，跳过 Electron 二进制下载。以下命令不需要启动桌面应用。

```sh
CHECK_DIR="$(mktemp -d)/run"
node tests/course-demo.mjs "$CHECK_DIR"
python3 -B tests/verify-course.py "$CHECK_DIR" --gemini evidence/gemini
for name in readings charts; do
  python3 tests/verify-figures.py "$CHECK_DIR/$name"
  python3 tests/verify-counts.py "$CHECK_DIR/$name"
done
node tests/gemini-demo.mjs --replay evidence/gemini
```

第一条脚本启动临时回环服务，通过 /api/files、/api/ask 和 /api/ask/stream 进行 38 轮操作。仅写入新目录，已存在时拒绝覆盖。记录中的临时附件句柄替换成了文件名。离线复算核对 GB1 分组分箱、双点零值、前十名、热图、原表查询以及合成表的图形和计数。

`--replay` 对照定稿 Skill 和已记录的模型消息重新执行本机工具，并核对回答、参数、输出及状态。它不启动 agy。另可用 `node tests/gemini-demo.mjs --live 新目录` 单独复测在线模型。后者要求已登录的 Antigravity CLI（实测 agy 1.6.5，gemini-4-neon-low），会向 Gemini 发送内置公开案例、提示及工具返回，使用模型额度。该脚本只在独立测试进程内将 Chat Completions 请求转成 CLI JSON 请求，不需要配置正式 API Key。模型输出可能不同，线上输出不作为离线断言的自动替代。

### 离线与单元检查

```sh
node --test tests/*.test.mjs
node tests/smoke.mjs
node tests/markdown-smoke.mjs
python3 tests/reproduce.py evidence/session.json
```

综合端到端与图形/计数复核：

```sh
APP="dist/Protein code.app/Contents/MacOS/Protein code"
# 也可换为单独提供的 0.3.3 版应用内可执行文件的实际路径
CHECK_DIR="$(mktemp -d)"
EVIDENCE_DIR="$CHECK_DIR" node tests/integrated-smoke.mjs "$APP"
python3 tests/verify-figures.py "$CHECK_DIR"
python3 tests/verify-counts.py "$CHECK_DIR"
```

### 按需联网检查

- `node tests/public-demo.mjs` 调用公开接口，输出 12 项只读检查摘要。外部数据、地域网络和链接状态可能变化。旧的 Wikipedia 示例如不可达，请用上面的 RCSB 页面。

- `node tests/cli-smoke.mjs "$APP"`：在已安装并登录 `@matwings/matvenus-cli` 的 Mac 上验证 Finder 启动环境、CLI 状态刷新与公开目录查询（不消耗模型额度，不提交任务）。
- `node tests/reference-live.mjs`：验证真实 UniProt FASTA 序列查询、模拟 ESMFold2 提交流程、追问与离线拦截。
- `node tests/research-smoke.mjs`：使用桌面窗口验证公开数据库、文献、网页、Mol* 渲染与文件保存，需要可访问 Wikipedia。
- `node tests/matvenus-smoke.mjs`：读取官方公开工具目录（加 `--cli` 可附加验证本机 CLI 登录状态）。

### 打包 Apple Silicon Mac 应用

使用 arm64 Node.js 在 Apple Silicon Mac 上构建后，执行 `node package-mac.mjs` 生成已本机签名的 `Protein code.app`：

```sh
OUTPUT_DIR="$(mktemp -d)"
npm run prepare:python
node package-mac.mjs "$OUTPUT_DIR"
node tests/smoke.mjs "$OUTPUT_DIR/Protein code.app/Contents/MacOS/Protein code"
```


## 维护、数据与许可

- 21 个 Skill 中，20 个对应可执行工具，`chart-analysis` 为 `analyze_table` 补充绘图口径。修改后先运行 `node --test tests/skills.test.mjs tests/skill-routing.test.mjs tests/scope-decisions.test.mjs`，再运行全套检查。工具集合和协议由 `agent.mjs`、`tools/index.mjs`、`tables.mjs` 决定。提示词约束不能替代执行端的校验。
- 内嵌服务请用 `startLocalServer`。它限制保存的密钥只能在同源复用。低层 `startServer` 支持自定义配置存储，为兼容原有嵌入接口，调用方需要自行设置凭据策略。不要将回环服务代理到公网。不要提交个人配置、日志、未脱敏的会话或真实密钥。
- 基于 [Kimi Code](https://github.com/MoonshotAI/kimi-code) 的源码沿用 [MIT 许可](../../../LICENSE)。课程表见 [数据来源及 FLIP 许可](data/README.md)，参考坐标见 [1PGA](public/structure/README.md)。依赖、模型及外部平台各自适用其许可和服务条款。合成测试表见 [fixtures](tests/fixtures/)。
- 本次开发与审阅使用 Codex 和 Gemini。运行时模型记录可在 [evidence/gemini](evidence/gemini/) 查看。离线规则只执行本地工具。明确区分实验标签、工具输出、模型解释和未收录数据。
