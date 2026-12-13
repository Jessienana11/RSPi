import { useEffect, useRef, useState } from "react";
import { Check, ClipboardCheck, Copy, Loader2 } from "@/components/icons";
import { MarkdownView } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ProposedPlanCardProps {
  text: string;
  isStreaming?: boolean;
  showActions?: boolean;
  onApprove?: () => Promise<boolean> | boolean | void;
  onRevise?: () => void;
}

export function ProposedPlanCard({ text, isStreaming = false, showActions = false, onApprove, onRevise }: ProposedPlanCardProps) {
  const [copied, setCopied] = useState(false);
  const [approving, setApproving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => () => {
    mounted.current = false;
    clearTimeout(timer.current);
  }, []);

  const copy = () => {
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => {
      if (!mounted.current) return;
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => { if (mounted.current) setCopied(false); }, 1500);
    }, () => {});
  };

  const approve = async () => {
    if (approving || !onApprove) return;
    setApproving(true);
    try { await onApprove(); } finally { if (mounted.current) setApproving(false); }
  };

  return (
    <section aria-label="分析方案" className="rounded-2xl border border-border bg-fill p-4">
      <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <ClipboardCheck className="text-primary" />
          <h3 className="truncate text-[15px] font-semibold text-foreground">分析方案</h3>
          {isStreaming && (
            <span className="inline-flex shrink-0 items-center gap-1 text-[13px] text-muted-foreground">
              <Loader2 className="scale-75 animate-spin text-primary" />
              <span>规划中…</span>
            </span>
          )}
        </div>
        {text && (
          <button
            type="button"
            onClick={copy}
            aria-label="复制方案"
            className={cn(
              "inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-[13px] transition-colors hover:bg-fill-strong hover:text-foreground",
              copied ? "text-primary" : "text-muted-foreground",
            )}
          >
            {copied ? <Check className="scale-75 text-primary" /> : <Copy className="scale-75" />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        )}
      </div>
      <div className="mt-3">
        {text ? <MarkdownView text={text} /> : <p className="text-sm text-muted-foreground">正在整理分析方案…</p>}
      </div>
      {showActions && !isStreaming && (
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <Button variant="secondary" size="sm" disabled={approving} onClick={onRevise}>继续修改</Button>
          <Button variant="default" size="sm" disabled={approving} onClick={() => void approve()}>
            {approving ? "正在启动…" : "批准并实施"}
          </Button>
        </div>
      )}
    </section>
  );
}
