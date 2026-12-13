import type {
  InteractiveUiRequest, RpcExtensionUIResponse, UserInputOption, UserInputQuestion,
  UserInputRequestPayload, UserInputResponsePayload,
} from "@rspi/protocol";
import { useState } from "react";
import { Check } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useUiRequestStore } from "@/stores/ui-request-store";

const OTHER_CHOICE = "__rspi_other__";
const RECOMMENDED_SUFFIX = /(?:\s*\(Recommended\)|\s*（推荐）|\s*\(推荐\))\s*$/i;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

export function parseUserInputRequest(request: InteractiveUiRequest): UserInputRequestPayload | null {
  if (request.method !== "editor" || typeof request.prefill !== "string") return null;
  let parsed: unknown;
  try { parsed = JSON.parse(request.prefill); } catch { return null; }
  if (!isObj(parsed) || parsed.kind !== "rspi-user-input" || !Array.isArray(parsed.questions) || !parsed.questions.length) return null;

  const questions: UserInputQuestion[] = [];
  for (const rawQ of parsed.questions) {
    if (!isObj(rawQ) || typeof rawQ.id !== "string" || !rawQ.id.trim() || typeof rawQ.question !== "string" || !rawQ.question.trim()) return null;
    if (!Array.isArray(rawQ.options)) return null;
    const options: UserInputOption[] = [];
    for (const rawOpt of rawQ.options) {
      if (!isObj(rawOpt) || typeof rawOpt.label !== "string" || typeof rawOpt.description !== "string") return null;
      options.push({ label: rawOpt.label, description: rawOpt.description });
    }
    questions.push({
      id: rawQ.id,
      header: typeof rawQ.header === "string" && rawQ.header.trim() ? rawQ.header.trim() : rawQ.id,
      question: rawQ.question,
      options,
      isOther: typeof rawQ.isOther === "boolean" ? rawQ.isOther : true,
    });
  }
  return { kind: "rspi-user-input", questions };
}

interface QuestionAnswerDraft {
  choice: string;
  otherText?: string;
}

interface UserInputDraft {
  activeIndex: number;
  selections: Record<string, QuestionAnswerDraft>;
}

function parseDraft(raw: string | undefined, count: number): UserInputDraft {
  if (!raw) return { activeIndex: 0, selections: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<UserInputDraft>;
    if (!isObj(parsed)) return { activeIndex: 0, selections: {} };
    const idx = typeof parsed.activeIndex === "number" && parsed.activeIndex >= 0 && parsed.activeIndex < count ? parsed.activeIndex : 0;
    const selections: Record<string, QuestionAnswerDraft> = {};
    if (isObj(parsed.selections)) {
      for (const [k, v] of Object.entries(parsed.selections)) {
        if (isObj(v) && typeof v.choice === "string") {
          selections[k] = { choice: v.choice, ...(typeof v.otherText === "string" ? { otherText: v.otherText } : {}) };
        }
      }
    }
    return { activeIndex: idx, selections };
  } catch {
    return { activeIndex: 0, selections: {} };
  }
}

function splitOptionLabel(label: string): { text: string; recommended: boolean } {
  if (!RECOMMENDED_SUFFIX.test(label)) return { text: label, recommended: false };
  return { text: label.replace(RECOMMENDED_SUFFIX, "").trim() || label, recommended: true };
}

function isAnswered(q: UserInputQuestion, sel: QuestionAnswerDraft | undefined): boolean {
  if (!sel?.choice) return false;
  if (sel.choice === OTHER_CHOICE) return Boolean(sel.otherText?.trim());
  return true;
}

export interface UserInputCardProps {
  request: Extract<InteractiveUiRequest, { method: "editor" }>;
  payload: UserInputRequestPayload;
  submitting: boolean;
  onRespond: (response: RpcExtensionUIResponse) => boolean;
  onFill?: boolean;
}

export function UserInputCard({ request, payload, submitting, onRespond, onFill = false }: UserInputCardProps) {
  const { questions } = payload;
  const storedDraft = useUiRequestStore((s) => s.draftValues[request.id]);
  const setDraftValue = useUiRequestStore((s) => s.setDraftValue);
  const [localDraft, setLocalDraft] = useState<UserInputDraft>(() => parseDraft(storedDraft, questions.length));

  const draft = storedDraft !== undefined ? parseDraft(storedDraft, questions.length) : localDraft;
  const activeIndex = Math.min(draft.activeIndex, questions.length - 1);
  const current = questions[activeIndex];
  const currentSel = draft.selections[current.id];
  const allowOther = current.isOther !== false;

  const updateDraft = (next: UserInputDraft) => {
    setLocalDraft(next);
    setDraftValue(request.id, JSON.stringify(next));
  };

  const selectOption = (choice: string) => {
    const prev = draft.selections[current.id];
    const nextSelections: Record<string, QuestionAnswerDraft> = {
      ...draft.selections,
      [current.id]: choice === OTHER_CHOICE ? { choice, otherText: prev?.otherText ?? "" } : { choice },
    };
    let nextIndex = activeIndex;
    if (choice !== OTHER_CHOICE && questions.length > 1) {
      const nextUnanswered = questions.findIndex((q, idx) => idx > activeIndex && !isAnswered(q, nextSelections[q.id]));
      if (nextUnanswered >= 0) nextIndex = nextUnanswered;
    }
    updateDraft({ activeIndex: nextIndex, selections: nextSelections });
  };

  const updateOtherText = (otherText: string) => {
    updateDraft({
      activeIndex,
      selections: {
        ...draft.selections,
        [current.id]: { choice: OTHER_CHOICE, otherText },
      },
    });
  };

  const answeredCount = questions.filter((q) => isAnswered(q, draft.selections[q.id])).length;
  const allAnswered = answeredCount === questions.length;

  const cancel = () => onRespond({ type: "extension_ui_response", id: request.id, cancelled: true });
  const submit = () => {
    if (submitting || !allAnswered) return;
    const answers: UserInputResponsePayload["answers"] = {};
    for (const q of questions) {
      const sel = draft.selections[q.id];
      const val = sel?.choice === OTHER_CHOICE ? (sel.otherText?.trim() ?? "") : (sel?.choice ?? "");
      answers[q.id] = { answers: val ? [val] : [] };
    }
    const responsePayload: UserInputResponsePayload = { answers };
    onRespond({ type: "extension_ui_response", id: request.id, value: JSON.stringify(responsePayload) });
  };

  const cardSurface = onFill ? "bg-surface hover:bg-surface-solid" : "bg-fill hover:bg-fill-strong";
  const selectedSurface = onFill ? "border-primary bg-surface-solid" : "border-primary bg-surface";

  return (
    <div className="flex flex-col gap-4">
      {questions.length > 1 && (
        <div role="tablist" aria-label="问题列表" className="flex flex-wrap items-center gap-2">
          {questions.map((q, idx) => {
            const active = idx === activeIndex;
            const done = isAnswered(q, draft.selections[q.id]);
            return (
              <button
                key={q.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => updateDraft({ ...draft, activeIndex: idx })}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center gap-1 rounded-full border px-3 text-[13px] transition-colors",
                  active
                    ? "border-primary bg-surface-solid font-medium text-foreground"
                    : "border-border bg-transparent text-muted-foreground hover:bg-surface hover:text-foreground",
                )}
              >
                <span className="tabular-nums">{idx + 1}.</span>
                <span className="truncate">{q.header}</span>
                {done && <Check className="scale-75 text-success" />}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-col gap-3">
        <p className="text-[15px] font-medium leading-snug text-foreground">{current.question}</p>
        <div role="radiogroup" aria-label={current.header} className="flex flex-col gap-2">
          {current.options.map((opt) => {
            const selected = currentSel?.choice === opt.label;
            const { text, recommended } = splitOptionLabel(opt.label);
            return (
              <button
                key={opt.label}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={submitting}
                onClick={() => selectOption(opt.label)}
                className={cn(
                  "flex w-full cursor-pointer items-start gap-3 rounded-2xl border p-3 text-left transition-colors disabled:pointer-events-none disabled:opacity-40",
                  selected ? selectedSurface : cn("border-border", cardSurface),
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border",
                    selected ? "border-primary bg-primary" : "border-border-strong",
                  )}
                >
                  {selected && <span className="size-2 rounded-full bg-surface-solid" />}
                </span>
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{text}</span>
                    {recommended && <Badge variant="default">推荐</Badge>}
                  </span>
                  {opt.description && (
                    <span className="block text-[13px] leading-[1.5] text-muted-foreground">{opt.description}</span>
                  )}
                </span>
              </button>
            );
          })}

          {allowOther && (
            <div
              className={cn(
                "rounded-2xl border p-3 transition-colors",
                currentSel?.choice === OTHER_CHOICE ? selectedSurface : cn("border-border", cardSurface),
              )}
            >
              <button
                type="button"
                role="radio"
                aria-checked={currentSel?.choice === OTHER_CHOICE}
                disabled={submitting}
                onClick={() => selectOption(OTHER_CHOICE)}
                className="flex w-full cursor-pointer items-start gap-3 text-left disabled:pointer-events-none disabled:opacity-40"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border",
                    currentSel?.choice === OTHER_CHOICE ? "border-primary bg-primary" : "border-border-strong",
                  )}
                >
                  {currentSel?.choice === OTHER_CHOICE && <span className="size-2 rounded-full bg-surface-solid" />}
                </span>
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="block text-sm font-medium text-foreground">其他</span>
                  <span className="block text-[13px] leading-[1.5] text-muted-foreground">输入自定义要求或偏好</span>
                </span>
              </button>
              {currentSel?.choice === OTHER_CHOICE && (
                <div className="mt-3 pl-7">
                  <Input
                    value={currentSel.otherText ?? ""}
                    disabled={submitting}
                    placeholder="请输入自定义说明"
                    aria-label={`${current.header} 自定义输入`}
                    onChange={(e) => updateOtherText(e.target.value)}
                    className={onFill ? "bg-fill" : undefined}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <span className="text-[13px] tabular-nums text-muted-foreground">
          {questions.length > 1 ? `已答 ${answeredCount}/${questions.length}` : ""}
        </span>
        <div className="flex items-center gap-3">
          <Button variant="secondary" disabled={submitting} onClick={cancel}>取消</Button>
          <Button disabled={submitting || !allAnswered} onClick={submit}>
            {submitting ? "正在提交…" : "提交回答"}
          </Button>
        </div>
      </div>
    </div>
  );
}
