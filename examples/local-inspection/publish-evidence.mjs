import { readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { projectTarget, resolveAssetFile, upsertAssetAsync, sessionCollaborationMode } from "../../packages/core/dist/index.js";
import { getTaskDir, writeProjectFile } from "../../packages/core/dist/paths.js";
import { activeTaskId, ensureTask, readTask } from "../../packages/core/dist/task-store.js";
import { grayscalePng } from "./preview.mjs";
import registerImageInspection from "./inspect-image.mjs";

const { Type } = createRequire(new URL("../../packages/core/package.json", import.meta.url))("typebox");

const sessionPattern = "^[0-9a-f]{32}$";
const sessionRoot = "outputs/local-inspection/sessions";
const toolName = "asset_publish_star_inspection";

function maskPreview(rle) {
  if (!Array.isArray(rle?.size) || rle.size.length !== 2) throw new Error("STAR 掩膜的 RLE 尺寸无效");
  const [sourceHeight, sourceWidth] = rle.size;
  const pixels = sourceHeight * sourceWidth;
  if (
    !Number.isSafeInteger(pixels) || !Number.isSafeInteger(sourceHeight) || !Number.isSafeInteger(sourceWidth) ||
    sourceHeight < 1 || sourceWidth < 1 || !Array.isArray(rle.counts) ||
    rle.counts.some((count) => !Number.isSafeInteger(count) || count < 0) ||
    rle.counts.reduce((sum, count) => sum + count, 0) !== pixels
  ) throw new Error("STAR 掩膜的 RLE 尺寸或长度无效");

  const scale = Math.min(1, 1024 / Math.max(sourceHeight, sourceWidth));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const pixelsOut = Buffer.alloc(width * height);
  let run = 0;
  let runEnd = rle.counts[0];
  // STAR encodes columns consecutively and starts with a background run.
  for (let x = 0; x < width; x++) {
    const column = Math.floor(x * sourceWidth / width) * sourceHeight;
    for (let y = 0; y < height; y++) {
      const index = column + Math.floor(y * sourceHeight / height);
      while (index >= runEnd) runEnd += rle.counts[++run];
      const offset = y * width + x;
      const shade = run % 2 === 1 ? 255 : 0;
      pixelsOut[offset] = shade;
    }
  }
  return { bytes: grayscalePng(pixelsOut, width, height), width, height };
}

function readRun(cwd, sessionId) {
  if (!new RegExp(sessionPattern).test(sessionId)) throw new Error("无效的 STAR session_id");
  const expected = join(realpathSync(cwd), sessionRoot, sessionId);
  const run = projectTarget(cwd, expected);
  if (run !== expected) throw new Error("STAR 会话目录包含符号链接");

  const load = (name) => readFileSync(resolveAssetFile(run, name));
  const session = JSON.parse(load("session.json").toString("utf8"));
  if (session?.closed !== true) throw new Error("请先调用 rs_inspection_finish 结束 STAR 会话");
  const summaryBytes = load("run_summary.json");
  const summary = JSON.parse(summaryBytes.toString("utf8"));
  if (summary?.task_id !== sessionId || !["completed", "partial"].includes(summary.status))
    throw new Error("STAR 汇总与当前会话不匹配");

  const files = [
    { name: "run_summary.json", bytes: summaryBytes },
    { name: "trajectory.jsonl", bytes: load("trajectory.jsonl") },
  ];
  const evidence = [];
  let mask;
  const target = summary.answer?.payload?.candidate_id;
  for (const actionId of new Set(summary.answer?.evidence_refs ?? [])) {
    if (!/^a[0-9]+$/.test(actionId)) throw new Error("STAR 汇总含无效的证据动作 ID");
    const name = actionId + ".result.json";
    const bytes = load(name);
    const result = JSON.parse(bytes.toString("utf8"));
    if (result?.action_id !== actionId) throw new Error("STAR 证据回执与动作 ID 不匹配");
    files.push({ name, bytes });
    evidence.push({ actionId, tool: result.tool_name, status: result.status, file: name });
    const answer = summary.answer?.payload;
    if (answer?.type === "road_graph" && answer.graph_action_id === actionId) {
      const graphName = actionId + ".road_graph.json";
      if (result.status !== "success" || result.tool_name !== "road_gap_edit" || result.outputs?.graph_json !== graphName)
        throw new Error("道路图回执与文件不匹配");
      const graph = load(graphName);
      const digest = createHash("sha256").update(graph).digest("hex");
      if (digest !== answer.sha256 || digest !== result.structured?.road_graph?.sha256)
        throw new Error("道路图指纹与提交答案不匹配");
      files.push({ name: graphName, bytes: graph });
    }
    if (!target || result.status !== "success") continue;
    for (const group of result.structured?.segmentation_sets ?? []) {
      const segment = group.segments.find(
        (candidate) => candidate.candidate_id === target && candidate.area > 0 &&
          candidate.touches_source_boundary === false && candidate.rle,
      );
      if (!segment?.rle) continue;
      mask = {
        preview: maskPreview(segment.rle),
        actionId,
        sourceActionId: group.source_action_id,
        candidateId: target,
        bbox: segment.bbox_global,
        transform: group.transform,
      };
      break;
    }
  }
  if (summary.answer?.payload?.type === "road_graph" && !files.some(file => file.name.endsWith(".road_graph.json")))
    throw new Error("缺少道路图证据");
  return { summary, files, evidence, mask };
}

async function publishInspection(pi, ctx, sessionId, toolCallId) {
  if (!ctx.isProjectTrusted()) throw new Error("STAR 精查归档需要受信任的项目");
  if (sessionCollaborationMode(ctx.sessionManager) === "plan") throw new Error("请切回默认模式后归档");
  const run = readRun(ctx.cwd, sessionId);
  const link = ctx.sessionManager.getBranch().findLast((entry) =>
    entry.type === "custom" && entry.customType === "rspi-star-inspection" && entry.data?.sessionId === sessionId);
  const previous = link && readTask(ctx.cwd, link.data.taskId);
  if (previous?.legacy) throw new Error("旧版计划只允许读取，请在新会话归档");
  if (link && (!previous || previous.status !== "running" || activeTaskId(ctx) !== previous.taskId))
    throw new Error("原任务已结束或不在当前任务中，禁止覆盖历史证据");
  const active = previous ?? ensureTask(pi, ctx, run.summary.task?.question || "主动局部精查");
  const dir = relative(ctx.cwd, join(getTaskDir(ctx.cwd, active.taskId), "active-inspection", sessionId));
  for (const file of run.files) writeProjectFile(ctx.cwd, join(dir, file.name), file.bytes);

  const { mask } = run;
  const manifestPath = join(dir, "evidence.json");
  const previewPath = mask && join(dir, "mask-preview.png");
  if (mask && previewPath) writeProjectFile(ctx.cwd, previewPath, mask.preview.bytes);
  writeProjectFile(ctx.cwd, manifestPath, JSON.stringify({
    taskId: active.taskId,
    starSessionId: sessionId,
    status: run.summary.status,
    coordinateFrame: "original image pixels, [x0, y0, x1, y1), left closed and right open",
    answer: run.summary.answer,
    cost: run.summary.cost,
    summary: "run_summary.json",
    trajectory: "trajectory.jsonl",
    evidence: run.evidence,
    mask: mask && {
      file: "mask-preview.png",
      actionId: mask.actionId,
      sourceActionId: mask.sourceActionId,
      candidateId: mask.candidateId,
      originalPixelBbox: mask.bbox,
      transform: mask.transform,
    },
  }, null, 2) + "\n");

  const producedBy = { tool: toolName, toolCallId };
  const record = await upsertAssetAsync(ctx.cwd, {
    taskId: active.taskId, localPath: manifestPath, kind: "other", dataRole: "metadata",
    companions: run.files.map((file) => join(dir, file.name)), producedBy,
  });
  pi.appendEntry("rspi-asset", record);
  let previewAssetId;
  if (mask && previewPath) {
    const preview = await upsertAssetAsync(ctx.cwd, {
      taskId: active.taskId, localPath: previewPath, kind: "image", dataRole: "display_only", producedBy,
      spatial: { frame: "pixel", crs: null, width: mask.preview.width, height: mask.preview.height },
    });
    pi.appendEntry("rspi-asset", preview);
    previewAssetId = preview.assetId;
  }

  if (!previous) pi.appendEntry("rspi-star-inspection", { sessionId, taskId: active.taskId });
  const details = {
    taskId: active.taskId, starSessionId: sessionId, status: run.summary.status,
    evidenceAssetId: record.assetId, previewAssetId, manifestPath, cost: run.summary.cost,
  };
  return details;
}

export default function activeInspection(pi) {
  if (process.env.RSPI_SUBAGENT === "1") return;
  registerImageInspection(pi);
  pi.registerTool({
    name: toolName,
    label: "归档 STAR 精查证据",
    description: "Publish a finished STAR inspection receipt and referenced evidence in the active RSPi task. Returns registered asset IDs for report_write.",
    executionMode: "sequential",
    parameters: Type.Object({ session_id: Type.String({ pattern: sessionPattern }) }),
    async execute(toolCallId, { session_id: sessionId }, _signal, _update, ctx) {
      const details = await publishInspection(pi, ctx, sessionId, toolCallId);
      return { content: [{ type: "text", text: JSON.stringify(details) }], details };
    },
  });
  pi.registerCommand("star-evidence", {
    description: "归档已结束的 STAR 会话。用法 /star-evidence <session_id>。",
    async handler(args, ctx) {
      const details = await publishInspection(pi, ctx, args.trim(), randomUUID());
      const assets = [details.evidenceAssetId, details.previewAssetId].filter(Boolean).join("、");
      ctx.ui.notify(`STAR ${details.status} · 资产 ${assets} · ${details.manifestPath}`, "info");
    },
  });
}
