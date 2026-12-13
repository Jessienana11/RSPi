import { useState } from "react";
import { Check, ChevronDown, ClipboardCheck } from "@/components/icons";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { usePlanStore } from "@/stores/plan-store";

export function ChecklistDock() {
  const checklist = usePlanStore((s) => s.checklist);
  const [open, setOpen] = useState(false);

  if (!checklist || checklist.plan.length === 0) return null;

  const total = checklist.plan.length;
  const completed = checklist.plan.filter((item) => item.status === "completed").length;
  const inProgress = checklist.plan.find((item) => item.status === "in_progress");
  const firstPending = checklist.plan.find((item) => item.status === "pending");
  const summary = inProgress?.step ?? (completed === total ? "全部步骤已完成" : (firstPending?.step ?? checklist.plan[0].step));

  return (
    <div className="shrink-0 px-6 pt-2">
      <div className="mx-auto max-w-[720px]">
        <Collapsible open={open} onOpenChange={setOpen} className="rounded-2xl border border-border bg-fill">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              aria-label="展开执行清单"
              className="flex w-full cursor-pointer items-center gap-2 rounded-2xl px-4 py-2 text-left text-[13px] transition-colors hover:bg-fill-strong"
            >
              <ClipboardCheck className="scale-90 text-primary" />
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">{summary}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{completed}/{total}</span>
              <ChevronDown className={cn("scale-90 text-muted-foreground transition-transform duration-200", open && "rotate-180")} />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent inert={!open} className="fold">
            <div className="space-y-2 border-t border-border px-4 py-3">
              {checklist.explanation && (
                <p className="text-[13px] leading-[1.55] text-muted-foreground">{checklist.explanation}</p>
              )}
              <ul className="space-y-2">
                {checklist.plan.map((item, idx) => (
                  <li key={`${idx}-${item.step}`} className="flex items-start gap-2 text-[13px] leading-[1.5]">
                    {item.status === "completed" ? (
                      <Check className="scale-75 text-success" />
                    ) : item.status === "in_progress" ? (
                      <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center">
                        <span className="size-2 rounded-full bg-primary" />
                      </span>
                    ) : (
                      <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center">
                        <span className="size-2 rounded-full border border-border-strong" />
                      </span>
                    )}
                    <span
                      className={cn(
                        "min-w-0 flex-1",
                        item.status === "completed"
                          ? "text-muted-foreground line-through"
                          : item.status === "in_progress"
                            ? "font-medium text-foreground"
                            : "text-muted-foreground",
                      )}
                    >
                      {item.step}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
    </div>
  );
}
