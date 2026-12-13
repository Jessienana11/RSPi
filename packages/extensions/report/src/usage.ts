import type { SessionEntry, TaskRecord } from "@rspi/protocol";

export function mainUsage(entries: readonly SessionEntry[], taskId: string) {
  let task: string | undefined, terminal = false, tokens = 0;
  const pending: Array<{ tokens: number; model: string }> = [], models = new Set<string>();
  const add = (t: { tokens: number; model: string }) => { models.add(t.model); tokens += t.tokens; };
  for (const e of entries) {
    if (e.type === "message") {
      const m = e.message;
      if (m.role === "user" && (terminal || !task)) { task = undefined; terminal = false; pending.length = 0; }
      if (m.role === "assistant" && m.usage) {
        const turn = { model: `${m.provider}/${m.model}`, tokens: m.usage.totalTokens };
        if (!task) pending.push(turn);
        else if (task === taskId) add(turn);
      }
      continue;
    }
    if (e.type !== "custom" || e.customType !== "rspi-task") continue;
    const d = e.data as Partial<TaskRecord> | undefined;
    if (!d?.taskId) continue;
    if (task !== d.taskId) {
      task = d.taskId;
      terminal = false;
      if (task === taskId) pending.forEach(add);
      pending.length = 0;
    }
    if (d.status) terminal = d.status === "done" || d.status === "failed" || (d.status as string) === "cancelled";
  }
  return { tokens, models: [...models] };
}
