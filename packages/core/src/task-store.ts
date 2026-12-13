import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import type { SessionEntry, TaskRecord, TaskStatus } from "@rspi/protocol";
import { withLedger, withTx } from "./db/index.js";
import { getTaskDir, projectDirectory } from "./paths.js";
import { ledgerPath } from "./registry/index.js";

interface TaskContext { cwd: string; sessionManager: { getBranch(): SessionEntry[] }; }
interface EntryWriter { appendEntry(type: string, data: unknown): void; }

export type StoredTask = (TaskRecord & { legacy?: false }) | {
  taskId: string; goal: string; status: TaskStatus | "draft" | "approved" | "cancelled"; legacy: true;
};

function lastTaskId(ctx: TaskContext): string | undefined {
  if (process.env.RSPI_SUBAGENT === "1") return process.env.RSPI_TASK_ID;
  const branch = ctx.sessionManager.getBranch();
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i];
    if (e.type === "custom" && e.customType === "rspi-task" && typeof (e.data as Partial<TaskRecord> | undefined)?.taskId === "string")
      return (e.data as TaskRecord).taskId;
  }
}

export function readTask(cwd: string, id: string): StoredTask | undefined {
  const dbPath = ledgerPath(cwd);
  return existsSync(dbPath) ? withLedger(dbPath, true, (_, s) => {
    const row = s("SELECT goal,status,plan_json IS NOT NULL AS legacy FROM tasks WHERE task_id=?").get(id);
    if (!row) return;
    const goal = String(row.goal), status = row.status as StoredTask["status"];
    if (row.legacy || status === "draft" || status === "approved" || status === "cancelled") {
      return { taskId: id, goal, status, legacy: true };
    }
    return { taskId: id, goal, status };
  }) : undefined;
}

export function currentTask(ctx: TaskContext): TaskRecord | undefined {
  const id = lastTaskId(ctx), task = id ? readTask(ctx.cwd, id) : undefined;
  return task?.legacy ? undefined : task;
}

export function activeTaskId(ctx: TaskContext): string | undefined {
  const task = currentTask(ctx);
  return task?.status === "running" ? task.taskId : undefined;
}
export const taskId = () => "t-" + randomUUID().slice(0, 12);

export function saveTask(pi: EntryWriter, ctx: TaskContext, task: TaskRecord): TaskRecord {
  if (process.env.RSPI_SUBAGENT === "1") throw new Error("任务只能由父会话写入");
  const dir = getTaskDir(ctx.cwd, task.taskId);
  projectDirectory(ctx.cwd, relative(ctx.cwd, dir));
  projectDirectory(ctx.cwd, ".pi/rspi");
  const saved: TaskRecord = { taskId: task.taskId, goal: task.goal, status: task.status };
  withTx(ledgerPath(ctx.cwd), (_, s) => {
    const result = s(`INSERT INTO tasks(task_id,goal,status) VALUES(?,?,?)
      ON CONFLICT(task_id) DO UPDATE SET goal=excluded.goal,status=excluded.status
      WHERE tasks.plan_json IS NULL AND tasks.status IN ('running','done','failed')`).run(saved.taskId, saved.goal, saved.status);
    if (!result.changes) throw new Error("不能覆盖历史计划");
  });
  pi.appendEntry("rspi-task", saved);
  return saved;
}

export function ensureTask(pi: EntryWriter, ctx: TaskContext, goal: string): TaskRecord {
  const task = currentTask(ctx);
  if (task?.status === "running") return task;
  if (process.env.RSPI_SUBAGENT === "1") throw new Error("子会话需要已存在的活动任务");
  return saveTask(pi, ctx, { taskId: taskId(), goal, status: "running" });
}
