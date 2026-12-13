import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { findLastCustomEntry, sessionCollaborationMode, setSessionCollaborationMode, stringEnum, toolJson } from "@rspi/core";
import type { ChecklistState, CollaborationMode, ProposedPlanRecord } from "@rspi/protocol";
import { Type } from "typebox";
import { defaultModeInstructions, planModeInstructions } from "./prompts.js";
import { extractProposedPlan } from "./proposed-plan.js";
import { askUserInput, normalizeQuestions, USER_INPUT_DIALOG_TITLE, USER_INPUT_OTHER_OPTION } from "./user-input.js";

export {
  askUserInput,
  defaultModeInstructions,
  extractProposedPlan,
  normalizeQuestions,
  planModeInstructions,
  USER_INPUT_DIALOG_TITLE,
  USER_INPUT_OTHER_OPTION,
};

const MODE_STATUS_KEY = "rspi-mode";
const PLAN_STATUS_LABEL = "规划模式";
const IMPLEMENT_PROMPT = "请按上述方案开始实施。";

const stepStatusSchema = stringEnum(["pending", "in_progress", "completed"] as const);
const checklistStepSchema = Type.Object({
  step: Type.String({ minLength: 1, description: "简短明确的执行步骤说明" }),
  status: stepStatusSchema,
});
const updatePlanSchema = Type.Object({
  explanation: Type.Optional(Type.String({ description: "本次清单更新的简要说明（可选）" })),
  plan: Type.Array(checklistStepSchema, {
    description: "完整扁平步骤清单（全量覆写，同一时刻至多一项 in_progress）",
  }),
});

const userInputOptionSchema = Type.Object({
  label: Type.String({ minLength: 1, description: "简短互斥的选项标签（推荐项放首位并加 (Recommended)）" }),
  description: Type.String({ minLength: 1, description: "简述该选项的含义或权衡" }),
});
const userInputQuestionSchema = Type.Object({
  id: Type.String({ minLength: 1, description: "问题唯一标识（如 snake_case）" }),
  header: Type.String({ minLength: 1, description: "简短标题（用于卡片页签展示）" }),
  question: Type.String({ minLength: 1, description: "面向用户的单句澄清问题" }),
  options: Type.Array(userInputOptionSchema, {
    minItems: 2,
    maxItems: 4,
    description: "2 至 4 个互斥选项（无需自带 Other，界面会自动提供自定义输入）",
  }),
});
const requestUserInputSchema = Type.Object({
  questions: Type.Array(userInputQuestionSchema, {
    minItems: 1,
    maxItems: 3,
    description: "需要用户澄清的 1 至 3 个关键问题",
  }),
});

function isCollaborationMode(value: unknown): value is CollaborationMode {
  return value === "default" || value === "plan";
}

function getBranchEntries(ctx: ExtensionContext): readonly SessionEntry[] {
  return ctx.sessionManager.getBranch?.() ?? ctx.sessionManager.getEntries?.() ?? [];
}

function restoreMode(ctx: ExtensionContext): CollaborationMode {
  const entries = getBranchEntries(ctx);
  const hit = findLastCustomEntry<{ mode?: unknown }>(entries, "rspi-mode", (d) => isCollaborationMode(d?.mode));
  return hit && isCollaborationMode(hit.data.mode) ? hit.data.mode : "default";
}

function lastTurnAssistant(entries: readonly SessionEntry[]) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type !== "message") continue;
    if (entry.message.role === "user") return undefined;
    if (entry.message.role === "assistant") return { id: entry.id, message: entry.message };
  }
  return undefined;
}

function assistantText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: "text"; text: string } =>
      Boolean(block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string"))
    .map((block) => block.text)
    .join("\n");
}

export default function planExtension(pi: ExtensionAPI) {
  if (process.env.RSPI_SUBAGENT === "1") return;

  function applyMode(ctx: ExtensionContext, next: CollaborationMode, notify: boolean): boolean {
    const prev = sessionCollaborationMode(ctx.sessionManager);
    const changed = prev !== next;
    setSessionCollaborationMode(ctx.sessionManager, next);
    ctx.ui.setStatus(MODE_STATUS_KEY, next === "plan" ? PLAN_STATUS_LABEL : undefined);
    if (changed) {
      pi.appendEntry("rspi-mode", { mode: next });
      if (notify) ctx.ui.notify(next === "plan" ? "已进入规划模式" : "已切换为默认执行模式", "info");
    }
    return changed;
  }

  pi.on("session_start", (_ev, ctx) => {
    const mode = restoreMode(ctx);
    setSessionCollaborationMode(ctx.sessionManager, mode);
    ctx.ui.setStatus(MODE_STATUS_KEY, mode === "plan" ? PLAN_STATUS_LABEL : undefined);
  });

  pi.on("before_agent_start", (ev, ctx) => {
    const mode = sessionCollaborationMode(ctx.sessionManager);
    ev.systemPromptOptions.sections.rspi_collaboration_mode =
      mode === "plan" ? planModeInstructions() : defaultModeInstructions();
  });

  pi.on("tool_call", (ev, ctx) => {
    const mode = sessionCollaborationMode(ctx.sessionManager);
    if (mode === "plan" && ev.toolName === "update_plan") {
      return { block: true, reason: "update_plan 是执行期进度清单工具，不能在规划模式下调用" };
    }
    if (mode !== "plan" && ev.toolName === "request_user_input") {
      return { block: true, reason: "request_user_input 仅可在规划模式下调用" };
    }
    return undefined;
  });

  pi.on("agent_settled", async (ev, ctx) => {
    if (ev.aborted || sessionCollaborationMode(ctx.sessionManager) !== "plan") return;
    const entries = getBranchEntries(ctx);
    const assistant = lastTurnAssistant(entries);
    if (!assistant) return;
    const stopReason = (assistant.message as { stopReason?: unknown }).stopReason;
    if (stopReason === "error" || stopReason === "aborted") return;

    const text = extractProposedPlan(assistantText(assistant.message.content));
    if (!text) return;

    const messageEntryId = assistant.id;
    if (messageEntryId && findLastCustomEntry<ProposedPlanRecord>(entries, "rspi-proposed-plan", (d) => d?.messageEntryId === messageEntryId)) {
      return;
    }

    const record: ProposedPlanRecord = messageEntryId ? { text, messageEntryId } : { text };
    pi.appendEntry("rspi-proposed-plan", record);

    if (ctx.mode === "tui" && ctx.hasUI) {
      const choice = await ctx.ui.select("实施该方案？", ["批准并实施", "继续修改"]);
      if (choice === "批准并实施") {
        applyMode(ctx, "default", true);
        pi.sendUserMessage(IMPLEMENT_PROMPT);
      }
    }
  });

  pi.registerCommand("plan", {
    description: "切换规划模式（default / plan），或附带任务内容直接进入规划模式",
    handler: async (args, ctx) => {
      if (!ctx.isIdle()) {
        if (ctx.hasUI) ctx.ui.notify("当前运行结束后将处理规划请求", "info");
        await ctx.waitForIdle();
      }
      const trimmed = args.trim();
      const norm = trimmed.toLowerCase();
      const prev = sessionCollaborationMode(ctx.sessionManager);
      const next: CollaborationMode = !trimmed
        ? (prev === "plan" ? "default" : "plan")
        : norm === "off" || norm === "default"
          ? "default"
          : "plan";

      applyMode(ctx, next, true);

      if (trimmed && norm !== "on" && norm !== "plan" && norm !== "off" && norm !== "default") {
        pi.sendUserMessage(trimmed);
      }
    },
  });

  pi.registerTool({
    name: "update_plan",
    label: "更新执行清单",
    description: "Update the flat execution checklist in Default mode (full replacement; keep at most one step in_progress). Unavailable in Plan Mode.",
    parameters: updatePlanSchema,
    executionMode: "sequential",
    async execute(_id, args, _signal, _onUpdate, ctx) {
      if (sessionCollaborationMode(ctx.sessionManager) === "plan") {
        throw new Error("update_plan 是执行期进度清单工具，不能在规划模式下调用");
      }
      const state: ChecklistState = {
        ...(args.explanation !== undefined ? { explanation: args.explanation } : {}),
        plan: args.plan.map((item) => ({ step: item.step, status: item.status })),
      };
      pi.appendEntry("rspi-checklist", state);
      return toolJson(state, "Plan updated");
    },
  });

  pi.registerTool({
    name: "request_user_input",
    label: "向用户澄清需求",
    description: "Ask the user 1-3 concise clarification questions with 2-4 mutually exclusive options during Plan Mode. Unavailable outside Plan Mode.",
    parameters: requestUserInputSchema,
    executionMode: "sequential",
    async execute(_id, args, signal, _onUpdate, ctx) {
      if (process.env.RSPI_SUBAGENT === "1" || sessionCollaborationMode(ctx.sessionManager) !== "plan") {
        throw new Error("request_user_input 仅可在规划模式下调用");
      }
      if (!ctx.hasUI) {
        throw new Error("当前会话不支持交互式提问");
      }
      const response = await askUserInput(ctx, args.questions, signal);
      return toolJson(response);
    },
  });
}
