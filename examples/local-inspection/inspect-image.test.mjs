import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  getAsset,
  setSessionCollaborationMode,
  upsertAsset,
} from "../../packages/core/dist/index.js";
import registerImageInspection, { inspectPng } from "./inspect-image.mjs";
import { grayscalePng } from "./preview.mjs";

function isolatedAgentDir(t) {
  const prev = process.env.PI_CODING_AGENT_DIR;
  const dir = mkdtempSync(join(tmpdir(), "rspi-agent-"));
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("reads actual PNG size without returning pixels; rejects corrupt header and non-PNG", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rspi-png-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "source.png");
  const bytes = grayscalePng(Buffer.alloc(17 * 23), 17, 23);
  writeFileSync(file, bytes);

  const info = inspectPng(root, file);
  assert.equal(info.width, 17);
  assert.equal(info.height, 23);
  assert.equal(info.format, "PNG");
  assert.equal(info.data, undefined);

  bytes[20] ^= 1;
  writeFileSync(file, bytes);
  assert.throws(() => inspectPng(root, file), /IHDR/);

  writeFileSync(file, "not a PNG");
  assert.throws(() => inspectPng(root, file), /IHDR/);
});

test("rejects symlink escape unless the destination directory is explicitly allowed", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rspi-png-"));
  const outside = mkdtempSync(join(tmpdir(), "rspi-data-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const target = join(outside, "source.png");
  writeFileSync(target, grayscalePng(Buffer.alloc(6), 2, 3));
  symlinkSync(target, join(root, "link.png"));

  assert.throws(() => inspectPng(root, "link.png"), /允许/);
  assert.equal(inspectPng(root, "link.png", [outside]).height, 3);
});

test("planning mode returns dimensions without registering the source as an asset", async (t) => {
  isolatedAgentDir(t);
  const cwd = mkdtempSync(join(tmpdir(), "rspi-png-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "source.png"), grayscalePng(Buffer.alloc(6), 2, 3));

  const ctx = { cwd, isProjectTrusted: () => true, sessionManager: { getBranch: () => [] } };
  setSessionCollaborationMode(ctx.sessionManager, "plan");
  let tool;
  registerImageInspection({
    registerTool: (v) => { tool = v; },
    appendEntry: () => assert.fail("unexpected asset"),
  });
  assert.equal(tool.name, "asset_inspect_local_image");

  const { details } = await tool.execute("inspect", { path: "source.png" }, null, null, ctx);
  assert.equal(details.height, 3);
  assert.equal(details.assetId, undefined);
});

test("default mode registers pixel asset, blocks display_only overwrites, and requires project trust", async (t) => {
  isolatedAgentDir(t);
  const cwd = mkdtempSync(join(tmpdir(), "rspi-png-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "source.png"), grayscalePng(Buffer.alloc(12), 4, 3));
  writeFileSync(join(cwd, "mask.png"), grayscalePng(Buffer.alloc(6), 2, 3));

  const entries = [];
  let tool;
  registerImageInspection({
    registerTool: (v) => { tool = v; },
    appendEntry: (customType, data) => entries.push({ customType, data }),
  });

  const untrusted = { cwd, isProjectTrusted: () => false, sessionManager: { getBranch: () => [] } };
  await assert.rejects(tool.execute("t0", { path: "source.png" }, null, null, untrusted), /信任/);

  const ctx = { cwd, isProjectTrusted: () => true, sessionManager: { getBranch: () => [] } };
  const { details } = await tool.execute("t1", { path: "source.png" }, null, null, ctx);
  assert.ok(details.assetId);
  assert.equal(details.spatial.frame, "pixel");
  assert.equal(details.spatial.crs, null);
  assert.deepEqual(details.spatial.bbox, [0, 0, 4, 3]);
  assert.equal(getAsset(cwd, details.assetId)?.kind, "image");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].customType, "rspi-asset");

  const preview = upsertAsset(cwd, { localPath: "mask.png", kind: "image", dataRole: "display_only" });
  await assert.rejects(tool.execute("t2", { path: preview.assetId }, null, null, ctx), /显示预览/);
  await assert.rejects(tool.execute("t3", { path: "mask.png" }, null, null, ctx), /显示预览/);
});

test("skips registration inside subagent worker processes", (t) => {
  const prev = process.env.RSPI_SUBAGENT;
  process.env.RSPI_SUBAGENT = "1";
  t.after(() => {
    if (prev === undefined) delete process.env.RSPI_SUBAGENT;
    else process.env.RSPI_SUBAGENT = prev;
  });
  let registered = false;
  registerImageInspection({ registerTool: () => { registered = true; } });
  assert.equal(registered, false);
});
