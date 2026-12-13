import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEntry } from "@rspi/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as core from "./index.js";
import { closeLedgers, withTx } from "./db/index.js";
import { getProjectPaths, getTaskDir } from "./paths.js";
import {
  sessionCollaborationMode, sessionYolo, setSessionCollaborationMode, setSessionYolo,
} from "./policy.js";
import { activeTaskId, currentTask, ensureTask, readTask, saveTask, taskId } from "./task-store.js";
import { STATIC_TOOL_CATALOG } from "./tool-catalog.js";

let cwd: string;
beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), "rspi-core-")); });
afterEach(() => {
  vi.unstubAllEnvs();
  closeLedgers();
  rmSync(cwd, { recursive: true, force: true });
});

function makeSession() {
  const entries: SessionEntry[] = [];
  const appended: Array<{ type: string; data: unknown }> = [];
  const writer = {
    appendEntry: (type: string, data: unknown) => {
      appended.push({ type, data });
      entries.push({
        type: "custom", id: "e-" + entries.length, parentId: null,
        timestamp: new Date().toISOString(), customType: type, data,
      } as SessionEntry);
    },
  };
  const ctx = { cwd, sessionManager: { getBranch: () => entries } };
  return { entries, appended, writer, ctx };
}

describe("core policy collaboration mode & exports", () => {
  it("tracks session collaborationMode independently from yolo and forces subagents to default", () => {
    const s1 = {}, s2 = {};
    expect(sessionCollaborationMode(s1)).toBe("default");
    expect(sessionYolo(s1)).toBe(false);

    setSessionCollaborationMode(s1, "plan");
    setSessionYolo(s1, true);
    expect(sessionCollaborationMode(s1)).toBe("plan");
    expect(sessionYolo(s1)).toBe(true);
    expect(sessionCollaborationMode(s2)).toBe("default");

    vi.stubEnv("RSPI_SUBAGENT", "1");
    expect(sessionCollaborationMode(s1)).toBe("default");
    expect(sessionYolo(s1)).toBe(false);

    vi.unstubAllEnvs();
    setSessionCollaborationMode(s1, "default");
    expect(sessionCollaborationMode(s1)).toBe("default");
    expect(sessionYolo(s1)).toBe(true);
  });

  it("removes legacy plan helpers and updates STATIC_TOOL_CATALOG workflow/pattern entries", () => {
    expect("depsSatisfied" in core).toBe(false);
    expect("setSessionPlanningReadOnly" in core).toBe(false);
    expect("sessionPlanningReadOnly" in core).toBe(false);
    expect("planningAllowsTool" in core).toBe(false);

    const patterns = STATIC_TOOL_CATALOG.filter((e) => e.group === "pattern").map((e) => e.id);
    const workflow = STATIC_TOOL_CATALOG.filter((e) => e.group === "workflow");
    expect(patterns).not.toContain("plan_*");
    expect(workflow.map((e) => e.id)).toEqual([
      "update_plan", "request_user_input", "dispatch", "memory_view", "memory_search", "memory_write", "report_write",
    ]);
    expect(workflow.find((e) => e.id === "update_plan")?.label).toBe("更新执行清单");
    expect(workflow.find((e) => e.id === "request_user_input")?.label).toBe("向用户澄清需求");
  });
});

describe("task-store lightweight container", () => {
  it("creates, reuses, updates, and reads tasks without plan.json or rspi-plan", () => {
    const { appended, writer, ctx } = makeSession();
    expect(taskId()).toMatch(/^t-[0-9a-f-]{12}$/);
    expect(activeTaskId(ctx)).toBeUndefined();
    expect(currentTask(ctx)).toBeUndefined();
    expect(readTask(cwd, "t-missing")).toBeUndefined();

    const created = ensureTask(writer, ctx, "计算 NDVI");
    expect(created).toEqual({ taskId: expect.stringMatching(/^t-/), goal: "计算 NDVI", status: "running" });
    expect(existsSync(getTaskDir(cwd, created.taskId))).toBe(true);
    expect(existsSync(join(getTaskDir(cwd, created.taskId), "plan.json"))).toBe(false);
    expect(appended).toEqual([{ type: "rspi-task", data: created }]);
    expect(activeTaskId(ctx)).toBe(created.taskId);
    expect(currentTask(ctx)).toEqual(created);

    // Reuses running task without appending duplicate entries
    const reused = ensureTask(writer, ctx, "另一目标");
    expect(reused).toEqual(created);
    expect(appended).toHaveLength(1);

    // Transitions to done, then ensureTask starts a fresh task
    const finished = saveTask(writer, ctx, { ...created, status: "done" });
    expect(finished).toEqual({ taskId: created.taskId, goal: "计算 NDVI", status: "done" });
    expect(readTask(cwd, created.taskId)).toEqual(finished);
    expect(activeTaskId(ctx)).toBeUndefined();
    expect(appended).toHaveLength(2);

    const next = ensureTask(writer, ctx, "水体提取");
    expect(next.taskId).not.toBe(created.taskId);
    expect(next.status).toBe("running");
    expect(activeTaskId(ctx)).toBe(next.taskId);
    expect(appended.every((e) => e.type === "rspi-task")).toBe(true);
  });

  it("enforces subagent read-only task access and preserves legacy task statuses", () => {
    const { writer, ctx } = makeSession();
    const running = saveTask(writer, ctx, { taskId: "t-run", goal: "并行分析", status: "running" });
    saveTask(writer, ctx, { taskId: "t-done", goal: "已完成", status: "done" });

    // Legacy statuses in existing SQLite DB remain readable
    withTx(getProjectPaths(cwd).dbPath, (_, s) => {
      s("INSERT INTO tasks(task_id,goal,status,plan_json) VALUES('t-legacy-cancel','old cancel','cancelled','{}')").run();
      s("INSERT INTO tasks(task_id,goal,status,plan_json) VALUES('t-legacy-draft','old draft','draft','{}')").run();
    });
    expect(readTask(cwd, "t-legacy-cancel")).toMatchObject({ status: "cancelled", legacy: true });
    expect(readTask(cwd, "t-legacy-draft")).toMatchObject({ status: "draft", legacy: true });
    expect(() => saveTask(writer, ctx, { taskId: "t-legacy-draft", goal: "覆盖", status: "done" })).toThrow(/历史/);

    vi.stubEnv("RSPI_SUBAGENT", "1");
    vi.stubEnv("RSPI_TASK_ID", running.taskId);
    expect(activeTaskId(ctx)).toBe(running.taskId);
    expect(ensureTask(writer, ctx, "子任务")).toEqual(running);
    expect(() => saveTask(writer, ctx, { ...running, status: "done" })).toThrow(/父会话/);

    vi.stubEnv("RSPI_TASK_ID", "t-done");
    expect(() => ensureTask(writer, ctx, "子任务")).toThrow(/活动任务/);
    vi.stubEnv("RSPI_TASK_ID", "");
    expect(() => ensureTask(writer, ctx, "子任务")).toThrow(/活动任务/);
  });
});
