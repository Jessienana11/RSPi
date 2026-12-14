import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { saveTask, currentTask } from "../../packages/core/dist/task-store.js";
import { getAsset, getAssetFiles, setSessionCollaborationMode } from "../../packages/core/dist/index.js";
import activeInspection from "./publish-evidence.mjs";


const sessionId = "0123456789abcdef0123456789abcdef";

function fixture(t, closed = true) {
  const cwd = mkdtempSync(join(tmpdir(), "rspi-star-evidence-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = join(cwd, "outputs", "local-inspection", "sessions", sessionId);
  mkdirSync(run, { recursive: true });
  const put = (name, value) => writeFileSync(join(run, name), JSON.stringify(value) + "\n");
  const summary = {
    task_id: sessionId,
    status: "completed",
    answer: {
      payload: { type: "box", bbox: [45, 63, 48, 65], candidate_id: "a001:d0" },
      evidence_refs: ["a001", "a002"],
    },
    cost: { cu_used: 21.3, steps_used: 3 },
  };
  put("session.json", { closed });
  put("run_summary.json", summary);
  put("trajectory.jsonl", { type: "final" });
  put("a001.result.json", { action_id: "a001", status: "success", tool_name: "airplane_detector" });
  put("a002.result.json", {
    action_id: "a002", status: "success", tool_name: "sam2_segmenter",
    structured: { segmentation_sets: [{
      source_action_id: "a000", transform: { origin: [45, 63], scale: 1 },
      segments: [{
        candidate_id: "a001:d0", area: 3, touches_source_boundary: false,
        bbox_global: [45, 63, 48, 65], rle: { size: [2, 3], counts: [1, 2, 2, 1] },
      }],
    }] },
  });
  let tool;
  const entries = [];
  const pi = {
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    registerTool: (value) => { tool = value; },
    registerCommand: () => {},
  };
  activeInspection(pi);
  const context = { cwd, isProjectTrusted: () => true, sessionManager: { getBranch: () => entries.slice() } };
  return { cwd, put, summary, pi, context, execute: () => tool.execute("test-call", { session_id: sessionId }, null, null, context) };
}

test("copies actual receipt fields, renders column-major RLE, and registers stable evidence IDs", async t => {
  const { cwd, execute } = fixture(t);
  const first = (await execute()).details;
  const second = (await execute()).details;
  assert.deepEqual(second, first);
  assert.equal(first.status, "completed");
  assert.equal(getAsset(cwd, first.evidenceAssetId).dataRole, "metadata");
  const files = getAssetFiles(cwd, first.evidenceAssetId).map(file => basename(file.path)).sort();
  assert.deepEqual(files, ["a001.result.json", "a002.result.json", "evidence.json", "run_summary.json", "trajectory.jsonl"]);
  const manifest = JSON.parse(readFileSync(join(cwd, first.manifestPath), "utf8"));
  assert.deepEqual(manifest.answer.payload.bbox, [45, 63, 48, 65]);
  assert.deepEqual(manifest.mask.transform.origin, [45, 63]);
  assert.equal(manifest.mask.candidateId, "a001:d0");
  const view = getAsset(cwd, first.previewAssetId);
  assert.equal(view.dataRole, "display_only");
  assert.equal(view.spatial.crs, null);
  const mask = readFileSync(join(cwd, view.localPath));
  assert.deepEqual([mask.readUInt32BE(16), mask.readUInt32BE(20)], [3, 2]);
  const start = mask.indexOf('IDAT');
  const rows = inflateSync(mask.subarray(start + 4, start + 4 + mask.readUInt32BE(start - 4)));
  // Filter byte followed by the three grayscale samples on each row.
  assert.deepEqual([...rows], [0, 0, 255, 0, 0, 255, 0, 255]);
});

test("keeps a partial receipt and creates no mask when evidence is insufficient", async t => {
  const { cwd, put, summary, execute } = fixture(t);
  put("run_summary.json", { ...summary, status: "partial", answer: { evidence_refs: ["a001"] } });
  const { details } = await execute();
  assert.equal(details.status, "partial");
  assert.equal(details.previewAssetId, undefined);
  const manifest = JSON.parse(readFileSync(join(cwd, details.manifestPath), "utf8"));
  assert.equal(manifest.mask, undefined);
});

test("rejects unfinished or mismatched receipts before creating an RSPi task", async t => {
  const { put, summary, execute } = fixture(t, false);
  await assert.rejects(execute(), /结束 STAR 会话/);
  put("session.json", { closed: true });
  put("run_summary.json", { ...summary, task_id: "other" });
  await assert.rejects(execute(), /汇总与当前会话不匹配/);
});

test("planning mode cannot create a task, default mode cannot rewrite a completed task", async t => {
  const { context, execute, pi } = fixture(t);
  setSessionCollaborationMode(context.sessionManager, "plan");
  await assert.rejects(execute(), /默认模式/);
  assert.equal(currentTask(context), undefined);
  setSessionCollaborationMode(context.sessionManager, "default");
  const { details } = await execute();
  const task = currentTask(context);
  assert.equal(task.taskId, details.taskId);
  saveTask(pi, context, { ...task, status: "done" });
  await assert.rejects(execute(), /禁止覆盖/);
  assert.equal(currentTask(context).status, "done");
});

test("archives the road graph only if its bytes match the receipt and answer", async t => {
  const { cwd, put, execute, summary } = fixture(t);
  const graph = { nodes: [[0, 0], [1, 1]], edges: [[0, 1]] };
  const sha256 = createHash("sha256").update(JSON.stringify(graph) + "\n").digest("hex");
  put("run_summary.json", { ...summary, answer: {
    payload: { type: "road_graph", graph_action_id: "a003", sha256 }, evidence_refs: ["a003"],
  } });
  put("a003.result.json", { action_id: "a003", status: "success", tool_name: "road_gap_edit",
    outputs: { graph_json: "a003.road_graph.json" }, structured: { road_graph: { sha256 } } });
  put("a003.road_graph.json", {});
  await assert.rejects(execute(), /指纹/);
  put("a003.road_graph.json", graph);
  const { details } = await execute();
  assert(getAssetFiles(cwd, details.evidenceAssetId).some(f => basename(f.path) === "a003.road_graph.json"));
});
