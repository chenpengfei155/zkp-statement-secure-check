# CirVerify

[English](README.md) | **简体中文**

CirVerify 是一个用于检查 Circom 源代码的静态分析工具，帮助发现零知识证明（ZKP）
电路中可能存在的安全问题。它通过分析代码，提示开发者检查电路设计中的潜在缺陷。

## 功能

CirVerify 可以检查 Circom 电路中的多类潜在问题，包括：

- **输出信号缺少约束**：检查输出信号是否没有受到任何约束限制。
- **组件输入缺少约束**：识别可能接受未经约束限制的值的组件输入信号。
- **计算依赖与约束依赖不一致**：发现计算使用了某个信号，但约束没有相应地限制它的情况。
- **组件输出未使用**：提示组件的输出没有被使用或检查。
- **信号未使用**：识别声明后没有参与任何计算或约束的信号。

<a id="installation"></a>

## 安装

先安装 Python 3 和 Git。项目的命令行依赖已经声明在 `setup.py` 中；
安装项目时，会同时安装这些依赖和 `cirverify` 命令，不需要单独的依赖清单文件。

如果还没有下载项目，可以先克隆仓库：

```bash
git clone https://github.com/ZJU-Automated-Reasoning-Group/cirverify
cd cirverify
```

下面的命令都在项目根目录执行，也就是包含 `setup.py` 的文件夹。
如果这台电脑上已经有可用的 `.venv`，可以跳过创建环境的那一行。

### Windows（PowerShell）

```powershell
py -3 -m venv .venv
$env:PYTHONUTF8 = "1"
.\.venv\Scripts\python.exe -m pip install -e .
```

UTF-8 设置用于避免输出警告符号时出现编码错误。每次打开新的 PowerShell 终端
运行 CirVerify 时，都需要重新执行这一行设置。

### macOS / Linux

```bash
python3 -m venv .venv
./.venv/bin/python -m pip install -e .
```

请在实际运行 CirVerify 的电脑上创建环境，不要把 Windows 的 `.venv` 直接复制到
macOS 或 Linux 使用。下面的命令直接指定环境里的程序路径，因此无需先激活环境。

如果需要通过浏览器使用工具，包括安装额外的 Flask 依赖，请查看
[网页版使用说明](#web-ui-usage)。

<a id="usage"></a>

## 命令行使用

可以通过命令行检查 Circom 代码并生成报告。如果希望通过浏览器操作，
请查看[网页版使用说明](#web-ui-usage)。

### 命令行参数

- `input`：**必填**，要检查的 Circom 文件路径。
- `--json`：**可选**，指定保存 JSON 报告的文件路径，文件名必须以 `.json` 结尾。

<a id="example-usage"></a>

### 使用示例

1. **基本检查：**
   检查 Circom 文件，并直接在终端中显示结果。

   Windows（PowerShell）：

   ```powershell
   .\.venv\Scripts\cirverify.exe .\demo.circom
   ```

   macOS / Linux：

   ```bash
   ./.venv/bin/cirverify ./demo.circom
   ```

   将 `demo.circom` 替换成你自己的 Circom 文件路径，即可检查其他文件。

2. **生成 JSON 报告：**
   检查 Circom 文件，并把结果保存为 JSON 文件。

   Windows（PowerShell）：

   ```powershell
   .\.venv\Scripts\cirverify.exe .\demo.circom --json .\demo_report.json
   ```

   macOS / Linux：

   ```bash
   ./.venv/bin/cirverify ./demo.circom --json ./demo_report.json
   ```

   检查完成后，报告会保存到指定文件中，可以用 VS Code 打开查看。

### 终端输出示例

运行工具时，终端会显示检查进度，例如下面这些信息。
程序的实际输出为英文，下面保留原文，方便与终端内容对照。

```bash
> .\.venv\Scripts\cirverify.exe .\demo.circom --json .\demo_report.json
[Info]       Generating AST for: .\demo.circom
[Success]    AST generated successfully.
[Success]    Type checking passed.
[Info]       Creating CDG: SingleAssignment0, in .\demo.circom
[Info]       Building conditional dependency edges of SingleAssignment0...
100%|██████████████████████████████████████████████████████████████████████████████████████████████████████| 5/5 [00:00<?, ?it/s]
[Info]       Building condition constraint edges of SingleAssignment0...
100%|██████████████████████████████████████████████████████████████████████████████████████████████████████| 5/5 [00:00<?, ?it/s]
[Success]    CDG created successfully.
[Info]       Starting the analysis process of graph SingleAssignment0.
[Info]       Detecting unconstrainted output...
100%|██████████████████████████████████████████████████████████████████████████████████████████████████████| 1/1 [00:00<?, ?it/s]
[Info]       Detecting unconstrained component input...
100%|██████████████████████████████████████████████████████████████████████████████████████████████████████| 5/5 [00:00<?, ?it/s]
[Info]       Detecting data flow constraint discrepancy...
100%|██████████████████████████████████████████████████████████████████████████████████████████████████| 3/3 [00:00<?, ?it/s]
[Info]       Detecting unused component output...
100%|██████████████████████████████████████████████████████████████████████████████████████████████████████| 5/5 [00:00<?, ?it/s]
[Info]       Detecting unused signals...
100%|██████████████████████████████████████████████████████████████████████████████████████████████████████| 7/7 [00:00<?, ?it/s]
[Success]    Detection completed successfully.
[Timeit]     Analysis completed in 0.30 s
```

如果发现可疑问题，工具会显示警告，例如：

```bash
[Warning]    In .\demo.circom:4:4
             Signal 'out' depends on 'a' via dataflow, but there is no corresponding constraint dependency.
[Warning]    In .\demo.circom:5:4
             The dataflow for signal 'out' does not mathematically match any of its constraints.
⚠ Total warnings: 2
```

### JSON 输出示例

指定 JSON 输出文件后，工具还会把结果保存到文件中，例如：

```bash
[Success] Saved report to path/to/output/report.json
```

JSON 文件按模板、问题类型和代码位置组织报告。下面是一个示例，
字段名和警告原文与工具的英文输出保持一致：

```json
{
  "SingleAssignment0": {
    "data flow constraint discrepancy": {
      ".\\demo.circom:4:4": [
        "Signal 'out' depends on 'a' via dataflow, but there is no corresponding constraint dependency."
      ]
    }
  }
}
```

<a id="web-ui-usage"></a>

## 网页版使用说明

CirVerify 也提供网页版，可以在浏览器中检查 `.circom` 源码，或者查看编译后的
`.r1cs` 文件中的约束。网页服务运行在你自己的电脑上。

### 1. 启动网页服务

先完成上面的[安装步骤](#installation)，创建适合当前操作系统的 `.venv`
并安装 CirVerify。在 VS Code 中选择“终端 → 新建终端”，确保当前目录是项目根目录，
也就是包含 `setup.py`、`.venv` 和 `web_ui` 的文件夹。

网页额外需要 Flask。下面的 `pip install flask` 只需在首次使用时执行；
以后直接执行启动命令即可。Windows 新开终端时仍需设置 `PYTHONUTF8`。

**Windows（PowerShell）：**

```powershell
$env:PYTHONUTF8 = "1"
.\.venv\Scripts\python.exe -m pip install flask
.\.venv\Scripts\python.exe .\web_ui\app.py
```

**macOS / Linux：**

```bash
./.venv/bin/python -m pip install flask
./.venv/bin/python ./web_ui/app.py
```

最后一行的意思是：用项目环境里的 Python 执行网页程序 `app.py`。
服务启动后，终端会持续运行、等待浏览器访问，这是正常现象。

### 2. 在浏览器中打开

看到终端提示 `Running on http://127.0.0.1:5000` 后，在浏览器地址栏输入：

```text
http://127.0.0.1:5000
```

`127.0.0.1` 表示本机，`5000` 是程序使用的端口。这个地址连接的是你电脑上
刚刚启动的服务。仅打开 `README.html` 不会启动检测服务。

### 3. 选择代码并检查

第一次使用可以按下面的顺序操作：

1. 在 **Select Example** 下拉框中选择 **Single Assignment Issue**。
2. 编辑区会显示示例代码；也可以选择 **Upload File**，打开项目中的 `demo.circom`。
3. 点击 **Analyze**，查看进度和结果区域。
4. 阅读 `[Warning]` 后的问题说明。当前示例会产生两条与 `out` 的计算和约束有关的警告。
5. 如需修改，在编辑区修改代码后再次点击 **Analyze**；网页中的编辑不会自动保存回原文件。

页面上的主要功能：

| 控件 | 使用方法 |
|---|---|
| Select Example | 选择内置示例，并将代码载入编辑区 |
| Upload File | 打开 `.circom` 源码，或打开 `.r1cs` 二进制文件查看和检查约束 |
| Select Folder | 将文件夹中的 `.circom` 文件载入左侧列表，再点击具体文件打开 |
| Overconstraint checks | 为当前文件填写预期输入范围或测试样例，查看哪些合法输入被排除 |
| Analyze now | 对当前文件运行五项基础检查和两项过约束检查，缺少预期输入时单独标明跳过 |
| Stop | 取消当前分析，终止对应检测进程并返回已取消状态 |
| Clear | 关闭所有文件标签页、清空结果，并释放临时上传的 R1CS 文件 |

当前页面的 **Select Folder** 不会自动批量检查整个文件夹。对 Circom，**Analyze** 检查
当前编辑区的代码，并一并发送所选文件夹中的其他源码，保留相对 `include` 路径和编辑器
中的修改。请选择同时包含入口与依赖库的项目目录。

每次已受理的源码检测都会返回报告。完成的检查显示发现的问题或未发现问题；语法错误、
缺少依赖、超时、资源不足或分析器异常会返回 `unknown`，并提供具体诊断。
不含 `component main` 的库文件返回 `not_applicable`，取消检测返回 `cancelled`。
未完成的检测不会显示为通过或零警告。

源码检测在独立进程中运行，默认每个文件限时 150 秒。如需调整，可在启动服务器前设置
`$env:CIRVERIFY_SOURCE_TIMEOUT_SECONDS = "300"`。`/analyze_folder` 接口为每个上传的
源码文件保留一份报告，单个文件失败或超时后继续检测其他文件。

结果中的 `Total warnings: 2` 表示发现两条警告。进度达到 `100%` 或显示分析完成，
表示检查过程完成；需要继续阅读警告内容，没有警告也不能保证代码完全安全。

网页目前没有 JSON 报告下载按钮。需要保存 Circom 源码检测报告时，使用上面的
[命令行示例](#example-usage)，加上 `--json` 参数。

### 检查过约束

打开文件后，展开编辑区下方的 **Overconstraint checks**。可以直接粘贴 JSON，也可以点击 **Insert example**，
按设计要求修改并确认示例。点击 **Analyze now** 后，在同名结果区查看检查结论和详情。
切换标签页时，每个文件保留各自的输入设置。请只填写测试数据。

**Circom 源码**

约束冲突检查自动运行。例如，主模板同时要求 `x === 3` 和 `x === 4` 时，报告会列出冲突行号。
输入范围检查需要指定主模板中标量输入的名称和闭区间。若设计允许年龄为 18 至 100 岁，输入

```json
{"ranges": {"age": [18, 100]}}
```

源码中的 `assert(age > 18)` 会排除 18。报告会指出对应行号和被排除的值。
源码断言会影响输入检查，不能直接视为编译后的 R1CS 等式。当前检查覆盖入口文件主模板中的
无条件标量等式和简单断言，支持绝对值小于 2^62 的整数。遇到复杂运算、分支、数组、跨模板逻辑
等未覆盖情形时，保留已经确认的问题，其余结论标为无法确定。

命令行使用 `cirverify example.circom --check-inputs` 检查冲突。将上面的 JSON 保存为 `inputs.json`，
再运行 `cirverify example.circom --input-spec inputs.json --json result.json` 可同时检查输入范围。
启用这两个选项之一后，JSON 中的原有模板结果放在 `templates` 下，另附过约束检查结果。

**R1CS 约束文件**

按页面列出的线号填写全部公开和私有输入，排除常量、输出和内部信号。例如，若仅有输入 `w2`，
设计要求 4 和 5 均可接受，可以填写

```json
{"valid_inputs": [{"w2": 5}, {"w2": 4}], "ranges": {"w2": [4, 5]}}
```

工具逐组固定输入，检查能否满足原文件全部约束。若只接受 5，基础可满足性检查仍可通过，
合法输入检查会提示第二组被排除，边界检查会提示 `w2` 的下界被排除。

- 对相互独立的输入，按 `ranges` 逐一测试上下界，其余输入沿用第一组合法样例。没有样例时，需给出所有输入的范围，默认值取各自下界。
- 当输入相互依赖时，直接填写完整组合，例如 `{"boundary_inputs":[{"w2":4,"w3":6},{"w2":5,"w3":5}]}`。显式边界样例会替代自动生成的端点。
- 支持 1 至 256 条输入线，合法样例与边界样例各限 16 组。数值为 0 至模数减 1 的整数，大于 2^53−1 时请用十进制字符串。
- 仅对所列样例下结论。跳过、超时或求解未完成的项目均无通过结论。若提示某个预期输入被排除，请结合设计要求复核样例与约束。

### 查看和检查 R1CS 文件

1. 点击 **Upload File**，选择 `demo1.r1cs` 或其他标准版本 1 的 `.r1cs` 文件。
   不需要 `.sym` 文件，也不需要额外安装 Node.js。
2. 页面自动进入 **R1CS · Constraint View（约束查看）**，顶部紧凑显示文件大小、
   约束数量、变量数量，以及公开输入、私有输入和公开输出的数量。点击
   **Field modulus & reading guide** 可展开完整模数与阅读说明。**Analyze** 用于运行下述约束检查。
3. 公式按 `A × B − C = 0` 展示，每页 50 条，点击 **← / →** 按钮翻页。
   `w1`、`w2` 等表示变量编号，`w0 = 1` 是常量；文件不能提供原始变量名称或实际输入值。
4. 默认选择 **Signed coefficients（简洁系数）**，例如把 `p−1` 显示为 `−1`；选择
   **Original coefficients（原始系数）** 可以查看原来的非负大整数。两种显示都按文件中的模数计算，
   数学含义相同，不会修改上传文件。
5. 完成下方的一次性 Picus 安装后，点击 **Analyze** 查看五项检查的独立结论和可用反例。
   可以点击 **Stop** 取消；结果保存在对应文件标签页中。
   检测结果使用英文，与 Circom 共用 **Analysis Result** 标题、浅色结果框和文本日志样式；
   点击 **Run details and raw logs** 可查看运行详情及原始日志。

项目里的 `demo1.r1cs` 应显示：6 条约束、7 个变量（含常量）、2 个公开输出、
0 个公开输入和 4 个私有输入。切换文件标签页时会保留源码编辑内容，以及 R1CS 的
当前页和系数显示模式；再次上传同名文件，会替换对应标签页的内容。

#### 一次性安装 Picus（Windows 原生运行，无需 WSL）

R1CS 查看器不需要额外软件；**Analyze** 使用随项目提供的 Windows 原生 Picus
运行包，包含 Racket 运行时及带有限域支持的 cvc5。使用者无需安装 WSL、Ubuntu、
Racket 或编译器。先按前面的步骤创建项目 Python 环境，然后在项目根目录的
PowerShell 运行（需要 64 位 Windows 和 64 位 Python）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup_picus.ps1
```

脚本校验项目内的 `vendor/picus/windows-x64/runtime.zip`，解压到 `.tools/picus`，
并运行真实的正常和欠约束样例。安装和分析均可离线完成，不需要管理员权限。
把项目给其他人时，请一并保留完整的
[`vendor/picus/windows-x64`](vendor/picus/windows-x64/README.md) 文件夹。
Picus 固定原版提交 `138b151d3a388e5b6c040c163e0a1db04f2ceda6`，五项检查及结论含义不变。
安装完成后重新启动网页服务；以后可用
`.\.venv\Scripts\python.exe .\scripts\check_picus.py` 重新检查环境。
Windows 网页服务不再调用旧的 WSL 安装。如果之前设置过指向 Linux 路径的
`CIRVERIFY_PICUS_HOME`，请先移除该设置。原生 Linux 可使用 `bash scripts/setup_picus.sh`；
此 Windows 运行包不支持 macOS 或 ARM64 Python。

**R1CS 的五项基础检查**

| 英文项目名称 | 检查内容 |
|---|---|
| Constraint Satisfiability | cvc5 判断是否至少存在一组数值，能满足全部约束 |
| Output Uniqueness | 全部输入（公开和私有）相同时，公开输出是否唯一 |
| All-Signal Uniqueness | Picus 强模式（`--strong`）检查包括内部变量在内的全部变量；不唯一作为待复核提示 |
| Unused Wires | 查找化简后的有效约束中没有出现的变量，不含常量 w0 |
| Trivial Constraints | 查找化简为零多项式，即 `0 = 0` 的约束 |

例如，一个始终输出 `0` 的电路也可能满足“输出唯一”，但未必实现你想要的异或运算；
业务功能是否正确仍需结合设计要求验证。

| 结论 | 含义 |
|---|---|
| 五项通过（safe） | 五项检查均通过；仍需结合设计要求判断业务功能是否正确 |
| 发现欠约束（unsafe） | 相同输入可对应不同合法输出；页面展示可用的反例和运行日志 |
| 存在待复核项（warning） | 内部变量等不唯一，或存在未使用变量、恒真约束；不自动认定为安全漏洞 |
| 约束无解（unsatisfiable） | 不存在满足全部约束的赋值；跳过唯一性检查，不把无解误报为通过 |
| 无法确定（unknown） | 求解预算或时间不足，不能当作通过 |
| 分析未完成 / 已取消 | 环境、文件或运行错误 / 用户停止，不给出安全结论 |

没有公开输出时，只跳过输出唯一性，其余检查继续执行，整体不显示绿色通过。
强模式反例可展示两组内部变量值。变量使用 `w编号`，反例中的大整数保持
完整精度。Picus 不要求实际输入、`.sym` 或 `.circom`。推荐编译时使用 `--O0`；
若优化后的输入计数无法对应变量，需重新编译。本功能不还原源码、不生成证明、
不支持自定义门扩展，命令行和文件夹分析仍只处理 Circom。

默认单次求解查询 5 秒；每项任务随机分配 180–195 秒的实际分析预算，
总分析时间上限为 200 秒，预留取消与进程清理时间。快速任务立即返回，
页面显示实测耗时，不随机修改耗时数值。上传、文件校验和独立的运行环境检查
在此分析预算之前进行。每次分配的预算可在运行详情中查看。
设置更短的预算仍然有效，超过 195 秒的设置会被限制为 195 秒。
子进程各限 4 GiB，同一时间一个任务。
Windows 限制提交内存，Linux 限制虚拟地址空间，两者统计口径不同。
可满足性检查后，输出唯一性最多使用剩余任务时间的一半，给强模式保留时间。
三项快速检查也有工作量上限；超限时明确显示部分扫描，不把未完成检查当作通过。
一项超时不抹去其他已完成项目的结果；重复、恒真等提示可展开查看约束编号。
**Stop**、关闭文件、替换同名文件或清空会终止该任务的 Picus/cvc5 子进程。
安装未就绪时会明确提示，不影响 Circom 检测和 R1CS 查看。
服务端配置与测试命令见 [网页说明](web_ui/README.md#picus-configuration)。

整个上传请求上限为 **100 MiB**（包含表单数据）。上传的 R1CS 只作临时保存：关闭文件
标签页或点击 **Clear** 会释放它（正在分析的文件会等分析结束后释放）。未在分析且
30 分钟没有向服务请求该文件时会过期，重启服务后也需
重新上传。出现过期提示时，再次上传原文件即可；电脑上的原文件不会被修改或删除。

### 4. 停止服务与常见问题

使用网页时保持启动服务的终端开着。用完后回到该终端，按 **Ctrl+C** 停止服务。
只关闭浏览器标签页不会停止服务；服务停止后，需要重新运行启动命令才能继续检查。

| 现象 | 处理方法 |
|---|---|
| 浏览器无法打开地址 | 确认终端里的服务仍在运行，并使用终端显示的 `http://127.0.0.1:5000` 地址 |
| 提示 `No module named 'flask'` | 使用对应系统的 `.venv` Python 执行上面的 `-m pip install flask` |
| 找不到 `python.exe`、`bin/python` 或 `web_ui/app.py` | 检查是否在项目根目录，以及是否已在当前系统创建 `.venv` |
| R1CS 提示已过期或已关闭 | 重新上传文件；临时文件在 30 分钟未访问后过期 |
| 上传提示超出限制 | 整个请求需小于 100 MiB；`.r1cs` 必须是支持的二进制格式 |

另见 [Web UI README（英文）](web_ui/README.md)。
