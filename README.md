# 影像数据检查 · DSH Research Data

**把影像目录和课题名单放在一起核对，找出要补交的病例、缺失的序列和需要复核的标注。**

这是一个独立开发的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件。它在本机运行，按研究编号整理资料，支持 NIfTI 切片与 Mask 叠加，导出整批 CSV。插件不改动影像原件，不需要模型、API Key 或 Research Agent 后端。

[下载 v0.1.0 源码与示例](https://github.com/wwwsdg980/dsh-research-data/archive/refs/tags/v0.1.0.zip) · [设计与交互](./docs/产品与交互.md) · [初始清单](./docs/initial.csv) · [复核后清单](./docs/paired.csv) · [MIT 许可](./LICENSE)

![在 DSH 内核对 9 个模拟研究编号与标注](./docs/dsh-main.png)

## Windows 快速开始

**日常使用请直接在 DeepSeek Harness 桌面客户端安装。** 装好后，在客户端左栏打开「影像数据检查」。无需双击启动器或另开浏览器。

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

以上步骤对应 DeepSeek Harness 0.2.2-rc.1 的[插件管理器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/client/ui-plugin-manager/README.zh.md#L52-L69)。桌面客户端和 Web 模式有[各自的插件配置](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/apps/desktop/README.zh.md#L118-L144)。已用桌面版自带的命令行在独立桌面配置中验证本地安装和模块加载，用 Web 模式验证页面交互和导出。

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

## 90 秒走完示例

1. **看总数。** 页面默认打开随包的合成示例。8 个数据文件夹，23 个 NIfTI 文件，名单包含 9 个应收编号。初始结果为未见异常 3、有缺项 3、待复核 3。三组互斥，缺项优先，右侧仍展示全部问题。
2. **看缺的是什么。** 点击「有缺项」。P003 缺 T1，P007 缺 T2 标注，P009 整例未收。去掉应收名单重查后，应只显示 8 组，无法从文件夹推断 P009。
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
```

如需在 Windows 上做真实 DSH Web 界面测试，还需要本机 Chrome。使用下列命令创建独立测试目录。测试会在其中写入截图、两份 CSV 以及 DSH 配置，不需要登录模型。

```powershell
$env:DSH_RESEARCH_HOME = Join-Path $env:TEMP ("dsh-check-" + [guid]::NewGuid())
& .\Start-DSH.cmd --verify
npm run test:web
```

## 来源和许可

本插件来自 [Research Agent](https://github.com/wwwsdg980/research-agent-showcase) 的影像工作流，按 [MIT License](./LICENSE) 开放本仓库中的插件代码和合成样例。完整 Research Agent 工程不在本次开源范围。项目与 DeepSeek 无官方隶属关系，截图中的宿主界面和商标归各自权利人所有。
