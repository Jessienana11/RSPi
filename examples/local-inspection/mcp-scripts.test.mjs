import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseToolResponse } from "./mcp-client.mjs";

const execFileAsync = promisify(execFile);
const HERE = fileURLToPath(new URL(".", import.meta.url));

const MOCK_MCP_SERVER = `
import { createInterface } from "node:readline";

const mode = process.argv[2] ?? "ok";
let actionSeq = 0;
let lastStartArgs = null;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}

function okResult(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload) }], isError: false };
}

const tools = [
  { name: "rs_algorithm_catalog", description: "catalog", inputSchema: { type: "object", properties: {} } },
  { name: "rs_inspection_start", description: "start", inputSchema: { type: "object", properties: {} } },
  { name: "rs_roi_crop", description: "crop", inputSchema: { type: "object", properties: {} } },
  { name: "rs_grounding_dino_detector", description: "dino", inputSchema: { type: "object", properties: {} } },
  { name: "rs_spatial_object_select", description: "select", inputSchema: { type: "object", properties: {} } },
  { name: "rs_sam2_segmenter", description: "sam2", inputSchema: { type: "object", properties: {} } },
  { name: "rs_inspection_validate_answer", description: "validate", inputSchema: { type: "object", properties: {} } },
  { name: "rs_inspection_finish", description: "finish", inputSchema: { type: "object", properties: {} } },
];

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  if (req.method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: req.params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "mock-local-inspection", version: "1.0.0" },
      },
    });
  }
  if (req.method === "tools/list") {
    return send({ jsonrpc: "2.0", id: req.id, result: { tools } });
  }
  if (req.method === "tools/call") {
    const { name, arguments: args } = req.params;
    if (mode === "plain_error" && name === "rs_roi_crop") {
      return send({
        jsonrpc: "2.0",
        id: req.id,
        result: { content: [{ type: "text", text: "Plain text backend failure: OOM" }], isError: true },
      });
    }
    if (name === "rs_algorithm_catalog") {
      return send({ jsonrpc: "2.0", id: req.id, result: okResult({ tools: ["grounding_dino_detector", "sam2_segmenter"] }) });
    }
    if (name === "rs_inspection_start") {
      lastStartArgs = args;
      return send({ jsonrpc: "2.0", id: req.id, result: okResult({ session_id: "0123456789abcdef0123456789abcdef", received_constraints: args.constraints }) });
    }
    if (name === "rs_roi_crop") {
      const id = "a" + String(++actionSeq).padStart(3, "0");
      return send({ jsonrpc: "2.0", id: req.id, result: okResult({ event: { action_id: id, status: "success", result: { provenance: "real", structured: {} } } }) });
    }
    if (name === "rs_grounding_dino_detector") {
      const id = "a" + String(++actionSeq).padStart(3, "0");
      return send({ jsonrpc: "2.0", id: req.id, result: okResult({ event: { action_id: id, status: "success", result: { provenance: "real", structured: { detections: [{ candidate_id: id + ":d0", bbox: [10.4, 20.8, 30.2, 40.1] }] } } } }) });
    }
    if (name === "rs_spatial_object_select") {
      const id = "a" + String(++actionSeq).padStart(3, "0");
      return send({ jsonrpc: "2.0", id: req.id, result: okResult({ event: { action_id: id, status: "success", result: { provenance: "real", structured: { spatial_selection: { selected: { candidate_id: "a002:d0", bbox: [10.4, 20.8, 30.2, 40.1] } } } } } }) });
    }
    if (name === "rs_sam2_segmenter") {
      const id = "a" + String(++actionSeq).padStart(3, "0");
      return send({ jsonrpc: "2.0", id: req.id, result: okResult({ event: { action_id: id, status: "success", result: { provenance: "real", structured: { segments: [{ candidate_id: "a002:d0", area: 120, touches_source_boundary: false }] } } } }) });
    }
    if (name === "rs_inspection_validate_answer") {
      return send({ jsonrpc: "2.0", id: req.id, result: okResult({ valid: true, issues: [], start_constraints: lastStartArgs?.constraints }) });
    }
    if (name === "rs_inspection_finish") {
      return send({ jsonrpc: "2.0", id: req.id, result: okResult({ status: "completed", answer: args.answer, cost: { cu_used: 5.5, steps_used: 4, pixels_processed: 1000 } }) });
    }
    return send({ jsonrpc: "2.0", id: req.id, result: { content: [{ type: "text", text: "Unknown tool " + name }], isError: true } });
  }
  send({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "Method not found" } });
});
`;

function makeWorkspace(t, mode = "ok") {
  const ws = mkdtempSync(join(tmpdir(), "rspi-mcp-scripts-"));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  mkdirSync(join(ws, ".rspi"), { recursive: true });
  const serverScript = join(ws, "mock-server.mjs");
  writeFileSync(serverScript, MOCK_MCP_SERVER);
  writeFileSync(
    join(ws, ".rspi", "mcp.json"),
    JSON.stringify({
      autoEnableCodemode: false,
      mcpServers: {
        "local-inspection": {
          command: process.execPath,
          args: [serverScript, mode],
        },
      },
    }),
  );
  const imageFile = join(ws, "scene_01.png");
  writeFileSync(imageFile, "stub");
  const taskFile = join(ws, "task.json");
  writeFileSync(
    taskFile,
    JSON.stringify({
      task_id: "demo",
      image_id: "DOTA_scene_01",
      image_uri: "scene_01.png",
      question: "Find soccer field",
      task_type: "single_object_box",
      constraints: {
        region: [0, 0, 100, 100],
        label: "soccer field",
        mask_must_not_touch_boundary: true,
        target_point: [20, 30],
      },
      budgets: { max_steps: 10, max_cu: 20, max_pixels: 50000 },
    }),
  );
  return { ws, taskFile };
}

test("parseToolResponse falls back to rawText when MCP error content is plain text", () => {
  assert.deepEqual(
    parseToolResponse({ content: [{ type: "text", text: "Plain text backend failure" }], isError: true }),
    { rawText: "Plain text backend failure" },
  );
  assert.deepEqual(parseToolResponse({ structuredContent: { ok: true } }), { ok: true });
});

test("catalog.mjs and exercise.mjs work end-to-end via Pi native MCP client and forward extra constraints", async (t) => {
  const { ws, taskFile } = makeWorkspace(t, "ok");

  const catalogOut = await execFileAsync(process.execPath, [resolve(HERE, "catalog.mjs"), ws]);
  const catalogSummary = JSON.parse(catalogOut.stdout);
  assert.equal(catalogSummary.discovered, 8);
  assert.equal(catalogSummary.algorithms, 2);
  const savedCatalog = JSON.parse(readFileSync(join(ws, "catalog.json"), "utf8"));
  assert.equal(savedCatalog.transport, "native_pi_mcp_stdio");

  const exOut = await execFileAsync(process.execPath, [resolve(HERE, "exercise.mjs"), ws, taskFile, "field"]);
  const exSummary = JSON.parse(exOut.stdout);
  assert.equal(exSummary.passed, true);
  const savedRun = JSON.parse(readFileSync(join(exSummary.attempt, "result.json"), "utf8"));
  assert.equal(savedRun.passed, true);
  assert.deepEqual(savedRun.finish.answer.bbox, [10, 20, 31, 41]);
  assert.deepEqual(savedRun.calls[0].args.constraints.target_point, [20, 30]);
});

test("exercise.mjs records plain-text MCP error responses in result.json instead of crashing JSON.parse", async (t) => {
  const { ws, taskFile } = makeWorkspace(t, "plain_error");
  await assert.rejects(
    execFileAsync(process.execPath, [resolve(HERE, "exercise.mjs"), ws, taskFile, "field"]),
    (err) => err.code === 1,
  );
  const runs = readdirSync(join(ws, "exercises"));
  assert.equal(runs.length, 1);
  const savedRun = JSON.parse(readFileSync(join(ws, "exercises", runs[0], "result.json"), "utf8"));
  assert.equal(savedRun.passed, false);
  assert.match(savedRun.error, /Plain text backend failure: OOM/);
  assert.equal(savedRun.calls.at(-1).isError, true);
  assert.deepEqual(savedRun.calls.at(-1).result, { rawText: "Plain text backend failure: OOM" });
});
