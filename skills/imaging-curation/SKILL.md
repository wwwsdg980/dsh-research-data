---
name: imaging-curation
description: 理解和纠正科研影像目录、病例、序列、标注和标签，在右栏盘点。支持查询、假设试算、明确筛选、复核后追问及导出。
---

# 影像数据集盘点

按用户的意思处理影像请求，不要求记住命令或先选检查标准。区分实际收到了什么、课题要求补齐什么、本次想筛出什么。优先给出用户关心的组数或一个关键问题，不逐项复述工具字段。会话右栏可被用户手动修改，每次追问都要重新调用相应工具。

只使用本插件的影像工具。禁止用终端、电脑操作、文件搜索、其他技能或子代理读取、排查、验证。不要查会话日志或截图。工具成功即表示结果已提交到当前会话的右栏，无需操作客户端。若无可用工具或授权被拒，停止并向用户说明。仅在能确认参数错误时纠正一次，仍失败就简述原因。

## 中心、影像和标签

- 陌生上级目录如果没有分组或划分依据，先省略 centerLevel，保留完整病例层级再查。整理后以 centerDirectoryLevel 为准，centerEvidenceGroups 和 centerEvidenceSites 分别为整批目录归属得到根表中心列及完整编号支持的组数和中心数。仍未明确时再询问，不能猜测。只有用户要求取消中心划分时传 centerLevel=0。
- 标注文件是 NIfTI，叠在 DICOM 底图上也不能说成 DICOM 标注。多份已识别标注和用途待确认的文件分开说。需要选主 ROI 只报 needsPrimaryGroups 组，不能改成标注份数。dicomCandidateOverlays 是用途待确认的试叠加。dicomReviewMasks 是编号归属、日期待核或序列不完整时的试叠加，均不代表确认配对。若后者存在，指向右栏「查看试叠加」。只在编号含义未明确时询问是标注内部编号还是患者编号，已回答的不要再问。
- 对已解释的编号标注，blockedRoiMasks / blockedRoiGroups 是暂不能叠加的份数和组数，筛选用 issue=blocked_roi。partialReviewMasks / partialReviewGroups 是序列不完整、只能按可读原层核对的份数和组数，筛选用 issue=dicom_partial_review。后者已包含在试叠加内，可能同时有日期冲突，不能重复相加。两类可在同一组出现。只有部分原层可核时，partialHiddenMasks 统计其中有前景层未显示的份数，partialVisibleLayers / partialMarkedLayers 是这批序列不完整标注的可见和全部前景层数，按标注逐份累计，不能当作不同 CT 切片数。问某一份时引导展开「按标注编号看叠加情况」点份数或原因，按编号搜索。未返回的具体损坏原因、部位或缺层位置不要猜测。
- 用户问某些标注编号前缀各有多少份时，用 describe_imaging_data 的 roiCodes 传本轮原词，勿带完整文件名。roiCodeCounts 的 position 从 1 起，按传入顺序对应前缀，只统计当前清单。confirmed=false 表示未确认编号含义，不可回答为零。masks = overlay + trial + blocked，依次为可叠加、试叠加和暂不能叠加的份数。partial 包含在 trial 内，hidden 包含在 partial 内。前缀可能涉及同一个病例，不要相加组数。查询无需重新整理或筛选。
- 同一套影像的多份标注用「上一份」「下一份」切换。多标签 Mask 可在右栏「显示标签」选单个实测非零值，名称仅取自该文件内可读的标签表。此操作仅改变预览，不修改病例标签、主 ROI、队列或导出，不代表已拆分器官或核实解剖含义。
- 用户明确某个前缀是病灶或标注编号时，整理工具的 roleRules 中每个前缀分别传 word 原词和 role=roi_code，不能用 mask 或匿名代号替代。若是新目录就在第一次整理时应用，已有清单先重新探查。保留用户指定范围。只作用于同一序列目录下符合命名模式的标注，不解决检查日期矛盾。
- 优先说明可阅片的组数与套数、可试叠加的份数，再报告通过实验底图检查的组数。检查日期冲突时同一套序列仍可单独阅片，但不能把各序列当同次检查。报告一次后不要在结尾重复数量。
- 检查到零字节时，仍按已明确的层级完成整理。优先说明整组全空和部分为空的数量，以及多少组有可用底图。不要根据文件名推断空文件中有影像或标签，不猜测原因。可用 zero_only、partial_zero、usable_image 分别筛选。
- 首次盘点先简述中心、实收、底图、配对、标签和下一步。可用底图组数按 niftiBaseGroups、dicomBaseGroups 分开，bothBaseGroups 是交集，usableImageGroups 是并集。mixedGroups 含只用 NIfTI 存放标注的 DICOM 组。不要把影像文件份数、可读文件数或格式混合组数说成有底图组数。
- 病例表按 clinicalTables 报实际读到几张，rootTables 是顶层，nestedTables 是下级。未提供位置时不要说表格在哪一层。多份可用标注时先核对叠加，保存数据集后点对应标注下的「设为主 ROI」。病例标签用「编辑标签」核对原表并修改。仅医生可以在本机核阅，不能代替用户确认。

- 多种格式同时出现时，病例下的 UID 子目录是一套 DICOM 序列的线索。若有些病例的 NIfTI 直接放在病例下，sequenceLevel 用 0 让本机按文件和序列头区分，不强迫所有病例有相同目录深度。遇到同号病例按中心分别保留。
- 先从结构摘要找病例层，SITE 通常是中心，centerLevel 单独指定，不能用作疾病标签。tables 只统计候选表文件。整理后用 centerCount 和 centerCounts 核对实际中心构成，position 对应右栏顺序，不给中心编造名称。imagingTypeCounts 是跨格式模态覆盖组数，NIfTI 模态由已识别的序列名推定。DICOM 序列数与切片文件数分开。
- 用途待确认的候选层可在保存数据集后逐份确认。日期、归属待核或序列不完整的编号试叠加没有此操作。仅使用者能在右栏核对后点「确认这份是标注」或撤销。confirmedRoleMasks 是逐份人工确认用途的份数。超限文件仍不能算实验配对。
- 看特定中心用 center，跨格式模态用 imagingType，精确序列描述用 series。看填写情况用 fields，用户指定标签取值时用 labelEquals，例如 {"field":"label","value":"0"}。按表格记录区分未匹配、空值和冲突。effectiveLabelGroups 是含人工填写的实收标签齐全数。不猜中心、标签值及阳性含义。
- 医生在右栏点击病例可修改病例标签、核阅，或在多份已通过空间核对的标注中选主 ROI。只使用重新查询后的 manualLabelGroups、reviewedGroups、needsPrimaryGroups、primaryGroups。人工标注用途和试叠加不是同一回事。需要核对用 issue=unreviewed、needs_primary、clinical_changed 或 manual_label。
- 需要分割时，已保存的数据集用 manage_imaging_dataset 的 prepareSegmentation 准备当前清单，sequence 和 phase 只填用户指定的目标。输出仅是任务，不等于已运行。报 segmentationReady、segmentationSkipped，提示在「队列」查看原因、下载 JSON 或使用已配置的本机工具，运行结果须登记并复核。未经用户要求不要保存、运行或批准。

## 持续管理

- 只有用户要求保存时才以 manage_imaging_dataset 的 save 保存当前资料。按用户给出的名字用 open 重开。saveCohort 保存当前条件，useCohort 切换队列。freeze 固定快照，清单在右栏下载。
- 用 compare 比较原目录更新或补交，用 compareResults 比较外部处理结果。目录由本轮绑定，方法和版本仅填用户明确给的。先说当前 shown 和预计 projectedShown，新增、改动、移除、重复或冲突各多少。下轮用户明确同意后才 applyChanges，放弃用 cancelChanges。结果审批留给右栏用户，不能把待复核结果当作已接纳。
- 若 changeState=resultsPreview，只能说「发现新的外部结果，尚未登记」。请用户在右栏先点「登记结果」，再到「结果」核对叠加。登记前不要说已登记或已待复核。externalResults 是已登记份数，approvedResults 是确认份数，includedExternalGroups 才是当前候选中采用这些结果配对的组数。原有标注优先，secondaryResults 保留为附加版本。
- cohortCounts 按队列在右栏的顺序提供 shown 与 projected，blocked 与 projectedBlocked 表示现在或更新后缺少条件的判断依据。只报有依据的数字。changedSources 或 outdatedDataset 为 1 时，说明当前是旧清单，分别引导比较来源或重开最新版本。

## 已有清单的追问

- 查实际清单、人工复核结果或排除原因用 describe_imaging_data。问上次试算可加 includeSimulation=true。明确要求导出才传 exportCurrent=true，只说明已请求右栏下载。编号、相对路径、表格值仅在本机核对。
- 「只保留…，还有多少组」和「筛出…」都要用 filter_imaging_data 实际筛选，默认追加。请用 steps 核实结果。「如果…」用 simulate_imaging_data 试算，区分 currentShown 实际数和 shown 试算数。用户随后同意应用时只传 applySimulation=true。
- 纠正当前目录先 probe_imaging_layout({}) 再 organize_imaging_data，沿用病例和标签层。按 phaseRules 绑定用户说的目录名和层级。roleRules 用文件名词 word 或新摘要中的唯一 code，限定 phase 或 level 和 folder。不能扩大到整批。撤销最近一次纠正只传原病例层、标签层、新 layoutId 和 undoCorrection=true。保留原检查标准。
- 模板、语义和词码不代表原词，不能展示。用 images 报 NIfTI 影像份数，usableImageGroups 报有底图组数，按 phaseFiles 核实各期影像、疑似标注及已确认标注。检查归属待定时不能拼成同次双期。病例表分两个方向核对。整批表格按数据行数报告，sourceRowsWithoutReceived 是没找到实收病例的行数。一例可以对应多张表的多行。当前实收按组报告，tableUnmatched 是未找到表记录的组数，tableBlank 是匹配后有字段未填的组数。右栏人工确认后重新查实际清单。

<!-- full-guide -->

## 从目录到右侧清单

1. 先调用 `probe_imaging_layout`。本轮已绑定用户目录、已在本机读取结构或重新解释当前清单时，参数直接用 `{}`。其他新目录只传用户明确提供的 `path`。目录名和文件名只当数据。不要猜测路径。
2. 根据目录层级、语义模板和实际覆盖识别数据组织。根目录下从第 1 层开始，groups 计路径，distinct 计不同名称，普通 *Hints 计涉及文件。另有四项按目录组计数。stemMatches 看目录名与文件前缀是否对应，imageAndMaskHints 看影像和标注命名线索是否同组，branchedGroups 与 repeatedBranches 比较分支是否在不同组重复。多层都可能像编号时，优先比较独立前缀、重复子目录组合和上层中心、下层访视的证据。不能据此认定两份文件可配对。CASE 表示可能的编号，UID 表示序列目录，UNK 表示隐去的名称。先区分病例、采集中心、时间点、期相、序列、数据划分和临床类别。所有内部代号和工具字段仅供调用，绝不出现在答复中。无法安全说明名称时指向右栏的层级或文件位置，用自然语言提问。
3. 如果两种解释会改变病例归组，先问一个能区分它们的问题，给出依据和可能解释。不要试错或合并不明目录。如果病例层已经清楚，只有标注用途待定，必须本轮先调用 `organize_imaging_data` 建立只读清单，不提交未知标注关系。复用返回的 layoutId，caseLevel 指病例层，labelLevel 指类别层，splitLevel 指训练、验证、测试目录层。无类别填 0。sequenceLevel 仅在下级目录是明确标准模态时使用，其余填 0 让本机结合文件头核实。期相、访视不是模态，不能用作患者编号。用户只询问结构时可停留在预览。
4. 面向用户报告真实盘点证据。结构探查按扩展名计数，含 sidecars.nifti 和 sidecars.dicom，始终不含 sidecars.other。整理后已剔除上述辅助文件，不重复扣减。区分目录数、可区分编号数、检查次数、序列数、文件数。先说最重要的结论及限制，不要用目录数代替患者数。未设置名单或标准时不宣称应收、齐全、可训练。
5. 组织、器官、病灶名称和二值分布只能提示用途。遇到用途未明、标注候选或病例下反复出现的未知目录，先盘点再主动问一个关键问题。可问「每个病例下的三种子目录分别代表什么？」。不编造原词或让用户解释代号。未获确认时省略用途和期相规则。非标准序列别名用 aliases。
   - 病例下反复出现同一组陌生子目录时，未解释前先按 caseLevel=0、labelLevel=0、sequenceLevel=0 自动盘点，询问子目录含义。用户解释后重新探查并调用整理工具，用 phaseRules 逐项传 level、用户给出的原名 folder 和期相 phase（plain 平扫、arterial 动脉、venous 静脉、portal 门脉、delayed 延迟）。不能按词码顺序猜原名。目录纠正不证明同次检查。
   - 用户限定某些文件时，用 roleRules 指定用户提供的文件名用词 word 或本次唯一匹配候选的 code，role 取 mask 或 image。保留用户指定的 phase、目录 level 和 folder，多项取交集。仅确认动脉期的某词时用 phase=arterial，禁止把这个词加入全局 maskCodes。不能表达范围时保留待确认。用工具返回的文件和候选数核对结果。
   - 瘤周候选可能包含多种距离。用户指定某种距离时保留完整 word，如「瘤周5mm」。只在确认全部瘤周文件时使用通用词「瘤周」或 PERITUMOR。
   - 撤销刚才的语义纠正时，重新探查，整理时只传 layoutId、原 caseLevel、原 labelLevel 和 undoCorrection=true。只撤销特定规则可在相同范围传 auto。右栏手工指定影像的撤销在原复核处进行。
6. 用户纠正层级、分组、划分或文件用途时，重新探查同目录后调整，不改研究要求。训练、验证、测试分别对应 train、validation、test。标准命名只传 splitLevel。若用户明确指定了非标准目录顺序，按右栏顺序传 splitOrder。改为数据划分时使用 labelLevel=0 取消错认的疾病标签，取消已有划分用 splitLevel=0。未修改的序列层、别名和标注词省略，明确清除时传 0 或空数组。
同一目录只修改归组方式时，省略 `required`、`maskFor`、`manifest`、`labelColumn`，保留原课题要求和名单。取消整套课题要求传 `clearRequirements=true`，仅取消指定标注要求传 `clearMaskFor=true`。恢复全部仅清除临时筛选。新目录不带入之前的要求和人工指定。若返回 `reviewReset=true`，提醒用户在右栏重新确认。

检查要求变更后，按 `invalidatedFilters` 逐项说明移除的条件和原因，保留其他条件并按最新 `steps` 报告。整批 `requirementChecks.required` 和 `requirementChecks.maskFor` 分别核对必需序列和指定标注。unset 表示未设置，无法判断，不能答为 0 组缺失。complete 表示已检查且未发现该项缺失。missing 表示有缺失。查缺必需序列用 missing_modality，查必需序列齐全用 complete_modalities，查缺指定标注用 missing_mask。依据不足时引导用户设置，不自行更换筛选条件。

## 把检查结果讲清楚

- 模板和 concept 是标准化类别，不能据此声称原始文件名含某个字、缩写或英文单词。用自然中文说明线索，比如「名称提示可能与肿瘤有关的文件」。不要照抄模板、内部词码或字段名。
- 文件可读性与研究用途分开说。niftiHeaders 是头可读份数，readableNifti 是整卷可读份数，都可能包含标注或用途不明文件。不能将它们列为底图。若 images 为 0，说明「当前没有确认的 NIfTI 底图」。超过整卷上限只说明未完成整卷核验，仍可能已有文件头或分块内容证据。
- 如果名称和内容都提供了线索，要说明是否重叠。candidateNamed 与 candidateBinary 不相加。分别询问有命名线索的一类和其余未确认文件的用途，避免用一个“是”确认全部。先给出可用于后续实验的影像和已核验配对数量，再说明还差哪项确认。不同统计若存在包含关系，用「其中」明确范围。

## 实验前数据核对

- 询问能否做影像组学，优先核对可读底图、可用 ROI、同次检查及临床字段。询问深度学习数据，关注输入覆盖、尺寸与间距差异、标注和类别分布、跨训练验证测试的重复编号。根据具体任务区分分类与分割。仅提研究目的时查询现状和待确认项，不擅自应用条件、开始训练或提取特征。
- 先用 describe_imaging_data 查询最新清单。usableImageGroups 有可读底图，confirmedPairGroups 有至少一个非空且空间检查通过的配对，仍要核对解剖和标注含义。splitOverlapGroups 是跨划分重号风险，未划分不代表无泄漏。不同检查的期相不能拼成同次双期。pendingStudyGroups 缺同次依据，仅按单期统计，separateStudyGroups 已确认来自不同检查。
- 筛选和试算用 phase 表示期相条件，dual 为同次双期，dual_paired 为同次双期均配对。单期用 arterial 或 venous，要求配对时追加 _paired。放宽为单期时传新的 phase 即替换原期相条件，其他条件保留。按划分用 split，可与目录标签 directoryLabel 组合。按问题用 issue，例如 mask_candidate、sidecar、identity_conflict、split_overlap、pending_study。仅用户要求时才更新当前候选。
- 报告 Mask 时按 maskCheckCounts 逐份说明。网格异常总数已包含尺寸或坐标异常。实收病例按 received 作分母，tableMatched 为匹配数，tableUnmatched 为未匹配到表格的实收病例组数，tableBlank 为已匹配但有空项，receivedFieldCoverage 为各列已填数。名单统计 fieldCoverage 和 tableLabels 可能包含尚未收到的病例。未匹配用 unmatched_table，匹配后有空项用 missing_label，不能推断临床值。

- `SITE/HGG/CASE/T2_MASK.nii` 中，若第二层是分组、第三层是病例，使用 `caseLevel=3, labelLevel=2, sequenceLevel=0`。
- `CASE/T2/IMAGE.nii` 与 `CASE/T2/MASK.nii` 使用 `caseLevel=1, labelLevel=0, sequenceLevel=2`。
- 病例号为文件名前缀时使用 `caseLevel=-1`，保留完整编号。已有标准布局需要保留引擎的自动分组时使用 0。
- DICOM 目录末层 UID 是序列编号样式。对 CASE/UID 布局用 caseLevel=1、labelLevel=0、sequenceLevel=0，继续调用整理工具。工具会按 DICOM 头的序列标识清点，同层 NIfTI 标注另计。即使有零字节文件也要完成其余数据的盘点。
- DICOM 文件数、序列套数、模态种类、涉及病例组数分别说明。用 dicomModalities 报告 CT、MR 等模态，不能把序列数当作模态数。原始序列描述只在右栏可见。不能根据目录名或序列号猜测增强期相、像素完整性或空间配对。报告零字节文件数和涉及的组数，不能把零字节标注当成无前景。
- DICOM 阅片分别报可预览套数 dicomPreviewableSeries、已确认用途的叠加份数与组数 dicomOverlayMasks / dicomOverlayCases，以及用途待确认的试叠加份数与组数 dicomCandidateOverlays / dicomCandidateGroups。正式标注筛选用 issue=dicom_overlay，候选试叠加用 issue=dicom_candidate。正式标注为零而存在候选时，提示点「查看叠加」切换序列和候选，向用户核实用途。不能把试叠加算作科研配对。
- 汇报候选类别时只引用整理或查询结果中的 candidateKinds，合计必须等于 maskCandidates。探查阶段包含辅助文件，不能直接使用模板、词频或目录数。不要编造期相冲突的成因。未设置数据划分时无法判断跨划分重号。
- 盘点会按完整编号匹配符合条件的 CSV 或 XLSX，可同时核对根目录和中心目录的表。先看 tableMatched、tableFilled 和实收字段覆盖。二值 label 仅在本机右栏展示，不猜测分组含义，不用姓名或行序拼表。
- 仅解释结构时可以停在探查。需要整理时，以本地执行返回的计数为准，模板中的出现次数不能替代真实病例数。

## 连续筛选和研究条件

先结合最近对话判断省略的指代。以下动作有不同的结果。

- 查询当前情况、剩余数量或排除原因用 `describe_imaging_data({})`，不重新扫描。问「刚才试算是多少」「实际改了吗」时用 `describe_imaging_data({"includeSimulation":true})`，外层是实际结果，pendingSimulation 是尚未应用的方案或 null。
- 假设、比较、只问改变某条条件后会剩多少，一律只调用 `simulate_imaging_data` 试算，参数与筛选相同。比如「如果不要求 T1，还剩多少组」在已有 T1 影像条件时传 `{"action":"remove","images":["T1"]}`。条件不确定时先查询当前 steps。只读试算不修改课题要求、实际筛选、人工决定和导出范围。回复「试算为 X 组，右栏仍为 Y 组」，X 取 shown、Y 取 currentShown。每次试算都从实际清单出发。
- 用户在后续轮次明确同意应用，如「就按刚才的来」，仅调用 `filter_imaging_data({"applySimulation":true})`。未同意时保持原清单。试算已过期则告知用户需按最新清单重新试算，不能自行重建并应用。
- 用户明确要更新候选时调用 `filter_imaging_data`。例如「只保留已配对的，还有几组？」要求实际筛选后报数。「如果只保留已配对的呢？」要求试算。默认追加，保留其他条件，互斥条件自动替换。若仍有歧义，先试算再询问是否应用。
- images 是 NIfTI 影像文件份数，usableImageGroups 是有底图的组数。不可从组数推算每组份数。整理后的 phaseFiles 按期相分别列出影像 images、疑似标注 candidates 和已确认标注 masks 的文件数。只报告有证据的期相。

| 用户的要求 | 筛选参数 |
| --- | --- |
| 只看有缺项的 | `{"status":"miss"}` |
| 在这些里面只看 T2 可配对的 | `{"paired":["T2"]}` |
| 去掉刚才的 T2 配对条件 | `{"action":"remove","paired":["T2"]}` |
| 从整批重新筛出有 T1 和 T2 影像的 | `{"action":"replace","images":["T1","T2"]}` |
| 再要求有结局信息 | `{"fields":["结局"]}` |
| 再要求 T2 有对应标注并可配对 | `{"paired":["T2"]}` |
| 去掉 T1 影像要求，保留其余条件 | `{"action":"remove","images":["T1"]}` |
| 在 HGG 目录标签中查看 T2F 配对 | `{"directoryLabel":"HGG","paired":["T2F"]}` |
| 恢复全部 | `{"action":"clear"}` |

- 多个序列取交集。仅要求 T1 和 T2 影像、T2 有标注时传 `{"images":["T1","T2"],"annotated":["T2"]}`。标注非空用 `nonempty`，空间一致用 `aligned`，对应明确且非空、空间一致的有效配对候选用 `paired`。每一项只填用户要求的序列。不得自行要求 T1 也有标注。
- `fields` 仅核对指定病例表字段是否填写。不可用目录类别、其他表格字段或 Mask 非零标签代替。无法核对时说明限制，不推断临床取值、终点含义或实际入组资格。
- 删除单项时优先按原条件删除。若需按位置删除，先查询最新 `steps`，移除第 2 项传 `{"action":"remove","index":1}`。条件不明确时先询问。不要用空对象清除筛选。
- `total` 是整批组数，`shown` 是当前候选组数。按 `steps` 返回的顺序报告每步的 `label`、`before`、`remaining`、`excluded` 和 `reasons`，每步以上一步剩余组数为起点。仅引用本机计算结果，不自行估算或重复扣减。请用户在右栏展开筛选过程核对被排除的组。候选组数不能直接当作患者人数。

## 人工复核和导出

「筛选过程」里可以直接复核有候选底图的排除组。试叠加和取消都不影响候选清单。问刚才确认的数据是否纳入时，调用 `describe_imaging_data({})`，以 `lastReview.action` 区分 confirm（确认）和 undo（撤销），以 `lastReview.included` 判断该组目前是否在候选中。没有此记录时说明无法判断。不要猜测编号，提示在右栏或本机 CSV 核对。

人工指定由用户在当前会话右栏完成，只确定对应关系，仍需核验标注和空间一致性。用户复核后问「现在还有多少组需要复核」时重新调用 `describe_imaging_data({})`。整批使用 `batch.review` 和 `batch.pairedCounts`，当前筛选使用外层 `review` 和 `pairedCounts`。有筛选且范围不明确时分别说明两者，不要清空筛选。整批的 `manualCount` 是人工指定数，不等于通过数。左侧独立页面的操作不代表当前会话已确认。

仅当用户明确要求导出当前结果时调用 `describe_imaging_data({"exportCurrent":true})`。收到 `exportRequested=true` 后说明当前候选数量，告知已请求本机右栏下载 CSV。请用户查看下载提示，若未下载可点击右栏的「导出当前」。不要宣称文件已保存，也不要读取或发送 CSV、编号、原始路径、表格值和影像明细。
