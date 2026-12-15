# 可选场景：主动局部精查

本场景通过 Pi 原生 MCP 连接外部算法服务。RSPi/Pi 决定区域、工具和是否继续；不要在 RSPi 内启动另一个 LangGraph Agent。模型、影像和预算账本留在服务端，算法适配不进入框架核心。

规划模式只勘查和描述拟执行方案，等用户切回默认模式再运行。默认模式按需通过 `update_plan` 更新完整清单，同时最多一个 `in_progress`。清单只表达进度，不能替代算法回执。不要向文字模型发送非 GeoTIFF 原图。启用影像登记扩展时使用 `asset_inspect_local_image` 登记 PNG 元数据，GeoTIFF 使用 `geo_inspect`。
使用 `tool_search` 搜索 `local-inspection` / `rs_` 工具；实际名称以发现结果为准，不猜测 MCP 前缀。`rs_algorithm_catalog` 给出可用工具及输入要求。不要下载模型、安装依赖、开启训练或启动额外服务。

## 调用契约

- `rs_inspection_start` 接收绝对原图路径、原图像素 XYXY 区域、问题、`task_type`、`label` 和明确 `budgets`（`max_steps` / `max_cu` / `max_pixels`），返回 `session_id`。只用用户允许的数据目录。无地理参考的像素框不是经纬度，不输出伪造 CRS。
- 每个任务只创建一次会话；成功拿到 `session_id` 后始终复用。缺少裁剪等工具时调用 `tool_search` 发现，不能再次 start。任务 JSON 的 `constraints.region` 应映射到 start 的顶层 `region`，不原样复制到其 `constraints`。
- 每次工具调用包含本会话 `session_id`、简短事实理由 `reason`。裁剪返回动作 ID；检测以 `input_action_id` 引用成功裁剪。分割、排序、融合等只引用同会话真实结果。服务端负责前置条件、坐标转换、重复调用检查和成本记账。
- 根据结果选择继续、换区、换工具或结束。不要把候选相关性分数当检测概率，不要把空探测自动判为无效。对同一目标追加观察时保留候选身份和原图坐标。
- `rs_inspection_status` 查询预算、证据和未确认调用；发生超时先查状态，不盲目重放。精简回执保留候选 ID 与原图坐标；列表有 `has_more` 时用 `rs_inspection_result` 按动作分页读取，保留来源，不编造被截断字段。
- 定位任务 `task_type=single_object_box`：finish 的 `answer` 使用原图 bbox `[x0,y0,x1,y1]`，`evidence_refs` 列出支持答案的检测/分割动作。计数任务须引用真实合并结果。要求分割时，仅提交同目标且符合任务条件的轮廓。
- 要求同目标轮廓时，整数 bbox 对真实候选原图浮点框向外取整：左上 floor、右下 ceil；不要四舍五入。`answer.candidate_id` 指向对应检测候选，`evidence_refs` 同时列出检测和分割动作。路网任务提交 `type=road_graph`、`graph_action_id`、`sha256`，均来自实际编辑回执。
- 计数答案必须显式包含 `{"type":"count","count":整数}`，不能只写 count 或 `task_type`。提交前用 `rs_inspection_validate_answer` 核对类型、证据引用、目标身份与向外取整；检查失败不关闭会话，可补查。启用 `require_answer_validation` 的服务要求检查成功后才提交；`validation_required` 不关闭。`completed`/`partial` 最终回执会关闭会话，不能再改答案；显式 `allow_partial=true` 用于放弃。
- 同时比较多种合并算法时，计数答案用 `count_source_action_id` 指定真实合并动作，并将其列入 `evidence_refs`；不指定时，旧服务逻辑按最后一次合并核验。此显式来源字段要求场景侧支持对应契约，不能以口头解释代替来源引用。
- `rs_inspection_finish` 保存结果；核对返回 `status` 是 `completed` 还是 `partial`。不要把协议完成当作科学准确率或定位通过。无独立标注就只报告链路验收。

输出位于工作区 `outputs/local-inspection/sessions/<session_id>/`。报告注明本次实际调用、返回证据、工具预算与 API 开销、缺失观察及失败。使用 `report_write` 的证据状态表达已验证与未验证内容。若工作区启用了 `asset_publish_inspection_evidence`，可在会话结束后用 `session_id` 归档真实回执（或执行 `/inspection-evidence <session_id>`），并将返回的 `taskId` 传给 `report_write`，`evidenceAssetId` 用于 `findings.assets`，有 `previewAssetId` 才填入 `views`。MCP 的动作编号不能充当工作台资产编号。本场景下原图留在工具服务，文字调度模型仅接收任务及结构化结果；不要通过 `read` 或 `geo_view` 将大原图外发。

默认验收 CPU、单任务、1 个计算线程，不启用本地 Qwen 或 GPU 常驻模型。大图需要明确 ROI，不要无边界扫描。不同任务按需选择算法；六模块是能力分类，不是必须逐项调用的固定流水线。

## 依据回执决定下一步

- 有目标点时先按原图坐标过滤候选，左上含、右下不含。最高分候选可能偏离目标。摘要有更多候选时先用 `rs_inspection_result` 翻页再判断缺失。
- 如果没有覆盖目标点的候选，优先在授权范围内扩大窗口或切换观察区域。要求双模型支持时再调用另一检测器。证据已经符合要求则停止，避免无意义的重复调用。
- 每次动作前检查剩余步数、处理像素、CU 和收尾预留。按子调用估价，例如本示例 SAM2 的一次单目标分割包含编码和提示处理。无法负担必要核验时保留已观察证据、明确缺少哪一步，以 `partial` 收尾。不要将清单全部完成写成目标核验成功。

## 服务端任务绑定

`prepare.py` 保留来源配置中的 `task_contract`，并设置 `require_answer_validation=true` 和 `response_mode=compact`。绑定任务的图像、类别、目标点、轮廓要求和预算以服务端配置为准；重复 start 只返回已有未关闭会话，不能重置预算。仅适用于一个工作区运行一个任务、一个 MCP 服务进程；新任务用新工作区。程序初始观察与 LLM 后续动作在报告中分开标注，工具账本共同累计。
