import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { sessionCollaborationMode } from "@rspi/core";
import type { ChecklistState, UserInputQuestion, UserInputResponsePayload } from "@rspi/protocol";
import { afterEach, describe, expect, test, vi } from "vitest";
import { extensionHarness, makeTempDirs } from "../../../cli/src/__fixtures__/extension-harness.js";
import plan, {
  extractProposedPlan,
  normalizeQuestions,
  USER_INPUT_DIALOG_TITLE,
  USER_INPUT_OTHER_OPTION,
} from "./index.js";

const tmp = makeTempDirs();
afterEach(() => {
  vi.unstubAllEnvs();
  tmp.clean();
});

function setup(mode: "rpc" | "tui" = "rpc") {
  const h = extensionHarness(plan, tmp.create("rspi-plan-"));
  const select = vi.fn<(title: string, choices: string[], opts?: unknown) => Promise<string | undefined>>(async () => "继续修改");
  const input = vi.fn<(title: string, placeholder?: string, opts?: unknown) => Promise<string | undefined>>();
  const editor = vi.fn<(title: string, prefill?: string, opts?: unknown) => Promise<string | undefined>>();
  const rawUi = h.ui as Record<string, unknown>;
  rawUi.select = select;
  rawUi.input = input;
  rawUi.editor = editor;
  (h.ctx as { mode: "rpc" | "tui" }).mode = mode;
  return { ...h, ui: { ...h.ui, select, input, editor } };
}

function pushMessage(entries: SessionEntry[], id: string, role: "user" | "assistant", text: string, stopReason?: string) {
  entries.push({
    id,
    parentId: entries.at(-1)?.id ?? null,
    timestamp: new Date().toISOString(),
    type: "message",
    message: {
      role,
      content: [{ type: "text", text }],
      ...(stopReason ? { stopReason } : {}),
    },
  } as unknown as SessionEntry);
}

const sampleQuestions: UserInputQuestion[] = [
  {
    id: "index_method",
    header: "植被指数",
    question: "优先采用哪种植被指数评估长势？",
    options: [
      { label: "NDVI (Recommended)", description: "通用归一化植被指数，计算稳健" },
      { label: "EVI", description: "高生物量区抗饱和，适合密集林地" },
    ],
  },
  {
    id: "cloud_mask",
    header: "云掩膜",
    question: "是否启用 QA 波段自动云掩膜？",
    options: [
      { label: "启用 (Recommended)", description: "按 QA 位掩膜过滤云与云影" },
      { label: "跳过", description: "保留全部像元并记录云量局限" },
    ],
  },
];

describe("extractProposedPlan", () => {
  test("extracts standalone tagged block with whitespace tolerance and CRLF", () => {
    const raw = "前置说明\r\n  <proposed_plan>  \r\n# 方案标题\r\n\r\n1. 步骤一\r\n  </proposed_plan>  \r\n尾注";
    expect(extractProposedPlan(raw)).toBe("# 方案标题\n\n1. 步骤一");
  });

  test("ignores code fences outside and inside proposed_plan blocks", () => {
    const fencedOnly = [
      "示例格式：",
      "```markdown",
      "<proposed_plan>",
      "假方案",
      "</proposed_plan>",
      "```",
    ].join("\n");
    expect(extractProposedPlan(fencedOnly)).toBeUndefined();

    const mixed = [
      "~~~md",
      "<proposed_plan>",
      "被波浪围栏包裹",
      "</proposed_plan>",
      "~~~",
      "<proposed_plan>",
      "# 正式方案",
      "```bash",
      "echo '</proposed_plan>'",
      "</proposed_plan>",
      "```",
      "收尾核验",
      "</proposed_plan>",
    ].join("\n");
    expect(extractProposedPlan(mixed)).toBe([
      "# 正式方案",
      "```bash",
      "echo '</proposed_plan>'",
      "</proposed_plan>",
      "```",
      "收尾核验",
    ].join("\n"));
  });

  test("returns last non-empty block and ignores inline/unclosed/empty tags", () => {
    expect(extractProposedPlan("inline <proposed_plan>x</proposed_plan>")).toBeUndefined();
    expect(extractProposedPlan("<proposed_plan>\n   \n</proposed_plan>")).toBeUndefined();
    expect(extractProposedPlan("<proposed_plan>\n未闭合方案")).toBeUndefined();

    const multi = [
      "```inline``` 正常行",
      "<proposed_plan>",
      "第一版",
      "</proposed_plan>",
      "修订：",
      "<proposed_plan>",
      "第二版",
      "</proposed_plan>",
      "<proposed_plan>",
      "   ",
      "</proposed_plan>",
    ].join("\n");
    expect(extractProposedPlan(multi)).toBe("第二版");
  });
});

describe("plan extension lifecycle, /plan command, and subagent guard", () => {
  test("disables extension completely in subagent processes", async () => {
    vi.stubEnv("RSPI_SUBAGENT", "1");
    const h = setup();
    expect(h.commands.has("plan")).toBe(false);
    expect(h.tools.has("update_plan")).toBe(false);
    expect(h.tools.has("request_user_input")).toBe(false);
    const sections: Record<string, string> = {};
    await h.emit("before_agent_start", { systemPromptOptions: { sections } });
    expect(sections.rspi_collaboration_mode).toBeUndefined();
  });

  test("toggles /plan modes, persists rspi-mode, dispatches prompts, and restores on session_start", async () => {
    const h = setup();
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("default");

    await h.command("plan");
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("plan");
    expect(h.entries.at(-1)).toMatchObject({ customType: "rspi-mode", data: { mode: "plan" } });
    expect(h.ui.setStatus).toHaveBeenLastCalledWith("rspi-mode", "规划模式");
    expect(h.ui.notify).toHaveBeenCalledTimes(1);

    // Idempotent /plan on & /plan plan do not emit duplicate entries or notifications
    h.ui.notify.mockClear();
    const countBefore = h.entries.length;
    await h.command("plan", "on");
    await h.command("plan", "plan");
    expect(h.entries.length).toBe(countBefore);
    expect(h.ui.notify).not.toHaveBeenCalled();

    // /plan off & /plan default switch back to default
    await h.command("plan", "off");
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("default");
    expect(h.entries.at(-1)).toMatchObject({ customType: "rspi-mode", data: { mode: "default" } });
    expect(h.ui.setStatus).toHaveBeenLastCalledWith("rspi-mode", undefined);
    expect(h.ui.notify).toHaveBeenCalledTimes(1);

    h.ui.notify.mockClear();
    await h.command("plan", "default");
    expect(h.ui.notify).not.toHaveBeenCalled();

    // /plan <prompt> enters plan mode and dispatches prompt respecting isIdle()
    await h.command("plan", "制定湿地变化检测方案");
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("plan");
    expect(h.sendUserMessage).toHaveBeenLastCalledWith("制定湿地变化检测方案");

    // session_start restores persisted mode from branch entries (ignoring invalid entries)
    h.entries.push({
      id: "bad-mode",
      parentId: h.entries.at(-1)?.id ?? null,
      timestamp: new Date().toISOString(),
      type: "custom",
      customType: "rspi-mode",
      data: { mode: "unknown" },
    } as SessionEntry);
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("plan");
    expect(h.ui.setStatus).toHaveBeenLastCalledWith("rspi-mode", "规划模式");

    h.entries.push({
      id: "reset-mode",
      parentId: h.entries.at(-1)?.id ?? null,
      timestamp: new Date().toISOString(),
      type: "custom",
      customType: "rspi-mode",
      data: { mode: "default" },
    } as SessionEntry);
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("default");
    expect(h.ui.setStatus).toHaveBeenLastCalledWith("rspi-mode", undefined);
  });

  test.each(["on", "规划湿地分析"])("waits for the current run before /plan %s", async (args) => {
    const h = setup();
    let finish!: () => void;
    const idle = new Promise<void>((resolve) => { finish = resolve; });
    Object.assign(h.ctx, { isIdle: () => false, waitForIdle: () => idle });
    const pending = h.command("plan", args);
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("default");
    expect(h.entries).toHaveLength(0);
    expect(h.sendUserMessage).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("plan");
    if (args === "on") expect(h.sendUserMessage).not.toHaveBeenCalled();
    else expect(h.sendUserMessage).toHaveBeenCalledWith(args);
  });

  test("injects mode-specific instructions in before_agent_start", async () => {
    const h = setup();
    const defaultSections: Record<string, string> = {};
    await h.emit("before_agent_start", { systemPromptOptions: { sections: defaultSections } });
    expect(defaultSections.rspi_collaboration_mode).toContain("Default");
    expect(defaultSections.rspi_collaboration_mode).toContain("update_plan");

    await h.command("plan", "on");
    const planSections: Record<string, string> = {};
    await h.emit("before_agent_start", { systemPromptOptions: { sections: planSections } });
    expect(planSections.rspi_collaboration_mode).toContain("Plan Mode");
    expect(planSections.rspi_collaboration_mode).toContain("request_user_input");
    expect(planSections.rspi_collaboration_mode).toContain("<proposed_plan>");
    expect(planSections.rspi_collaboration_mode).toContain("update_plan");
  });
});

describe("tool gating, update_plan checklist, and JSON Schema audit", () => {
  test("hard-gates update_plan in plan mode and request_user_input in default mode without blocking normal tools", async () => {
    const h = setup();
    const call = (toolName: string) => h.emit("tool_call", { type: "tool_call", toolCallId: "tc1", toolName, input: {} });

    // Default mode: block request_user_input, allow update_plan
    await expect(call("request_user_input")).resolves.toMatchObject({ block: true });
    await expect(call("update_plan")).resolves.toBeUndefined();
    await expect(h.run("request_user_input", { questions: sampleQuestions })).rejects.toThrow(/规划模式/);

    // Plan mode: block update_plan, allow request_user_input and normal write tools (soft-constrained by prompt)
    await h.command("plan", "on");
    await expect(call("update_plan")).resolves.toMatchObject({ block: true });
    await expect(call("request_user_input")).resolves.toBeUndefined();
    await expect(call("write")).resolves.toBeUndefined();
    await expect(call("geo_index")).resolves.toBeUndefined();
    await expect(h.run("update_plan", { plan: [{ step: "步骤一", status: "in_progress" }] })).rejects.toThrow(/规划模式/);
  });

  test("update_plan overwrites flat checklist without state-machine validation in default mode", async () => {
    const h = setup();
    const first: ChecklistState = {
      explanation: "开始执行遥感分析",
      plan: [
        { step: "勘查影像元数据", status: "completed" },
        { step: "计算 NDVI 与统计", status: "in_progress" },
        { step: "视觉核验并输出报告", status: "pending" },
      ],
    };
    const res1 = await h.run("update_plan", first);
    expect(res1.content).toEqual([{ type: "text", text: "Plan updated" }]);
    expect(res1.details).toEqual(first);
    expect(h.entries.at(-1)).toMatchObject({ customType: "rspi-checklist", data: first });

    // Zero state-machine validation: backward transitions, multiple in_progress, or empty plan are all permitted
    const second: ChecklistState = {
      plan: [
        { step: "回退步骤", status: "pending" },
        { step: "并行项 A", status: "in_progress" },
        { step: "并行项 B", status: "in_progress" },
      ],
    };
    await expect(h.run("update_plan", second)).resolves.toMatchObject({ details: second });
    await expect(h.run("update_plan", { plan: [] })).resolves.toMatchObject({ details: { plan: [] } });
  });

  test("exposes cross-provider compliant JSON Schemas for update_plan and request_user_input", () => {
    const h = setup();
    expect([...h.toolSchemas.keys()].sort()).toEqual(["request_user_input", "update_plan"]);
    const issues: string[] = [];
    function visit(node: unknown, path: string) {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return void node.forEach((item, i) => visit(item, `${path}[${i}]`));
      const obj = node as Record<string, unknown>;
      if (Array.isArray(obj.items)) issues.push(`${path}.items tuple`);
      if (Array.isArray(obj.enum) && typeof obj.type !== "string") issues.push(`${path}.enum untyped`);
      if (obj.const !== undefined && typeof obj.type !== "string") issues.push(`${path}.const untyped`);
      if (Array.isArray(obj.anyOf)) issues.push(`${path}.anyOf present`);
      for (const [k, v] of Object.entries(obj)) visit(v, `${path}.${k}`);
    }
    for (const [name, schema] of h.toolSchemas) {
      expect((schema as { type?: unknown }).type, name).toBe("object");
      visit(schema, name);
    }
    expect(issues).toEqual([]);
  });
});

describe("request_user_input normalization, RPC path, and TUI path", () => {
  test("validates question count, unique IDs, option count/uniqueness, and forces isOther: true", () => {
    expect(() => normalizeQuestions([])).toThrow(/1 至 3/);
    expect(() => normalizeQuestions([sampleQuestions[0], sampleQuestions[1], { ...sampleQuestions[0], id: "q3" }, { ...sampleQuestions[0], id: "q4" }])).toThrow(/1 至 3/);
    expect(() => normalizeQuestions([sampleQuestions[0], { ...sampleQuestions[1], id: sampleQuestions[0].id }])).toThrow(/重复/);
    expect(() => normalizeQuestions([{ ...sampleQuestions[0], options: [sampleQuestions[0].options[0]] }])).toThrow(/2 至 4/);
    expect(() => normalizeQuestions([{
      ...sampleQuestions[0],
      options: [
        { label: "NDVI", description: "a" },
        { label: "ndvi", description: "b" },
      ],
    }])).toThrow(/重复选项/);

    const normalized = normalizeQuestions([{ ...sampleQuestions[0], isOther: false }]);
    expect(normalized).toEqual([{ ...sampleQuestions[0], isOther: true }]);
  });

  test("handles RPC mode editor payload, validation, and cancellation", async () => {
    const h = setup("rpc");
    await h.command("plan", "on");

    const responsePayload: UserInputResponsePayload = {
      answers: {
        index_method: { answers: ["NDVI (Recommended)"] },
        cloud_mask: { answers: ["启用 (Recommended)"] },
      },
    };
    h.ui.editor.mockResolvedValueOnce(JSON.stringify(responsePayload));

    const result = await h.run("request_user_input", { questions: sampleQuestions });
    expect(result.details).toEqual(responsePayload);
    expect(h.ui.editor).toHaveBeenCalledWith(
      USER_INPUT_DIALOG_TITLE,
      JSON.stringify({
        kind: "rspi-user-input",
        questions: sampleQuestions.map((q) => ({ ...q, isOther: true })),
      }),
      { signal: undefined, blockedKind: "question" },
    );

    // Cancellation
    h.ui.editor.mockResolvedValueOnce(undefined);
    await expect(h.run("request_user_input", { questions: sampleQuestions })).rejects.toThrow("用户已取消回答");

    // Invalid JSON / missing answers
    h.ui.editor.mockResolvedValueOnce("not-json");
    await expect(h.run("request_user_input", { questions: sampleQuestions })).rejects.toThrow(/JSON/);

    h.ui.editor.mockResolvedValueOnce(JSON.stringify({ answers: { index_method: { answers: ["NDVI"] } } }));
    await expect(h.run("request_user_input", { questions: sampleQuestions })).rejects.toThrow(/cloud_mask/);

    // No UI available
    (h.ctx as { hasUI: boolean }).hasUI = false;
    await expect(h.run("request_user_input", { questions: sampleQuestions })).rejects.toThrow(/不支持交互/);
  });

  test("handles TUI mode select + custom Other input and cancellation", async () => {
    const h = setup("tui");
    await h.command("plan", "on");

    h.ui.select
      .mockImplementationOnce(async (_title: string, choices: string[]) => {
        expect(choices.at(-1)).toBe(USER_INPUT_OTHER_OPTION);
        return choices[0];
      })
      .mockResolvedValueOnce(USER_INPUT_OTHER_OPTION);
    h.ui.input.mockResolvedValueOnce("仅掩膜卷云与厚云");

    const result = await h.run("request_user_input", { questions: sampleQuestions });
    expect(result.details).toEqual({
      answers: {
        index_method: { answers: ["NDVI (Recommended)"] },
        cloud_mask: { answers: ["仅掩膜卷云与厚云"] },
      },
    });
    expect(h.ui.select).toHaveBeenCalledTimes(2);
    expect(h.ui.input).toHaveBeenCalledTimes(1);

    // Cancel during select
    h.ui.select.mockResolvedValueOnce(undefined);
    await expect(h.run("request_user_input", { questions: [sampleQuestions[0]] })).rejects.toThrow("用户已取消回答");

    // Cancel during custom input
    h.ui.select.mockResolvedValueOnce(USER_INPUT_OTHER_OPTION);
    h.ui.input.mockResolvedValueOnce(undefined);
    await expect(h.run("request_user_input", { questions: [sampleQuestions[0]] })).rejects.toThrow("用户已取消回答");
  });
});

describe("agent_settled proposed plan persistence and confirmation", () => {
  test("records rspi-proposed-plan without blocking in RPC mode and skips duplicates/aborted/stale turns", async () => {
    const h = setup("rpc");
    await h.command("plan", "on");

    pushMessage(h.entries, "u1", "user", "规划 NDVI 分析");
    pushMessage(h.entries, "a1", "assistant", "说明\n<proposed_plan>\n# NDVI 分析方案\n1. 勘查波段\n</proposed_plan>");

    // Aborted turn does not emit entry
    await h.emit("agent_settled", { type: "agent_settled", aborted: true });
    expect(h.entries.filter((e) => e.type === "custom" && e.customType === "rspi-proposed-plan")).toHaveLength(0);

    // Normal settle emits entry without calling ui.select
    await h.emit("agent_settled", { type: "agent_settled", aborted: false });
    const planEntries = h.entries.filter((e) => e.type === "custom" && e.customType === "rspi-proposed-plan");
    expect(planEntries).toHaveLength(1);
    expect(planEntries[0]).toMatchObject({
      customType: "rspi-proposed-plan",
      data: { text: "# NDVI 分析方案\n1. 勘查波段", messageEntryId: "a1" },
    });
    expect(h.ui.select).not.toHaveBeenCalled();

    // Repeated settle for same messageEntryId is deduplicated
    await h.emit("agent_settled", { type: "agent_settled", aborted: false });
    expect(h.entries.filter((e) => e.type === "custom" && e.customType === "rspi-proposed-plan")).toHaveLength(1);

    // New user turn with no assistant message yet does not re-emit prior plan
    pushMessage(h.entries, "u2", "user", "补充问题");
    await h.emit("agent_settled", { type: "agent_settled", aborted: false });
    expect(h.entries.filter((e) => e.type === "custom" && e.customType === "rspi-proposed-plan")).toHaveLength(1);

    // Error assistant turn is ignored
    pushMessage(h.entries, "a2", "assistant", "<proposed_plan>\n失败方案\n</proposed_plan>", "error");
    await h.emit("agent_settled", { type: "agent_settled", aborted: false });
    expect(h.entries.filter((e) => e.type === "custom" && e.customType === "rspi-proposed-plan")).toHaveLength(1);
  });

  test("prompts for confirmation in TUI mode and switches to default on approval", async () => {
    const h = setup("tui");
    await h.command("plan", "on");

    // Continue modifying keeps plan mode
    pushMessage(h.entries, "u1", "user", "制定方案");
    pushMessage(h.entries, "a1", "assistant", "<proposed_plan>\n# 方案 v1\n</proposed_plan>");
    h.ui.select.mockResolvedValueOnce("继续修改");
    await h.emit("agent_settled", { type: "agent_settled", aborted: false });
    expect(h.ui.select).toHaveBeenCalledWith("实施该方案？", ["批准并实施", "继续修改"]);
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("plan");
    expect(h.sendUserMessage).not.toHaveBeenCalled();

    // Approve switches to default, persists rspi-mode, and sends implementation prompt
    pushMessage(h.entries, "u2", "user", "加上精度验证");
    pushMessage(h.entries, "a2", "assistant", "<proposed_plan>\n# 方案 v2\n</proposed_plan>");
    h.ui.select.mockResolvedValueOnce("批准并实施");
    await h.emit("agent_settled", { type: "agent_settled", aborted: false });
    expect(sessionCollaborationMode(h.ctx.sessionManager)).toBe("default");
    expect(h.entries.at(-1)).toMatchObject({ customType: "rspi-mode", data: { mode: "default" } });
    expect(h.ui.setStatus).toHaveBeenLastCalledWith("rspi-mode", undefined);
    expect(h.sendUserMessage).toHaveBeenCalledWith("请按上述方案开始实施。");
  });
});
