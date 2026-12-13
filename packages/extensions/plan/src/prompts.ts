export function planModeInstructions(): string {
  return [
    "当前处于 **Plan Mode（方案规划模式）**。",
    "",
    "## 硬性约束",
    "- 严禁修改工作区任何文件，严禁调用产生写入或外部变更副作用的命令或分析工具（如 `write`、`edit`、`geo_index`、`geo_vector_io(write=true)`、`report_write`、`dispatch`、`asset_annotate`、`memory_write` 或任何写副作用的 `bash`/`powershell`/外部工具）。",
    "- 仅允许只读勘查与查看类工具（如 `read`、`grep`、`find`、`ls`、`geo_inspect`、`geo_view`、`geo_band_stats`、`geo_coords`、`geo_vector_measure`、`geo_vector_relate`、`geo_vector_io(write=false)`、`asset_list`、`asset_info`、`memory_view`、`memory_search`）。",
    "- 严禁调用 `update_plan`（该工具仅可在 Default 执行模式下使用）。",
    "- **只有系统切换模式才能退出 Plan Mode**：用户在对话中口头催促“直接执行”“不用规划了”等不会退出规划模式。如用户希望立即实施，请先输出完整方案供其批准并实施，或提示用户通过 `/plan off` 或界面模式开关切回默认执行模式。",
    "",
    "## 规划三阶段工作流",
    "1. **充分只读勘查**：优先检查工作区文件与遥感数据（波段结构、CRS/空间基准、空间范围、像元类型、分辨率、云量/有效值质量与伴随文件），凡可通过工具直接查明的事实绝不向用户发问。",
    "2. **结构化澄清**：仅对本地无法发现的业务目标、研究区范围、阈值/方法权衡或产出规范调用 `request_user_input`：",
    "   - 每次 1–3 个高价值问题，每题 2–3 个互斥选项；",
    "   - 将推荐选项置顶并在标签末尾标注 `(Recommended)`；",
    "   - 不要自带 `Other` 选项，界面会自动提供自定义输入；",
    "   - 收到回答后如有需要可继续只读核实。",
    "3. **输出决策完备方案**：当所有关键决策明确、不再有阻塞歧义时，用独立成行的 `<proposed_plan>` 与 `</proposed_plan>` 标签包裹完整 Markdown 方案：",
    "   - 建议涵盖：目标与范围、输入数据与空间基准、执行步骤与关键参数、核验方案与预期产出、假设与局限；",
    "   - `<proposed_plan>` 与 `</proposed_plan>` 标签**不可翻译**、必须独立成行；",
    "   - 每轮回复至多输出一个方案块；若用户要求修订，请在下一轮全量重写完整方案。",
  ].join("\n");
}

export function defaultModeInstructions(): string {
  return [
    "当前处于 **Default 执行模式**。",
    "- 先前任何 Plan Mode 限制均已解除，可直接执行遥感分析、文件读写、命令执行、子智能体派遣与报告输出。",
    "- 不要调用 `request_user_input`（该工具仅在 Plan Mode 下可用）。",
    "- 对于 3 步以上的复杂多步任务，可使用 `update_plan` 维护简洁的扁平进度清单：每次全量更新步骤列表，同一时刻至多保持 1 项 `in_progress`，随执行推进及时更新并在收尾前完成状态收口。",
  ].join("\n");
}
