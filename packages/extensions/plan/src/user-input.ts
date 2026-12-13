import type { ExtensionContext, ExtensionUIDialogOptions } from "@earendil-works/pi-coding-agent";
import type { UserInputOption, UserInputQuestion, UserInputRequestPayload, UserInputResponsePayload } from "@rspi/protocol";

export const USER_INPUT_DIALOG_TITLE = "需要确认方案细节";
export const USER_INPUT_OTHER_OPTION = "其他（自定义输入）";

type EditorWithOptions = (
  title: string,
  prefill?: string,
  opts?: ExtensionUIDialogOptions,
) => Promise<string | undefined>;

export function normalizeQuestions(raw: readonly UserInputQuestion[]): UserInputQuestion[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 3) {
    throw new Error("request_user_input 每次需包含 1 至 3 个问题");
  }
  const seenIds = new Set<string>();
  return raw.map((q, index) => {
    const id = typeof q?.id === "string" ? q.id.trim() : "";
    const header = typeof q?.header === "string" ? q.header.trim() : "";
    const question = typeof q?.question === "string" ? q.question.trim() : "";
    if (!id) throw new Error(`第 ${index + 1} 个问题缺少有效 id`);
    if (seenIds.has(id)) throw new Error(`问题 ID 重复：${id}`);
    seenIds.add(id);
    if (!header) throw new Error(`问题 ${id} 缺少有效 header`);
    if (!question) throw new Error(`问题 ${id} 缺少有效 question`);

    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4) {
      throw new Error(`问题 ${id} 需提供 2 至 4 个互斥选项`);
    }
    const seenLabels = new Set<string>();
    const options = q.options.map((opt: UserInputOption, optIdx: number) => {
      const label = typeof opt?.label === "string" ? opt.label.trim() : "";
      const description = typeof opt?.description === "string" ? opt.description.trim() : "";
      if (!label) throw new Error(`问题 ${id} 第 ${optIdx + 1} 个选项缺少有效 label`);
      if (!description) throw new Error(`问题 ${id} 第 ${optIdx + 1} 个选项缺少有效 description`);
      const key = label.toLowerCase();
      if (seenLabels.has(key)) throw new Error(`问题 ${id} 存在重复选项：${label}`);
      seenLabels.add(key);
      return { label, description };
    });

    return { id, header, question, options, isOther: true };
  });
}

function parseResponsePayload(raw: string, questions: readonly UserInputQuestion[]): UserInputResponsePayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("用户回答不是合法 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("用户回答格式无效：缺少顶层对象");
  }
  const rawAnswers = (parsed as { answers?: unknown }).answers;
  if (!rawAnswers || typeof rawAnswers !== "object" || Array.isArray(rawAnswers)) {
    throw new Error("用户回答格式无效：缺少 answers 字段");
  }

  const answers: Record<string, { answers: string[] }> = {};
  for (const [id, entry] of Object.entries(rawAnswers as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`用户回答格式无效：问题 ${id} 缺少答案对象`);
    }
    const list = (entry as { answers?: unknown }).answers;
    if (!Array.isArray(list) || !list.every((item) => typeof item === "string")) {
      throw new Error(`用户回答格式无效：问题 ${id} 的 answers 必须为字符串数组`);
    }
    answers[id] = { answers: list };
  }

  for (const q of questions) {
    if (!(q.id in answers)) {
      throw new Error(`用户回答不完整：缺少问题 ${q.id} 的回答`);
    }
  }
  return { answers };
}

async function askViaRpc(
  ctx: ExtensionContext,
  questions: UserInputQuestion[],
  signal?: AbortSignal,
): Promise<UserInputResponsePayload> {
  if (signal?.aborted) throw new Error("用户已取消回答");
  const payload: UserInputRequestPayload = { kind: "rspi-user-input", questions };
  const editor = ctx.ui.editor as EditorWithOptions;
  const raw = await editor.call(ctx.ui, USER_INPUT_DIALOG_TITLE, JSON.stringify(payload), {
    signal,
    blockedKind: "question",
  });
  if (raw === undefined) throw new Error("用户已取消回答");
  return parseResponsePayload(raw, questions);
}

async function askViaTui(
  ctx: ExtensionContext,
  questions: UserInputQuestion[],
  signal?: AbortSignal,
): Promise<UserInputResponsePayload> {
  const answers: Record<string, { answers: string[] }> = {};
  for (const q of questions) {
    if (signal?.aborted) throw new Error("用户已取消回答");
    const optionLabels = new Map<string, string>();
    const choices = q.options.map((opt) => {
      const display = `${opt.label} — ${opt.description}`;
      optionLabels.set(display, opt.label);
      return display;
    });
    choices.push(USER_INPUT_OTHER_OPTION);

    const title = `${q.header} · ${q.question}`;
    const picked = await ctx.ui.select(title, choices, { signal, blockedKind: "question" });
    if (picked === undefined) throw new Error("用户已取消回答");

    if (picked === USER_INPUT_OTHER_OPTION) {
      const custom = await ctx.ui.input(title, "请输入自定义说明", { signal, blockedKind: "question" });
      if (custom === undefined) throw new Error("用户已取消回答");
      const text = custom.trim();
      if (!text) throw new Error("自定义输入不能为空");
      answers[q.id] = { answers: [text] };
    } else {
      answers[q.id] = { answers: [optionLabels.get(picked) ?? picked] };
    }
  }
  return { answers };
}

export async function askUserInput(
  ctx: ExtensionContext,
  questions: readonly UserInputQuestion[],
  signal?: AbortSignal,
): Promise<UserInputResponsePayload> {
  if (!ctx.hasUI) throw new Error("当前会话不支持交互式提问");
  const normalized = normalizeQuestions(questions);
  return ctx.mode === "rpc"
    ? askViaRpc(ctx, normalized, signal)
    : askViaTui(ctx, normalized, signal);
}
