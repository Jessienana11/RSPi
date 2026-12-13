const OPEN_TAG = /^\s*<proposed_plan>\s*$/;
const CLOSE_TAG = /^\s*<\/proposed_plan>\s*$/;

interface CodeFence {
  char: "`" | "~";
  len: number;
}

function matchFenceOpen(line: string): CodeFence | undefined {
  const m = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return undefined;
  const char = m[1][0] as "`" | "~";
  if (char === "`" && m[2].includes("`")) return undefined;
  return { char, len: m[1].length };
}

function isFenceClose(line: string, fence: CodeFence): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fence.len) return false;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== fence.char) return false;
  }
  return true;
}

export type ProposedPlanSegment =
  | { kind: "markdown"; text: string }
  | { kind: "plan"; text: string; streaming: boolean };

// 按文本块保留 Markdown 的位置，跨块共享围栏和方案状态。未闭合的非流式方案保留原文。
export function splitProposedPlanBlocks(blocks: readonly (string | null)[], streaming = false): ProposedPlanSegment[][] {
  const result = blocks.map((): ProposedPlanSegment[] => []);
  if (!blocks.some((text) => text?.includes("<proposed_plan>"))) {
    blocks.forEach((text, i) => { if (text) result[i].push({ kind: "markdown", text }); });
    return result;
  }

  const lines = blocks.map((text) => text?.replace(/\r\n?/g, "\n").split("\n") ?? []);
  const cursor = blocks.map(() => 0);
  let fence: CodeFence | undefined;
  let open: { block: number; line: number } | undefined;
  let lastText = 0;

  function markdown(i: number, end: number) {
    const text = cursor[i] === 0 && end === lines[i].length
      ? blocks[i]
      : lines[i].slice(cursor[i], end).join("\n").trim();
    if (text) result[i].push({ kind: "markdown", text });
  }

  function finish(i: number, end: number, partial: boolean) {
    if (!open) return;
    const body: string[] = [];
    markdown(open.block, open.line);
    for (let j = open.block; j <= i; j++) {
      const start = j === open.block ? open.line + 1 : 0;
      const stop = j === i ? end : lines[j].length;
      for (let k = start; k < stop; k++) body.push(lines[j][k]);
      cursor[j] = j === i ? end + 1 : stop;
    }
    const text = body.join("\n").trim();
    if (text || partial) result[i].push({ kind: "plan", text, streaming: partial });
    open = undefined;
  }

  for (const [i, block] of lines.entries()) {
    if (block.length) lastText = i;
    for (const [k, line] of block.entries()) {
      if (fence) {
        if (isFenceClose(line, fence)) fence = undefined;
        continue;
      }
      fence = matchFenceOpen(line);
      if (OPEN_TAG.test(line)) open = { block: i, line: k };
      else if (CLOSE_TAG.test(line)) finish(i, k, false);
    }
  }
  if (streaming && open) finish(lastText, lines[lastText].length, true);
  lines.forEach((block, i) => markdown(i, block.length));
  return result;
}
