# 影像数据集盘点 · Imaging Dataset Inventory

收到一批科研影像，合作方想知道还缺哪些文件，课题组想知道有多少组可以先做 T2 分析。**缺少 T1 的那一组，已有的 T2 和标注还能用吗？**

**影像数据集盘点** 是一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）插件。用一句话指定目录，Agent 根据目录结构和你的说明组织资料，本机插件只读核对影像、分割标注（Mask）和病例表。你可以在会话右栏翻片、叠加标注、查看排除原因，再把当前候选导出为 CSV。

**[体验 v0.6.4 开发版，查看完整演示与安装说明](https://github.com/wwwsdg980/dsh-research-data/tree/feat/v0.6-dataset-workflow)** · [下载开发版 ZIP](https://github.com/wwwsdg980/dsh-research-data/archive/refs/heads/feat/v0.6-dataset-workflow.zip) · [使用当前 main 分支的 v0.5.0](#试用合成示例)

## 同样是 4 组，为什么多出来的资料不同？

一项研究要求同时有 T1、T2、已填写的结局，以及能和 T2 配对的标注。合成示例中应收 9 组、实收 8 组，逐步筛选后留下 **3 组**。

- **改研究条件。** 问「如果不要求 T1，还剩多少组？」试算为 4 组。P003 缺 T1，已有的 T2 和标注能配对。你可以先看影响，原清单仍保留 3 组。
- **核实标注来源。** 保留 T1 要求，从排除明细打开 P006。这个编号下有两套 T2。向标注者核实使用的是 T2_b 并确认后，候选变为 4 组。这次多出来的是 P006。

[![DSH 会话右栏展示 P006 的两套 T2 底图和青绿色 Mask 试叠加](https://raw.githubusercontent.com/wwwsdg980/dsh-research-data/374fc74effd96b60ee8651ce96cc4fe3ab4079d0/docs/dsh-review-session.png)](https://github.com/wwwsdg980/dsh-research-data/tree/feat/v0.6-dataset-workflow#试用合成示例)

*上图为 v0.6.4 开发版的 DSH Web 合成示例，对话由脚本模拟。右侧正在试叠加，尚未确认底图。*

开发版还可以[在 DICOM 上切换候选标注层](https://github.com/wwwsdg980/dsh-research-data/blob/feat/v0.6-dataset-workflow/docs/dsh-candidate-overlay.png)、核对病例表标签，并查看同次检查和训练集划分的复核线索。[查看开发版使用指南](https://github.com/wwwsdg980/dsh-research-data/blob/feat/v0.6-dataset-workflow/docs/使用指南.md) · [查看阶段测试记录](https://github.com/wwwsdg980/dsh-research-data/blob/feat/v0.6-dataset-workflow/docs/v0.6.4-测试报告.md)

## 试用合成示例

以下操作适用于当前 `main` 分支的 **v0.5.0**。[安装插件](#windows-快速开始)后，在 DSH 标准模式会话输入 `/imaging 示例`。示例自带[应收名单](./demo-data/expected.csv)，不用准备自己的数据或配置模型。

| 想知道什么 | 在对话框输入 | 预期结果 |
| --- | --- | --- |
| 该向合作方补要什么？ | `/imaging 缺项` | P003 缺 T1，P007 缺 T2 标注和结局，P009 整组未收到 |
| 整批中哪些组的 T2 能配对？ | `/imaging 配对 T2` | P001、P002、P003、P008 共 4 组 |
| 尺寸相同就能叠加吗？ | `/imaging 网格不符` | 点开 P004，查看影像与标注的物理位置偏差 |

在 v0.5.0 中，上表的每条命令都从整批开始筛选。如果已配置支持工具调用的模型，先输入 `/imaging 缺项`，再问「在这几组里，只看 T2 影像和标注能配对的」。右栏只留下 **P003**。点开原图核对标注，返回列表导出时，清单仍保留缺 T1 的提醒。

[查看影像和 Mask 叠加](./docs/dsh-t2-review.png) · [查看单组 CSV](./docs/t2-review.csv) · [整批清单](./docs/initial.csv) · [产品设计](./docs/产品与交互.md)

## Windows 快速开始

准备 DeepSeek Harness 桌面版和 Python（建议 3.10 及以上）。main 分支的 v0.5.0 面向 DSH 0.3.0-rc.3，仓库已包含编译好的界面和合成数据，试用无需安装 Node.js。

1. [下载 main 分支 ZIP](https://github.com/wwwsdg980/dsh-research-data/archive/refs/heads/main.zip) 并完整解压，或用 Git 克隆。在包含 `package.json`、`client.js` 和 `engine` 的目录打开 PowerShell，执行以下命令。若电脑使用 `py`，第一行可改为 `py -3 -m venv .venv`。

   ```powershell
   python -m venv .venv
   & .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   (Get-Location).Path
   ```

2. 在 DSH 左栏打开 **插件 → 添加插件**（或「安装第三方插件」），把最后一行输出的完整目录路径粘贴到包名框，点击「安装」和「立即启用」。按提示重启，安装后请保留该目录。插件显示为「影像数据集盘点」，安装包名为 `dsh-research-data`。
3. 新建标准模式会话，输入 `/imaging 示例`。右栏显示「应收 9 组」即可开始。若右栏已关闭，点击会话右上角的「影像清单」图标。

[浏览器试用、安装排错和开发测试](./docs/使用指南.md)

## 换成自己的数据

新建标准模式会话，选择支持工具调用的模型。先给出整理请求，再按需补充课题要求。

> 帮我整理 "D:\示例\第一批" 的影像数据，在右侧展示。

> 对照 expected.csv，核对 T1、T2、T2 标注和结局字段。

原始文件保留在本机。支持 NIfTI 和经典单帧灰度 DICOM 预览，必需序列检查针对 NIfTI。使用候选清单前请核实编号、访视与标注来源。

普通对话中的文字和路径会发给所选模型。希望路径留在本机时，在目标工作区使用 `/imaging 数据/第一批`。导出的 CSV 含编号和相对路径，分享前请核对。

[本地命令](./docs/使用指南.md#本地命令) · [DICOM 与标注](./docs/使用指南.md#dicom-和-nifti-放在同一个目录时) · [手动复核](./docs/使用指南.md#手动复核) · [格式与隐私](./docs/使用指南.md#适用范围与隐私)

## 来源和许可

这个插件从 [Research Agent](https://github.com/wwwsdg980/research-agent-showcase) 的影像工作流中独立出来。本仓库的插件代码和合成数据以 [MIT License](./LICENSE) 开源。项目由社区独立开发，与 DeepSeek 无官方隶属关系。截图中的宿主界面和商标归各自权利人所有。
