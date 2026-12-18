# 影像数据检查 · DSH Research Data

**把影像目录和课题名单放在一起核对，找出要补交的病例、缺失的序列和需要复核的标注。**

这是一个独立开发的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件。在对话里给出路径，右栏按研究编号、序列和标注建立只读清单。点开病例查看 NIfTI 切片与 Mask，再通过对话筛选、导出结果。文件保留原位，插件不复制或重命名原件，也不创建软链接。

[设计与交互](./docs/产品与交互.md) · [初始清单](./docs/initial.csv) · [复核后清单](./docs/paired.csv) · [MIT 许可](./LICENSE)

![对话与整批影像盘点](./docs/dsh-inventory.png)

## 在对话中验收 0.2.1

已从本地目录安装过旧版的用户，先保存进行中的工作，从系统托盘完全退出并重新打开 DSH。新建标准模式会话。首次安装见下方。

**无需模型。** 在对话输入框逐条发送下面的命令。每条独立发送。关闭右栏后，点会话右上角的「影像清单」图标可重新打开。

| 输入 | 右栏预期 |
| --- | --- |
| `/imaging 示例` | 名单 9 组、实收 8 组。16 份 NIfTI 影像、7 份 Mask，T1 和 T2 都已收到的有 7 组 |
| `/imaging 缺项` | P003、P007、P009 |
| `/imaging 缺标签` | P007 的 outcome 未填，另有 T2 标注缺项 |
| `/imaging 全部` | 恢复 9 组。点 P001 切换 T1 和 T2，仅 T2 可叠加标注 |
| `/imaging 数据/第一批` | 盘点当前工作区下的指定路径。支持带空格的本机路径，请换成实际目录 |

**自然语言。** 使用已配置模型且允许工具调用的标准模式会话。将下面的目录、序列和名单换成课题实际要求。对话内容包括输入的路径会交给所选模型，建议使用脱敏目录和编号。本插件返回给模型的内容仅含汇总数量和状态，病例明细与图像由本机面板读取。

> 请用影像数据检查插件整理 D:\示例\第一批。对照 expected.csv，要求 T1、T2 和 T2 的 Mask，核对分组和结局。
>
> 只看有缺项的。
>
> 在这些病例里再筛出缺病例表标签的。
>
> 恢复全部，筛出必需序列都收到的病例。

自然语言调用的工具是 `inspect_imaging_data` 和 `filter_imaging_data`。在已设为「完全权限」的本机会话里，对话工具和 `/imaging` 均可只读检查工作区外的指定绝对路径。例如 `/imaging "D:\示例\第一批"`。其他权限模式下，对话工具读取工作区外目录前必须获得单次批准，斜杠命令请在目标工作区内使用。插件不会修改权限设置。拒绝或取消授权时不生成新清单。

两种方式使用会话内存中的同一份索引。筛选不会重扫或改写文件。新盘点替换当前会话的上一批，保留最近更新的 8 个会话，重启后需重新盘点。

![从病例和具体序列查看影像及配对标注](./docs/dsh-case.png)

上图使用合成资料，左侧回复由本地测试模型按脚本生成，工具和右侧界面运行在 DSH 0.3.0-rc.3 Web 宿主中。右栏宽度超过 580 像素时展示三栏。较窄时顶部切换序列，点「返回」换病例。右栏「导出当前」仅导出筛选结果。左栏「影像数据检查」保留原有手动复核页，可指定配对并导出整批。两页的人工操作独立。

### 盘点口径

- 仅给目录时按可识别的文件名和目录分组，不推断课题要求。实收组数排除整例未收和无法分组项。序列覆盖只按 NIfTI 计算，重复序列按同组计一次。必需序列齐全只说明检出所需序列，不保证标注或标签可用。
- 对话盘点只在目录第一层查找名称明确的 CSV/XLSX。唯一的 `expected`、`应收名单` 文件按应收名单处理。唯一的 `label`、`labels`、`病例表`、`分组`、`结局` 或 `标签` 文件只匹配已有组。多份候选、字段不明确或文件异常时提示核对。手动指定的名单作为应收名单使用。
- Mask 显示整数非零值，0 代表背景。病例表按列核对填写状态，只保留是否已填。数字 0 有效，空白、NA、N/A、null、nan、none、缺失和未填按缺失处理。默认识别 group、outcome、label、class、组别、分组、标签、结局、分类、分型，可用 `labelColumn` 指定其他单列。未核对与空缺分开显示。

## Windows 快速开始

**日常使用请直接在 DeepSeek Harness 桌面客户端安装。** 装好后，直接在会话里输入 `/imaging 示例`，无需双击启动器或另开浏览器。

### 1. 准备本地目录和 Python

安装 DeepSeek Harness 桌面版和 Python，建议 Python 3.10 及以上版本。下载并完整解压本仓库，或用 Git 克隆。找到包含 `package.json`、`client.js` 和 `engine` 的文件夹，把它放在固定位置。DSH 会链接到这个目录，安装后请保留。仓库里已有编译好的界面和合成示例，试用无需安装 Node.js。

已配好 Python 依赖可直接进入第 2 步。首次使用时，在该文件夹中打开 PowerShell，执行以下命令。若电脑上使用 `py` 启动 Python，可将第一行的 `python` 换成 `py -3`。

```powershell
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
(Get-Location).Path
```

### 2. 在 DSH 桌面客户端安装

1. 打开 DeepSeek Harness，点左栏 **插件 → 添加插件**。也可以点旁边的箭头，选「安装第三方插件」。
2. 在包名输入框粘贴上一步输出的**完整文件夹路径**，例如 `D:\Plugins\dsh-research-data`，点「安装」。请换成你自己的实际路径，粘贴时不加引号。
3. 安装完成后点 **立即启用**。若已关闭弹窗，在「插件 → 已安装」中找到 `dsh-research-data` 并开启。若 DSH 提示重启，请按提示操作。
4. 点左栏 **影像数据检查**，应看到 9 个合成编号，未见异常、有缺项、待复核各 3 个。点「选择数据」可改用自己的脱敏目录。

本版面向 Windows 上的 DeepSeek Harness 0.3.0-rc.3。参考[插件管理器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/client/ui-plugin-manager/README.zh.md)和[会话右栏](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/client/ui-sidebar-right/README.zh.md)。桌面客户端和 Web 模式各自管理安装的插件。

### 可选 · 在浏览器中单独试用

双击 [Start-DSH.cmd](./Start-DSH.cmd)，保留命令窗口。在打开的浏览器中点左栏 **影像数据检查**。首次出现预览说明时点「继续」，如看到登录浮窗可直接关闭。结束时在命令窗口按 Ctrl+C。

启动器使用独立的 `%LOCALAPPDATA%\ResearchAgent\DataCheck-v01` 目录，在本机回环地址的随机端口启动 DSH Web。运行它不会给桌面客户端安装插件。启动网址包含本机访问令牌，请勿转发。

<details>
<summary>找不到 DSH，或提示 Python 缺少依赖</summary>

若 DSH 安装在自定义位置，设置包含 `DeepSeek Harness.exe` 的目录。下面的路径只是示例，请填写实际值。也可以用 `DSH_RESEARCH_CLI` 指向官方的 `resources\runtime\cli\bin\dsh.cmd`。

```powershell
$env:DSH_RESEARCH_INSTALL = 'C:\Apps\DeepSeek Harness'
$env:DSH_RESEARCH_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
& $env:DSH_RESEARCH_PYTHON -I -B -c "import numpy, nibabel, pydicom, PIL, openpyxl"
& .\Start-DSH.cmd
```

Python 以隔离模式启动，用户级安装的包可能不可见。请将依赖装到选定的解释器中。启动器优先使用指定解释器，其次是仓库内的虚拟环境。

</details>

## 左侧入口的手动复核示例

1. **看总数。** 页面默认打开随包的合成示例。8 个数据文件夹，23 个 NIfTI 文件，名单包含 9 个应收编号。初始结果为未见异常 3、有缺项 3、待复核 3。三组互斥，缺项优先，右侧仍展示全部问题。
2. **看缺的是什么。** 点击「有缺项」。P003 缺 T1，P007 缺 T2 标注和病例表结局，P009 整例未收。手动页去掉应收名单重查后，应只显示 8 组，无法从文件夹推断 P009。
3. **看为什么不能直接用。** 回到「全部」。P001 可拖动切片，开关绿色 Mask。P004 影像和标注尺寸一样，但坐标相差 11.5 mm，界面应禁止叠加。P005 是全背景标注，需要确认是否为预期阴性。
4. **亲手解决一次配对。** P006 同时有 T2_a 和 T2_b。为演示，假设已确认使用 T2_b，选中它并点「确认并复查」。应当重新检查并显示叠图，未见异常变成 4，待复核变成 2。可撤销。两份合成影像都能通过几何检查，软件无法替用户判断采集来源。
5. **看交付物。** 点「导出清单」，检查 CSV 中的 P006 和 P009。导出始终包含整批记录。点「复制问题」仅复制问题摘要，不会自动发给模型或合作方。人工选择只在当前页面保留，切换数据、重新提交设置或离开前请先导出。

## 用自己的测试目录

先用一份脱敏、可试用的小样。点「选择数据」，选择已有 DSH 工作区和可选的相对子目录，或在提供本机目录选择器时点「选文件夹」。只选具体的影像目录，避免递归扫描整块磁盘、项目源码或无关资料。只核对目录第一层指定的应收名单，不自动查找其他表格。

推荐以一个研究编号对应一次检查。样例如下。

```text
第一批/
  expected.csv
  P001/
    T1.nii.gz
    T2.nii.gz
    T2_mask.nii.gz
  P002/
    T2.nii.gz
```

- 必需序列可多选。选中一项后才可指定对应的标注目标。留空只盘点，仍会检查实际识别到的标注。第一版支持要求 T1、T2、T1CE、FLAIR、DWI、ADC、CT、PET，按目录与名称中的独立词识别。文件名中的 T1w、T2w 可分别归到 T1、T2。
- 名单选填。支持 CSV 或 XLSX 第一张表，首行含 case_id、研究编号、病例编号或 ID，编号必须唯一，带前导零的编号请在 Excel 里存成文本。多中心和多次访视请按工具实际显示的分组完整编号对照。只有名单能揭示整例未收。名单外的资料也会保留。
- 按编号搜索、筛选问题，点行查看文件及依据。切片沿原生第三轴显示，默认选标注面积较大的一层，单层灰度归一化。标注合并显示为前景。未进行临床方位校正、重采样或自动修复。
- 原件不写入。CSV、剪贴板和屏幕包含编号及相对路径，外发前需按自己的项目要求核对。检查未见异常只代表在所选规则下未发现问题，不代表身份、标注语义、解剖对齐或入组资格已核实。

## 适用范围与隐私

- 预览和标注配对支持单文件三维标量 NIfTI（`.nii` 或 `.nii.gz`）。每卷上限 67,108,864 体素、256 MiB 原始数据。标注需为整数。坐标单位或空间编码缺失、内部坐标冲突、角点差超过 0.01 mm 等情况会阻止直接叠加。
- DICOM 仅清点序列头和文件数。暂不检查 DICOM 像素及切片是否收齐，不做 DICOM 标注叠加、配准或脱敏。大目录可分批检查，单次扫描超时为三分钟。
- 示例由 [生成脚本](./tools/make_demo.py) 构造，不含真实患者。只用于科研资料整理及软件演示。提交 Issue 请使用合成示例复现，不要上传患者资料、原始路径、访问令牌或未脱敏截图。

## 开发与测试

前端构建和测试已在 Node.js 24 与 npm 11 验证。下面的命令假设已完成上面的 Python 环境安装。

```powershell
npm ci
npm run build
& .\.venv\Scripts\python.exe -m pip install pytest
& .\.venv\Scripts\python.exe -m pytest -q engine/tests
npm test
npm run test:chat
```

`test:chat` 需要本机 Chrome 和上述 DSH 桌面版，会新建临时配置并运行本机模拟模型。测试包含输入含空格的中文路径、工具调用、筛选与追加筛选、三栏阅图、窄栏切换、导出和源文件校验。可用 `npm run test:chat -- --demo` 测试内置示例。

如需在 Windows 上做真实 DSH Web 界面测试，还需要本机 Chrome。使用下列命令创建独立测试目录。测试会在其中写入截图、两份 CSV 以及 DSH 配置，不需要登录模型。

```powershell
$env:DSH_RESEARCH_HOME = Join-Path $env:TEMP ("dsh-check-" + [guid]::NewGuid())
& .\Start-DSH.cmd --verify
npm run test:web
```

## 来源和许可

本插件来自 [Research Agent](https://github.com/wwwsdg980/research-agent-showcase) 的影像工作流，按 [MIT License](./LICENSE) 开放本仓库中的插件代码和合成样例。完整 Research Agent 工程不在本次开源范围。项目与 DeepSeek 无官方隶属关系，截图中的宿主界面和商标归各自权利人所有。
