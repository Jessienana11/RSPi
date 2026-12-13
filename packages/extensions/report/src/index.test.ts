import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ledgerPath, upsertAsset, withTx } from "@rspi/core";
import { readTask, saveTask } from "@rspi/core/tasks";
import type { SessionEntry, TaskRecord } from "@rspi/protocol";
import { afterEach, expect, test, vi } from "vitest";
import { extensionHarness, makeTempDirs } from "../../../cli/src/__fixtures__/extension-harness.js";
import report, { exportManifest, mainUsage } from "./index.js";

const tmp = makeTempDirs();
afterEach(() => { vi.unstubAllEnvs(); tmp.clean(); });
const msg = (role: string, tokens = 0, model = "m", extra: Record<string, unknown> = {}) => ({ type: "message", message: { role, model, provider: "local", usage: { totalTokens: tokens }, ...extra } });
const taskEv = (taskId: string, status: string) => ({ type: "custom", customType: "rspi-task", data: { taskId, status } });

test("mainUsage attributes preflight, multi-task, and cross-task report edits along rspi-task boundaries", () => {
  const entries = [
    msg("user"), msg("assistant", 10, "m1"), taskEv("t1", "running"), msg("assistant", 11, "m2"),
    msg("toolResult", 300), taskEv("t1", "done"), msg("assistant", 4, "m1"),
    msg("user"), msg("assistant", 20, "m3"), taskEv("t2", "running"), msg("assistant", 3, "m3"),
  ] as SessionEntry[];
  expect(mainUsage(entries, "t1")).toEqual({ tokens: 25, models: ["local/m1", "local/m2"] });
  expect(mainUsage(entries, "t2")).toEqual({ tokens: 23, models: ["local/m3"] });

  const cross = [
    taskEv("t1", "running"), msg("assistant", 10), taskEv("t2", "running"),
    { type: "custom", customType: "rspi-report", data: { taskId: "t1", path: "outputs/t1/report.md" } },
    msg("assistant", 20),
  ] as SessionEntry[];
  expect(mainUsage(cross, "t1").tokens).toBe(10);
  expect(mainUsage(cross, "t2").tokens).toBe(20);
});

test("writes report/manifest, starts new tasks on new turns, and preserves usage across cross-session edits", async () => {
  const cwd = tmp.create("rspi-report-"), h = extensionHarness(report, cwd);
  const input = { title: "现场核验", summary: "首份报告", findings: [{ text: "云层遮挡", status: "insufficient_evidence", assets: [] }], methods: ["光学核验"], limitations: ["云层"] };
  await expect(h.run("report_write", { ...input, findings: [{ text: "无", status: "observed", assets: ["a404"] }] })).rejects.toThrow(/资产/);

  const userTurn = (id: string) => h.entries.push({ type: "message", id, parentId: h.entries.at(-1)?.id ?? null, timestamp: new Date().toISOString(), message: { role: "user", content: id, timestamp: Date.now() } });
  userTurn("u1");
  h.entries.push(msg("assistant", 25) as SessionEntry);
  const first = (await h.run("report_write", input)).details as { path: string; taskId: string };
  expect(readFileSync(join(cwd, first.path), "utf8")).toContain("insufficient_evidence");
  expect(readTask(cwd, first.taskId)).toMatchObject({ taskId: first.taskId, status: "done" });
  const mPath = (id: string) => join(cwd, "outputs", id, "manifest.json");
  const m1 = JSON.parse(readFileSync(mPath(first.taskId), "utf8"));
  expect(m1.assets[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(m1.metrics).toMatchObject({ tokens: 25, models: ["local/m"] });
  expect(m1.metrics).not.toHaveProperty("bytesUp");

  // Same turn updates same task; next turn creates new task; explicit taskId revises old task
  expect((await h.run("report_write", { ...input, summary: "同回合更新" })).details).toMatchObject({ taskId: first.taskId, path: first.path });
  userTurn("u2");
  const second = (await h.run("report_write", { ...input, title: "二号", summary: "二号报告" })).details as { path: string; taskId: string };
  expect(second.taskId).not.toBe(first.taskId);
  await expect(h.run("report_write", { ...input, taskId: "unknown" })).rejects.toThrow(/找不到任务/);

  // Cross-session edit preserves historical usage & survives stale export from owner session
  const editor = extensionHarness(report, cwd);
  const latest = await editor.run("report_write", { ...input, taskId: first.taskId, summary: "跨会话修订" });
  await editor.emit("tool_result", { toolName: "report_write", details: latest.details });
  await editor.emit("agent_settled", { aborted: false });
  const cur = { report: { summary: "跨会话修订" }, metrics: { tokens: 25, models: ["local/m"] } };
  expect(JSON.parse(readFileSync(mPath(first.taskId), "utf8"))).toMatchObject(cur);

  expect(h.commands.has("export")).toBe(false);
  const stale = h.entries.find((e): e is Extract<SessionEntry, { type: "custom" }> => e.type === "custom" && e.customType === "rspi-report")?.data as { taskId: string; path: string; summary: string; artifacts: string[]; updatedAt?: string };
  exportManifest(cwd, readTask(cwd, first.taskId)!, stale, h.entries, { preserveUsage: true });
  expect(JSON.parse(readFileSync(mPath(first.taskId), "utf8"))).toMatchObject(cur);
});

test.each(["draft", "approved", "running", "done", "failed", "cancelled"])("does not settle or reuse a legacy %s task", async (status) => {
  const cwd = tmp.create("rspi-legacy-"), h = extensionHarness(report, cwd);
  const plan = status === "approved" ? null : "{}";
  withTx(ledgerPath(cwd), (_, s) => s("INSERT INTO tasks VALUES('t-old','old',?,?)").run(status, plan));
  h.writer.appendEntry("rspi-task", { taskId: "t-old", status });
  h.entries.push(msg("user") as SessionEntry, msg("assistant", 2) as SessionEntry);
  await h.emit("agent_settled", { aborted: false });
  expect(h.entries.filter((e) => e.type === "custom")).toHaveLength(1);
  const input = { title: "任务", summary: "修订", findings: [{ text: "结论", status: "observed", assets: [] }], methods: [], limitations: [] };
  expect((await h.run("report_write", input)).details).not.toMatchObject({ taskId: "t-old" });
  await expect(h.run("report_write", { ...input, taskId: "t-old" })).rejects.toThrow(/已有报告/);
  if (status === "done" || status === "running") {
    mkdirSync(join(cwd, "outputs/t-old"), { recursive: true });
    writeFileSync(join(cwd, "outputs/t-old/report.md"), "原报告");
    await h.run("report_write", { ...input, taskId: "t-old" });
    expect(readFileSync(join(cwd, "outputs/t-old/report.md"), "utf8")).toContain("修订");
  }
  expect(withTx(ledgerPath(cwd), (_, s) => s("SELECT status,plan_json FROM tasks WHERE task_id='t-old'").get()))
    .toEqual({ status, plan_json: plan });
});

test("keeps cited inputs and past views through settlement and report revisions", async () => {
  const cwd = tmp.create("rspi-citations-"), h = extensionHarness(report, cwd);
  saveTask(h.writer, h.ctx, { taskId: "t-past", goal: "预览", status: "done" });
  writeFileSync(join(cwd, "scene.tif"), "scene");
  writeFileSync(join(cwd, "scene.tfw"), "world");
  writeFileSync(join(cwd, "view.png"), "view");
  const scene = upsertAsset(cwd, { localPath: "scene.tif" });
  const view = upsertAsset(cwd, { taskId: "t-past", localPath: "view.png", dataRole: "display_only" });
  h.entries.push(msg("user") as SessionEntry);
  const input = { title: "分析", summary: "结论", findings: [{ text: "结果", status: "observed", assets: ["scene.tif"] }], methods: [], limitations: [] };
  const result = await h.run("report_write", { ...input, views: [view.assetId] });
  const { taskId } = result.details as { taskId: string };
  await h.emit("tool_result", { toolName: "report_write", details: result.details });
  await h.emit("agent_settled", { aborted: false });
  const read = () => JSON.parse(readFileSync(join(cwd, "outputs", taskId, "manifest.json"), "utf8")).assets;
  expect(read()).toEqual(expect.arrayContaining([
    expect.objectContaining({ assetId: scene.assetId, files: expect.arrayContaining([expect.objectContaining({ path: "scene.tfw" })]), sha256: expect.any(String) }),
    expect.objectContaining({ assetId: view.assetId, sha256: expect.any(String) }),
  ]));
  h.entries.push(msg("user") as SessionEntry);
  await h.run("report_write", { ...input, taskId, summary: "修订" });
  expect(read()).toHaveLength(3);
  expect(read()).toContainEqual(expect.objectContaining({ assetId: view.assetId }));
});

test("exportManifest aggregates task assets with companion files and sha256", () => {
  const cwd = tmp.create("rspi-manifest-assets-"), h = extensionHarness(report, cwd);
  mkdirSync(join(cwd, "inputs"), { recursive: true });
  writeFileSync(join(cwd, "inputs", "scene.tif"), "raster-bytes");
  writeFileSync(join(cwd, "inputs", "scene.tfw"), "world-bytes");
  const task: TaskRecord = saveTask(h.writer, h.ctx, { taskId: "t-assets", goal: "资产溯源", status: "done" });
  const registered = upsertAsset(cwd, { taskId: task.taskId, localPath: "inputs/scene.tif", dataRole: "quantitative" });
  const mRel = exportManifest(cwd, task);
  const manifest = JSON.parse(readFileSync(join(cwd, mRel), "utf8")) as {
    taskId: string;
    status: string;
    assets: Array<{ assetId: string; sha256?: string; files: Array<{ path: string; sha256: string }> }>;
  };
  expect(manifest).toMatchObject({ taskId: "t-assets", status: "done" });
  expect(manifest.assets).toHaveLength(1);
  expect(manifest.assets[0]).toMatchObject({
    assetId: registered.assetId,
    sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  expect(manifest.assets[0].files).toHaveLength(2);
});

test("agent_settled settles running parent tasks to done or failed and exports manifest.json", async () => {
  const cwd = tmp.create("rspi-report-settle-"), h = extensionHarness(report, cwd);
  const mPath = (id: string) => join(cwd, "outputs", id, "manifest.json");

  // 1. Normal completion -> done
  saveTask(h.writer, h.ctx, { taskId: "t-ok", goal: "正常结算", status: "running" });
  h.entries.push(msg("assistant", 12, "m1", { stopReason: "stop" }) as SessionEntry);
  await h.emit("agent_settled", { aborted: false });
  expect(readTask(cwd, "t-ok")).toMatchObject({ taskId: "t-ok", status: "done" });
  expect(JSON.parse(readFileSync(mPath("t-ok"), "utf8"))).toMatchObject({ taskId: "t-ok", status: "done", metrics: { tokens: 12, models: ["local/m1"] } });

  // 2. Aborted run -> failed
  h.entries.push(msg("user") as SessionEntry);
  saveTask(h.writer, h.ctx, { taskId: "t-abort", goal: "中止结算", status: "running" });
  await h.emit("agent_settled", { aborted: true });
  expect(readTask(cwd, "t-abort")).toMatchObject({ taskId: "t-abort", status: "failed" });
  expect(JSON.parse(readFileSync(mPath("t-abort"), "utf8"))).toMatchObject({ taskId: "t-abort", status: "failed" });

  // 3. Assistant error stopReason -> failed
  h.entries.push(msg("user") as SessionEntry);
  saveTask(h.writer, h.ctx, { taskId: "t-err", goal: "错误结算", status: "running" });
  h.entries.push(msg("assistant", 5, "m2", { stopReason: "error" }) as SessionEntry);
  await h.emit("agent_settled", { aborted: false });
  expect(readTask(cwd, "t-err")).toMatchObject({ taskId: "t-err", status: "failed" });
  expect(JSON.parse(readFileSync(mPath("t-err"), "utf8"))).toMatchObject({ taskId: "t-err", status: "failed", metrics: { tokens: 5, models: ["local/m2"] } });
});
