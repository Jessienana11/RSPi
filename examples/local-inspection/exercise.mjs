// Deterministic, real native-Pi MCP integration exercises; not an autonomous Agent.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, parse, resolve } from "node:path";
import { loadPiMcp, parseToolResponse } from "./mcp-client.mjs";

const [workspaceArg, taskFile, scenario] = process.argv.slice(2);
if (!workspaceArg || !taskFile || !["count", "search", "field", "ship", "road"].includes(scenario)) {
  console.error("Usage: node examples/local-inspection/exercise.mjs <workspace> <task.json> <count|search|field|ship|road>");
  process.exit(1);
}

const workspace = resolve(workspaceArg);
const task = JSON.parse(await readFile(resolve(taskFile), "utf8"));
task.image_uri = resolve(dirname(resolve(taskFile)), task.image_uri);
const stem = parse(task.image_uri).name;
if (task.image_id && task.image_id !== stem && !task.image_id.endsWith(`_${stem}`)) {
  throw new Error("image_id does not match image_uri");
}
const budget = task.budgets ?? task.acceptance?.budgets;
assert(
  budget?.max_steps > 0 && budget.max_cu > 0 && budget.max_pixels > 0,
  "explicit budget required",
);

const config = JSON.parse(await readFile(resolve(workspace, ".rspi/mcp.json"), "utf8"));
const server = config.mcpServers?.["local-inspection"];
if (!server?.command) {
  throw new Error("Missing local-inspection MCP server configuration in .rspi/mcp.json");
}

const { McpClient, StdioTransport } = await loadPiMcp();
const client = new McpClient({ name: "rspi-library-exercise", version: "1", requestTimeoutMs: 150_000 });
await mkdir(resolve(workspace, "exercises"), { recursive: true });
const attempt = await mkdtemp(resolve(workspace, "exercises/run-"));
const report = {
  mode: "fixed_native_pi_mcp",
  scenario,
  passed: false,
  calls: [],
  started_at: new Date().toISOString(),
};
let sid;

async function call(name, args) {
  const response = await client.callTool(`rs_${name}`, args);
  const result = parseToolResponse(response);
  report.calls.push({ name, args, result, isError: Boolean(response.isError) });
  await writeFile(resolve(attempt, "result.json"), JSON.stringify(report, null, 2) + "\n");
  assert(!response.isError, JSON.stringify(result).slice(0, 600));
  return result;
}

async function action(name, args, reason) {
  const r = await call(name, { ...args, session_id: sid, reason: `固定接入验收：${reason}` });
  assert.equal(r.event.status, "success");
  assert.equal(r.event.result.provenance, "real");
  return { id: r.event.action_id, ...r.event.result };
}

const boxAnswer = (selected) => ({
  type: "box",
  bbox: selected.bbox.map((v, i) => (i < 2 ? Math.floor(v) : Math.ceil(v))),
  candidate_id: selected.candidate_id,
});

function startConstraints(raw) {
  const { region: _region, label: _label, ...rest } = raw ?? {};
  return {
    ...rest,
    mask_must_not_touch_boundary: Boolean(raw?.mask_must_not_touch_boundary),
  };
}

try {
  await client.connect(new StdioTransport({ command: server.command, args: server.args ?? [], cwd: workspace }));
  report.available_tools = (await client.listTools()).map((t) => t.name);
  const start = await call("inspection_start", {
    image_path: task.image_uri,
    question: task.question,
    region: task.constraints?.region,
    label: task.constraints?.label,
    task_type: task.task_type,
    constraints: startConstraints(task.constraints),
    budgets: budget,
  });
  sid = start.session_id;
  report.session_id = sid;

  let answer;
  let refs = [];
  if (scenario === "count") {
    const slices = await action(
      "image_slicing",
      { roi: task.constraints.region, method: "sahi", tile_size: 300, overlap_ratio: 0.2, max_tiles: 4 },
      "生成重叠切片检查给定区域",
    );
    const detections = [];
    for (let index = 0; index < slices.structured.tiles.length; index++) {
      const tile = await action("select_tile", { input_action_id: slices.id, index }, "引用已生成切片，不重复裁剪");
      const det = await action("airplane_detector", { input_action_id: tile.id, conf: 0.25, tile: 0 }, "真实检测当前切片");
      detections.push(det.id);
    }
    const merged = await action(
      "merge_count",
      { input_action_ids: detections, label: "airplane" },
      "按原始检测去重统计，不把WBF回执当原始检测",
    );
    const fusion = await action(
      "detection_fusion",
      { input_action_ids: detections, method: "wbf", label: "airplane" },
      "验证后执行WBF不会覆盖明确引用的常规计数依据",
    );
    answer = { type: "count", count: merged.structured.total_count, count_source_action_id: merged.id };
    refs = [...detections, fusion.id, merged.id];
  } else if (scenario === "search") {
    const images = [];
    for (const roi of task.candidate_regions) {
      images.push(await action("overview", { roi, max_side: 224 }, "构建候选缩略图供语义排序"));
    }
    const rank = await action(
      "remoteclip_roi_ranker",
      { input_action_ids: images.map((x) => x.id), query: task.search_query, top_k: images.length },
      "按文本相关性给候选区排序",
    );
    const best = rank.structured?.ranked_rois?.[0];
    assert(best, "No ranked ROI candidate");
    const crop = await action("roi_crop", { roi: best.roi }, "对高相关候选恢复原生分辨率");
    const yolo = await action("airplane_detector", { input_action_id: crop.id, conf: 0.25, tile: 0 }, "专用飞机检测");
    const dino = await action(
      "grounding_dino_detector",
      { input_action_id: crop.id, prompt: "airplane.", box_threshold: 0.25, text_threshold: 0.25 },
      "开放词汇检测作独立候选来源",
    );
    const uncertainty = await action(
      "uncertainty_roi_ranker",
      { input_action_ids: [yolo.id, dino.id], method: "score_entropy" },
      "记录未校准分数的复查优先级",
    );
    const selection = await action(
      "spatial_object_select",
      { input_action_ids: [yolo.id], criterion: "leftmost", region: best.roi, label: "airplane" },
      "从真实飞机候选中取最左目标",
    );
    const selected = selection.structured.spatial_selection.selected;
    assert(selected, "No detection candidate");
    const consensus = await action(
      "detection_consensus",
      { anchor_id: selected.candidate_id, detection_action_ids: [yolo.id, dino.id] },
      "检查双检测器高重叠支持，未达到条件允许不融合",
    );
    answer = boxAnswer(selected);
    refs = [rank.id, yolo.id, dino.id, uncertainty.id, selection.id, consensus.id];
  } else if (scenario === "field" || scenario === "ship") {
    const crop = await action("roi_crop", { roi: task.constraints.region }, "取得任务局部原生像素");
    const det =
      scenario === "field"
        ? await action(
            "grounding_dino_detector",
            { input_action_id: crop.id, prompt: "soccer field.", box_threshold: 0.25, text_threshold: 0.25 },
            "检测任务指定的开放词汇类别",
          )
        : await action(
            "ship_obb_detector",
            { input_action_id: crop.id, conf: 0.25, max_detections: 10 },
            "检测船舶旋转框",
          );
    const selected = (
      await action(
        "spatial_object_select",
        {
          input_action_ids: [det.id],
          criterion: "largest",
          label: task.constraints.label,
          region: task.constraints.region,
        },
        "选择窗口内最大检测候选",
      )
    ).structured.spatial_selection.selected;
    assert(selected, "No detection candidate");
    const mask = await action(
      "sam2_segmenter",
      { input_action_id: crop.id, candidate_id: selected.candidate_id, max_prompts: 1 },
      "对同一真实候选取得轮廓",
    );
    const segment = mask.structured.segments.find((s) => s.candidate_id === selected.candidate_id);
    assert(segment?.area > 0, "Missing mask for the selected candidate");
    if (task.constraints.mask_must_not_touch_boundary) {
      assert.equal(segment.touches_source_boundary, false);
    }
    answer = boxAnswer(selected);
    refs = [det.id, mask.id];
  } else {
    const proposal = await action(
      "road_gap_candidates",
      { graph: task.graph },
      "从公开粗路网生成缺边与局部ROI",
    );
    const reviews = [];
    for (let i = 0; i < proposal.structured.candidates.length; i++) {
      const crop = await action(
        "roi_crop",
        { roi: proposal.structured.candidates[i].roi },
        "检查候选连接两端的真实像素",
      );
      const review = await action(
        "road_link_review",
        { proposal_action_id: proposal.id, candidate_index: i, image_action_id: crop.id },
        "RGB廊道连续性核验",
      );
      if (review.structured.road_review.accepted) reviews.push(review.id);
    }
    const edit = await action(
      "road_gap_edit",
      { proposal_action_id: proposal.id, review_action_ids: reviews },
      "仅补连通过影像核验的边",
    );
    answer = { type: "road_graph", graph_action_id: edit.id, sha256: edit.structured.road_graph.sha256 };
    refs = [edit.id, ...reviews];
  }

  const validation = await call("inspection_validate_answer", {
    session_id: sid,
    answer,
    evidence_refs: refs,
  });
  assert.equal(validation.valid, true, JSON.stringify(validation.issues));
  report.finish = await call("inspection_finish", {
    session_id: sid,
    answer,
    evidence_refs: refs,
    explanation: "固定真实MCP接入验收；非独立准确率评估",
  });
  assert.equal(report.finish.status, "completed");
  const cost = report.finish.cost;
  assert(
    Number.isFinite(cost?.cu_used) &&
      Number.isFinite(cost?.steps_used) &&
      Number.isFinite(cost?.pixels_processed) &&
      cost.cu_used <= budget.max_cu &&
      cost.steps_used <= budget.max_steps &&
      cost.pixels_processed <= budget.max_pixels,
    `Budget exceeded or missing cost fields: ${JSON.stringify(cost)}`,
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
  report.finished_at = new Date().toISOString();
  await writeFile(resolve(attempt, "result.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify({ scenario, passed: report.passed, attempt, error: report.error }));
