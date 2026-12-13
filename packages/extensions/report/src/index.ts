import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { findLastCustomEntry, getAsset, listAssetsWithFiles, listProjectAssets, resolveAssetFile, stringEnum, upsertAssetAsync } from "@rspi/core";
import { getTaskDir, writeProjectFile } from "@rspi/core/paths";
import { currentTask, ensureTask, readTask, saveTask, type StoredTask } from "@rspi/core/tasks";
import type { GeoAsset, SessionEntry } from "@rspi/protocol";
import { Type } from "typebox";
import { mainUsage } from "./usage.js";
export { mainUsage };

const evidence = stringEnum(["observed", "inferred", "insufficient_evidence", "not_observed", "execution_failed"] as const);
const text = Type.String({ minLength: 1 }), list = Type.Array(text);
interface Report { taskId: string; path: string; summary: string; artifacts: string[]; evidenceIds?: string[]; updatedAt?: string; }
interface SavedManifest { taskId: string; report?: Report; assets?: ReturnType<typeof listAssetsWithFiles>; metrics?: { tokens?: number; models?: string[] }; }

function taskChangedInTurn(ctx: ExtensionContext, id: string): boolean {
  const b = ctx.sessionManager.getBranch();
  for (let i = b.length - 1; i >= 0; i--) {
    const e = b[i]; if (e.type === "message" && e.message.role === "user") return false;
    if (e.type === "custom" && e.customType === "rspi-task" && (e.data as { taskId?: string } | undefined)?.taskId === id) return true;
  }
  return false;
}
function turnLastAssistant(branch: readonly SessionEntry[]) {
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i];
    if (e.type === "message" && e.message.role === "user") return undefined;
    if (e.type === "message" && e.message.role === "assistant") return e.message;
  }
  return undefined;
}
const branchReport = (ctx: ExtensionContext, id: string) => { const h = findLastCustomEntry<Report>(ctx.sessionManager.getBranch(), "rspi-report", (d) => d?.taskId === id); return h ? { ...h.data, updatedAt: h.data.updatedAt ?? h.entry.timestamp } : undefined; };
function readManifest(cwd: string, path: string, taskId: string): SavedManifest | undefined {
  try { const s = JSON.parse(readFileSync(resolveAssetFile(cwd, path), "utf8")) as SavedManifest | null; if (s?.taskId === taskId) return s; }
  catch (e) { if (!(e instanceof SyntaxError) && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}

export function exportManifest(cwd: string, task: StoredTask, report?: Report, entries: SessionEntry[] = [], { freshReport = false, preserveUsage = false } = {}) {
  const path = relative(cwd, join(getTaskDir(cwd, task.taskId), "manifest.json")), saved = readManifest(cwd, path, task.taskId), prev = saved?.report;
  const latestReport = !freshReport && prev && (!report || (prev.updatedAt ?? "") >= (report.updatedAt ?? "")) ? prev : report;
  const prior = preserveUsage ? saved?.metrics : undefined, parent = mainUsage(entries, task.taskId);
  const assets = new Map<string, ReturnType<typeof listAssetsWithFiles>[number]>();
  if (Array.isArray(saved?.assets)) {
    for (const a of saved.assets) if (typeof a?.assetId === "string") assets.set(a.assetId, a);
  }
  const refs = Array.isArray(latestReport?.evidenceIds) ? latestReport.evidenceIds.filter((id) => typeof id === "string") : [];
  for (const a of listAssetsWithFiles(cwd, refs, task.taskId)) assets.set(a.assetId, a);
  writeProjectFile(cwd, path, JSON.stringify({
    taskId: task.taskId, goal: task.goal, status: task.status, report: latestReport, assets: [...assets.values()],
    metrics: {
      ...prior,
      models: Array.isArray(prior?.models) ? prior.models : parent.models,
      tokens: typeof prior?.tokens === "number" ? prior.tokens : parent.tokens,
    },
  }, null, 2));
  return path;
}

const esc = (v: string) => v.replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
const imgLink = (cwd: string, rp: string, a: GeoAsset) => `![${a.assetId}](${relative(dirname(resolve(cwd, rp)), resolve(cwd, a.localPath!)).split("/").map(encodeURIComponent).join("/")})`;

export default function reportExtension(pi: ExtensionAPI) {
  const child = process.env.RSPI_SUBAGENT === "1";
  pi.registerTool({
    name: "report_write", label: "写入报告", executionMode: "sequential",
    description: "Write a Markdown report with evidence asset IDs, verification and limitations. Specify taskId when revising a report for a completed task from an earlier user turn.",
    parameters: Type.Object({ taskId: Type.Optional(text), title: text, summary: text, findings: Type.Array(Type.Object({ text, status: evidence, assets: list }), { minItems: 1 }), methods: list, limitations: list, verification: Type.Optional(text), views: Type.Optional(list) }),
    async execute(toolCallId, args, _s, _u, ctx) {
      const cited = [...new Set([...args.findings.flatMap((f) => f.assets), ...(args.views ?? [])])], byId = new Map(cited.map((id) => [id, getAsset(ctx.cwd, id)]));
      for (const [id, a] of byId) if (!a) throw new Error("未登记的证据资产 " + id);
      const images = (args.views ?? []).map((id) => { const a = byId.get(id)!; if (!a.localPath || a.dataRole !== "display_only") throw new Error("嵌入图像需要 display_only 视图资产"); return a; });
      const cur = currentTask(ctx); if (child && args.taskId && args.taskId !== cur?.taskId) throw new Error("子会话只能为获派的任务写报告");
      let task: StoredTask | undefined = args.taskId
        ? (args.taskId === cur?.taskId ? cur : readTask(ctx.cwd, args.taskId))
        : (!cur || (!child && cur.status !== "running" && !taskChangedInTurn(ctx, cur.taskId)))
          ? ensureTask(pi, ctx, args.title)
          : cur;
      if (!task) throw new Error("找不到任务 " + args.taskId);
      const preserveUsage = task.legacy || (task.status !== "running" && !taskChangedInTurn(ctx, task.taskId)), dir = child ? process.env.RSPI_STEP_DIR : getTaskDir(ctx.cwd, task.taskId);
      if (!dir) throw new Error("缺少步骤目录");
      if (task.legacy && !existsSync(join(dir, "report.md"))) throw new Error("历史计划仅可修订已有报告");
      const path = relative(ctx.cwd, join(dir, "report.md"));
      writeProjectFile(ctx.cwd, path, [`# ${args.title}`, "", args.summary, "", "## 结论", "", "| 结论 | 证据状态 | 资产 |", "| --- | --- | --- |", ...args.findings.map((f) => `| ${esc(f.text)} | ${f.status} | ${f.assets.join(", ") || "—"} |`), "", "## 方法与工具", "", ...args.methods.map((s) => "- " + s), "", "## 核验", "", args.verification ?? "未提供核验说明", ...images.map((a) => imgLink(ctx.cwd, path, a)), "", "## 局限", "", ...args.limitations.map((s) => "- " + s), ""].join("\n"));
      const asset = await upsertAssetAsync(ctx.cwd, { taskId: task.taskId, localPath: path, kind: "report", dataRole: "metadata", producedBy: { tool: "report_write", toolCallId, stepId: process.env.RSPI_STEP_ID } });
      pi.appendEntry("rspi-asset", asset);
      if (!child && !task.legacy && task.status === "running" && (!args.taskId || task.taskId === cur?.taskId)) {
        task = saveTask(pi, ctx, { ...task, status: "done" });
      }
      const evidenceIds = [...new Set(cited.map((id) => byId.get(id)!.assetId))];
      const report: Report = { taskId: task.taskId, path, summary: args.summary, evidenceIds, artifacts: listProjectAssets(ctx.cwd, task.taskId).flatMap((a) => (a.localPath ? [a.localPath] : [])), updatedAt: new Date().toISOString() };
      if (!child) exportManifest(ctx.cwd, task, report, ctx.sessionManager.getBranch(), { freshReport: true, preserveUsage });
      pi.appendEntry("rspi-report", report);
      return { content: [{ type: "text", text: `${path} · ${args.summary}` }], details: report };
    },
  });
  if (child) return;
  const completed = new Set<string>();
  pi.on("session_start", () => completed.clear());
  pi.on("tool_result", (ev, ctx) => {
    if (ev.toolName !== "report_write" || ev.isError) return;
    const tid = (ev.details as Partial<Report> | undefined)?.taskId;
    const task = typeof tid === "string" ? readTask(ctx.cwd, tid) : undefined;
    if (task && !task.legacy && task.status !== "running" && taskChangedInTurn(ctx, task.taskId)) {
      completed.add(task.taskId);
      exportManifest(ctx.cwd, task, branchReport(ctx, task.taskId), ctx.sessionManager.getBranch());
    }
  });
  pi.on("agent_settled", (ev, ctx) => {
    const branch = ctx.sessionManager.getBranch();
    let task = currentTask(ctx);
    if (task?.status === "running") {
      const msg = turnLastAssistant(branch);
      const status = ev.aborted || msg?.stopReason === "error" || msg?.stopReason === "aborted" ? "failed" : "done";
      task = saveTask(pi, ctx, { ...task, status });
      completed.add(task.taskId);
    }
    for (const id of [...completed]) {
      completed.delete(id);
      const done: StoredTask | undefined = task?.taskId === id ? task : readTask(ctx.cwd, id);
      if (done && !done.legacy && done.status !== "running") exportManifest(ctx.cwd, done, branchReport(ctx, id), ctx.sessionManager.getBranch());
    }
  });
}
