import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BUILTIN_SUBAGENT_NAMES, configFor, getAgentDir, getAsset, isBuiltinSubagentName, parseSubagentMarkdown, resolveAssetFile, SUBAGENT_NAME_RE } from "@rspi/core";
import { getTaskDir, projectDirectory } from "@rspi/core/paths";
import { ensureTask } from "@rspi/core/tasks";
import { Type } from "typebox";
import { addUsage, boundedText, ChildRunError, emptyUsage, runChild, runSubagentWorker, SubagentWorkerPool } from "./child.js";
export { boundedText, runChild, runSubagentWorker, SubagentWorkerPool };

interface RoleInfo { name: string; description: string; tools: string[]; toolsCsv: string; prompt: string; model?: string; maxTurns: number; }
interface TaskProgress { agent: string; stepId: string; status: "pending" | "running" | "done" | "failed"; summary?: string; assets: string[]; tokens?: number; log?: string; }

const builtInRole = (name: string) => [process.argv[1] ? join(dirname(process.argv[1]), "agents", name + ".md") : "", join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "resources", "agents", name + ".md")].filter(Boolean).find((p) => existsSync(p));
const fileSig = (p: string) => { const s = statSync(p, { bigint: true, throwIfNoEntry: false }); return s ? `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` : "-"; };
function roleDirSig(dir: string): { sig: string; names: string[] } {
  const ds = statSync(dir, { bigint: true, throwIfNoEntry: false });
  if (!ds) return { sig: "-", names: [] };
  let files: string[];
  try { files = readdirSync(dir).filter((f) => f.endsWith(".md") && SUBAGENT_NAME_RE.test(f.slice(0, -3))).sort(); }
  catch { return { sig: "err", names: [] }; }
  return { sig: `${ds.ino}:${ds.mtimeNs}:${ds.ctimeNs}[${files.map((f) => `${f}=${fileSig(join(dir, f))}`).join(",")}]`, names: files.map((f) => f.slice(0, -3)) };
}
const roleCache = new Map<string, { sig: string; roles: RoleInfo[] }>();

function loadRole(cwd: string, name: string, trusted: boolean): RoleInfo {
  if (!SUBAGENT_NAME_RE.test(name)) throw new Error("无效的角色名称");
  const projPath = join(".pi", "agents", name + ".md"), fromProj = trusted && existsSync(join(cwd, projPath));
  const base = fromProj ? cwd : getAgentDir(), rel = fromProj ? projPath : join("agents", name + ".md");
  let src = existsSync(join(base, rel)) ? readFileSync(resolveAssetFile(base, rel), "utf8") : "";
  if (!fromProj && !src.trim() && isBuiltinSubagentName(name)) { const b = builtInRole(name); if (b) src = readFileSync(b, "utf8"); }
  if (!src.trim()) throw new Error(`找不到角色 ${name}，请运行 rspi init`);
  const p = parseSubagentMarkdown(src, name);
  return { name: p.name, description: p.description, tools: p.tools, toolsCsv: p.tools.join(","), prompt: p.prompt, model: p.model, maxTurns: p.maxTurns };
}

export function listAvailableRoles(cwd: string, trusted: boolean): RoleInfo[] {
  const gDir = join(getAgentDir(), "agents"), pDir = join(cwd, ".pi", "agents");
  const g = roleDirSig(gDir), p = trusted ? roleDirSig(pDir) : { sig: "-", names: [] };
  const key = `${cwd}\0${gDir}\0${trusted ? 1 : 0}`, sig = `${g.sig}|${p.sig}`, hit = roleCache.get(key);
  if (hit?.sig === sig) return hit.roles;
  const names = new Set<string>([...BUILTIN_SUBAGENT_NAMES, ...g.names, ...p.names]);
  const roles: RoleInfo[] = [];
  for (const n of [...names].sort((a, b) => a.localeCompare(b))) try { roles.push(loadRole(cwd, n, trusted)); } catch { /* skip invalid */ }
  if (roleCache.size > 16) roleCache.clear();
  roleCache.set(key, { sig, roles });
  return roles;
}

function nextStepOffset(cwd: string, id: string): number {
  const dir = join(getTaskDir(cwd, id), "steps");
  if (!existsSync(dir)) return 0;
  try {
    return readdirSync(dir).reduce((max, name) => {
      const m = /^step-(\d+)$/.exec(name);
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
  } catch { return 0; }
}

export default function subagentExtension(pi: ExtensionAPI) {
  if (process.env.RSPI_SUBAGENT === "1") return;
  const pool = new SubagentWorkerPool();
  pi.on("session_shutdown", () => pool.close());
  pi.on("before_agent_start", (event, ctx) => {
    const roles = listAvailableRoles(ctx.cwd, ctx.isProjectTrusted());
    if (roles.length) event.systemPromptOptions.sections.rspi_subagents = ["Available subagent roles for dispatch:", ...roles.map((r) => `- ${r.name}: ${(r.description || "Custom role").slice(0, 160)} (tools: ${r.toolsCsv}; maxTurns: ${r.maxTurns}${r.model ? `; model: ${r.model}` : ""})`)].join("\n");
  });

  pi.registerTool({
    name: "dispatch", label: "派遣子任务", executionMode: "sequential", description: "Run independent subtasks in parallel in isolated subagent role processes, reporting progress and evidence.",
    parameters: Type.Object({ tasks: Type.Array(Type.Object({ agent: Type.String({ pattern: "^[a-zA-Z0-9_-]+$" }), prompt: Type.String({ minLength: 1 }) }), { minItems: 1, maxItems: 8 }) }),
    async execute(_call, args, signal, onUpdate, ctx) {
      const trusted = ctx.isProjectTrusted(), config = configFor(ctx);
      if (!args.tasks.length || args.tasks.length > config.subagent.maxTasks) throw new Error("子任务数量超过配置");
      const roles = args.tasks.map((t) => loadRole(ctx.cwd, t.agent, trusted));
      const id = ensureTask(pi, ctx, "并行子任务").taskId, offset = nextStepOffset(ctx.cwd, id);
      const items: TaskProgress[] = args.tasks.map((t, i) => ({ agent: t.agent, stepId: `step-${offset + i + 1}`, status: "pending", assets: [] }));
      const usage = emptyUsage(), useWarm = SubagentWorkerPool.canUseWarmPool(process.argv[1]);
      const update = () => onUpdate?.({ content: [{ type: "text", text: items.map((s) => `${s.agent} ${s.status}`).join("\n") }], details: { taskId: id, tasks: items.map((x) => ({ ...x, assets: [...x.assets] })) } });
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(config.subagent.maxConcurrency, items.length) }, async () => {
        while (next < items.length) {
          const i = next++, item = items[i], role = roles[i], model = role.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined), stepId = item.stepId;
          try {
            signal?.throwIfAborted();
            const dir = projectDirectory(ctx.cwd, relative(ctx.cwd, join(getTaskDir(ctx.cwd, id), "steps", stepId))), log = join(dir, randomUUID() + ".jsonl");
            item.log = relative(realpathSync(ctx.cwd), log); item.status = "running"; update();
            const cbs = { signal, log, onActivity: (t: string) => { item.summary = t; update(); }, onEntry: (e: { type: string; customType?: string; data?: unknown }) => {
              if (e.type !== "custom" || !e.data || typeof e.data !== "object") return;
              if (e.customType === "rspi-asset" && "assetId" in e.data && typeof e.data.assetId === "string") { const a = getAsset(ctx.cwd, e.data.assetId); if (a?.taskId === id) { if (!item.assets.includes(a.assetId)) item.assets.push(a.assetId); pi.appendEntry("rspi-asset", a); } }
              else if (e.customType === "rspi-report" && "taskId" in e.data && e.data.taskId === id) pi.appendEntry("rspi-report", e.data);
            } };
            const promptText = "Task assignment:\n" + args.tasks[i].prompt;
            const res = useWarm
              ? await pool.run(process.argv[1], { cwd: ctx.cwd, agentDir: getAgentDir(), trusted, taskId: id, stepId, stepDir: dir, tools: role.tools, model, rolePrompt: role.prompt, prompt: promptText, maxTurns: role.maxTurns }, cbs)
              : await runChild({ cli: process.argv[1], cwd: ctx.cwd, maxTurns: role.maxTurns, env: { RSPI_SUBAGENT: "1", RSPI_TASK_ID: id, RSPI_STEP_ID: stepId, RSPI_STEP_DIR: dir }, args: ["--mode", "json", "-p", "--no-session", trusted ? "--approve" : "--no-approve", "--tools", role.toolsCsv, ...(model ? ["--model", model] : []), "--append-system-prompt", role.prompt, "--", promptText], ...cbs });
            item.status = "done"; item.summary = res.summary; item.tokens = res.tokens; addUsage(usage, res.usage);
          } catch (e) { if (e instanceof ChildRunError) { item.tokens = e.usage.totalTokens; addUsage(usage, e.usage); } item.status = "failed"; item.summary = e instanceof Error ? e.message : String(e); }
          update();
        }
      }));
      return { content: [{ type: "text", text: items.map((i) => `${i.agent} ${i.status} ${i.summary ?? ""} ${i.assets.join(" ")}`.trim()).join("\n") }], details: { taskId: id, tasks: items }, usage, isError: items.some((i) => i.status === "failed") };
    },
  });
}
