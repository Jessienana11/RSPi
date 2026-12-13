import type { ChecklistState, ChecklistStep, SessionEntry } from "@rspi/protocol";
import { create } from "zustand";
import type { RestApi, TaskDetail, TaskSummary } from "@/protocol/rest";
import { currentRevision, reconcileRecord, reconcileRows, type ProjectRevision } from "./project-revision";

export interface ReportSummary { path: string; summary: string; artifacts?: string[]; }
export interface PlanStoreState {
  tasks: TaskSummary[]; activeTaskId: string | null;
  reportsByTaskId: Record<string, ReportSummary>;
  checklist: ChecklistState | null;
  dismissedPlanIds: Record<string, true>;
  hydrateTasks(tasks: readonly TaskSummary[], revision?: ProjectRevision): void;
  setTaskDetail(detail: TaskDetail, revision?: ProjectRevision): void;
  applyEntry(entry: SessionEntry, revision?: ProjectRevision): void;
  applyChecklist(state: ChecklistState | null): void;
  dismissProposedPlan(itemId: string): void;
  resetSessionPlan(): void;
  setActiveTask(taskId: string | null): void;
  reset(): void;
}

const CHECKLIST_STATUSES = new Set(["pending", "in_progress", "completed"]);
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const parseReport = (d: Record<string, unknown>): ReportSummary | undefined => typeof d.path !== "string" ? undefined : {
  path: d.path, summary: typeof d.summary === "string" ? d.summary : "",
  ...(Array.isArray(d.artifacts) ? { artifacts: d.artifacts.filter((p): p is string => typeof p === "string") } : {}),
};
const parseChecklist = (raw: unknown): ChecklistState | null => {
  if (!isObj(raw) || !Array.isArray(raw.plan)) return null;
  const plan = raw.plan
    .filter((item): item is ChecklistStep =>
      isObj(item) && typeof item.step === "string" && item.step.trim().length > 0 && typeof item.status === "string" && CHECKLIST_STATUSES.has(item.status),
    )
    .map((item) => ({ step: item.step, status: item.status }));
  const explanation = typeof raw.explanation === "string" && raw.explanation.trim() ? raw.explanation.trim() : undefined;
  return explanation ? { explanation, plan } : { plan };
};
const upsertTask = (tasks: TaskSummary[], next: TaskSummary, rev: ProjectRevision) => {
  const prev = tasks.find((t) => t.taskId === next.taskId);
  const acc = reconcileRecord(prev, next, rev);
  return !prev ? [acc, ...tasks] : acc === prev ? tasks : tasks.map((t) => (t === prev ? acc : t));
};

export const usePlanStore = create<PlanStoreState>((set) => ({
  tasks: [], activeTaskId: null, reportsByTaskId: {}, checklist: null, dismissedPlanIds: {},
  hydrateTasks: (tasks, rev) => set((s) => {
    const rows = reconcileRows(rev ? s.tasks : [], tasks, (t) => t.taskId, rev ?? currentRevision());
    return { tasks: rows, activeTaskId: rows.some((t) => t.taskId === s.activeTaskId) ? s.activeTaskId : (rows[0]?.taskId ?? null) };
  }),
  setTaskDetail: ({ taskId, goal, status, manifest }, rev = currentRevision()) => {
    const report = isObj(manifest) && isObj(manifest.report) ? parseReport(manifest.report) : undefined;
    set((s) => ({
      tasks: upsertTask(s.tasks, { taskId, goal, status }, rev),
      reportsByTaskId: report ? { ...s.reportsByTaskId, [taskId]: reconcileRecord(s.reportsByTaskId[taskId], report, rev) } : s.reportsByTaskId,
    }));
  },
  applyEntry: (entry, rev = currentRevision()) => {
    if (entry.type !== "custom" || !isObj(entry.data)) return;
    if (entry.customType === "rspi-checklist") {
      const parsed = parseChecklist(entry.data);
      if (parsed) set({ checklist: parsed });
      return;
    }
    if (typeof entry.data.taskId !== "string") return;
    const { taskId, goal, status } = entry.data;
    if (entry.customType === "rspi-report") {
      const report = parseReport(entry.data);
      if (report) set((s) => ({ reportsByTaskId: { ...s.reportsByTaskId, [taskId]: reconcileRecord(s.reportsByTaskId[taskId], report, rev) } }));
      return;
    }
    if (entry.customType !== "rspi-task" || typeof status !== "string") return;
    set((s) => ({
      activeTaskId: rev.order > 0 && status === "running" ? taskId : (s.activeTaskId ?? taskId),
      tasks: upsertTask(s.tasks, { taskId, goal: typeof goal === "string" ? goal : (s.tasks.find((t) => t.taskId === taskId)?.goal ?? taskId), status }, rev),
    }));
  },
  applyChecklist: (state) => {
    if (state === null) { set({ checklist: null }); return; }
    const parsed = parseChecklist(state);
    if (parsed) set({ checklist: parsed });
  },
  dismissProposedPlan: (itemId) => set((s) => ({ dismissedPlanIds: { ...s.dismissedPlanIds, [itemId]: true } })),
  resetSessionPlan: () => set({ checklist: null, dismissedPlanIds: {} }),
  setActiveTask: (activeTaskId) => set({ activeTaskId }),
  reset: () => set({ tasks: [], activeTaskId: null, reportsByTaskId: {}, checklist: null, dismissedPlanIds: {} }),
}));

export async function loadTaskDetail(api: Pick<RestApi, "getTask">, projectId: string, taskId: string, isCurrent: () => boolean) {
  const atReq = currentRevision();
  const detail = await api.getTask(projectId, taskId);
  if (isCurrent()) usePlanStore.getState().setTaskDetail(detail, atReq);
}
