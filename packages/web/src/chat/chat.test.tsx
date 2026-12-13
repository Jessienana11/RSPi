import { splitProposedPlanBlocks, type SessionEntry } from "@rspi/protocol";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { restApi } from "@/protocol/rest";
import { useChatStore, type ToolCallState } from "@/stores/chat-store";
import { useLayoutStore } from "@/stores/layout-store";
import { usePlanStore } from "@/stores/plan-store";
import { useSessionStore } from "@/stores/session-store";
import { useUiRequestStore } from "@/stores/ui-request-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { ChecklistDock } from "./checklist-dock.js";
import { Composer } from "./composer.js";
import { MessageList, splitCompletedMarkdownBlocks } from "./message-list.js";
import { ModelPickerPopover } from "./model-picker-popover.js";
import { mergeSlashCommands } from "./slash-commands.js";
import { registerToolCard, ToolCardHost } from "./tool-registry.js";

describe("tool card registry & DefaultToolCard", () => {
  const sample: ToolCallState = {
    id: "tc1", name: "bash", args: { command: "gdalinfo scene.tif" }, argsText: '{"command":"gdalinfo scene.tif"}',
    status: "done", partialResult: { content: [{ type: "text", text: "scanning..." }] },
    result: { content: [{ type: "text", text: "Size is 1024, 1024" }] }, isError: false, durationMs: 120,
  };

  test("默认折叠卡片展示中文动作名与流式输出；精确/正则专用渲染器注册与注销", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ToolCardHost toolCall={sample} />);
    expect(screen.getByText("执行本地命令")).toBeInTheDocument();
    expect(screen.getByText("120ms")).toBeInTheDocument();
    expect(screen.queryByText("Size is 1024, 1024")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /执行本地命令/i }));
    expect(screen.getByText(/"command": "gdalinfo scene\.tif"/)).toBeInTheDocument();
    expect(screen.getByText(/Size is 1024, 1024/)).toBeInTheDocument();

    rerender(<ToolCardHost toolCall={{ ...sample, status: "running", result: undefined, durationMs: undefined }} />);
    expect(screen.getByText("实时输出")).toBeInTheDocument();
    expect(screen.getByText(/scanning\.\.\./)).toBeInTheDocument();

    rerender(<ToolCardHost toolCall={{ ...sample, status: "interrupted", result: undefined, durationMs: undefined }} />);
    expect(screen.getByText("中断前的部分输出")).toBeInTheDocument();
    expect(screen.getByText(/scanning\.\.\./)).toBeInTheDocument();
    expect(screen.queryByText("实时输出")).not.toBeInTheDocument();

    const unExact = registerToolCard("geo_view", ({ toolCall }) => <div data-testid="custom-gv">专用:{toolCall.id}</div>);
    const unMcp = registerToolCard(/^mcp__/, ({ toolCall }) => <div data-testid="custom-mcp">MCP:{toolCall.name}</div>);
    rerender(<ToolCardHost toolCall={{ ...sample, id: "gv1", name: "geo_view" }} />);
    expect(screen.getByTestId("custom-gv")).toHaveTextContent("专用:gv1");
    rerender(<ToolCardHost toolCall={{ ...sample, id: "m1", name: "mcp__ers__flood" }} />);
    expect(screen.getByTestId("custom-mcp")).toHaveTextContent("MCP:mcp__ers__flood");
    unExact(); unMcp();
    rerender(<ToolCardHost toolCall={{ ...sample, id: "gv1", name: "geo_view" }} />);
    expect(screen.getByText("生成影像视图")).toBeInTheDocument();

    rerender(<ToolCardHost toolCall={{ id: "tc-int", name: "geo_band_stats", args: { asset: "a20" }, argsText: '{"asset":"a20"}', status: "interrupted" }} />);
    expect(screen.getByText("波段统计")).toBeInTheDocument();
    expect(document.querySelector('[data-icon="Loader2"]')).toBeNull();
    expect(document.querySelector('[data-icon="AlertTriangle"]')).not.toBeNull();
    await user.click(screen.getByRole("button", { name: /波段统计/i }));
    expect(screen.getByText("该步骤未完成，对话已中断")).toBeInTheDocument();
  });
});

describe("MessageList", () => {
  beforeEach(() => {
    useChatStore.getState().reset();
    usePlanStore.getState().reset();
    useSessionStore.setState({ activeSessionId: null, sessionState: null, draftCollaborationMode: "default", draftFocusRevision: 0 });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  test("跨文本块的方案在流式输出与历史回放时都只显示一张卡片", () => {
    const blocks = [
      { type: "text" as const, text: "前言\n<proposed_plan>" },
      { type: "thinking" as const, thinking: "核实范围" },
      { type: "text" as const, text: "提取水体" },
    ];
    useSessionStore.setState({ activeSessionId: "s1", sessionState: { status: "idle", collaborationMode: "plan" } });
    useChatStore.setState({ items: [{ id: "a", kind: "assistant", timestamp: 1, isStreaming: true, blocks }] });
    render(<MessageList />);
    expect(screen.getByRole("region", { name: "分析方案" })).toHaveTextContent("提取水体");
    expect(screen.queryByRole("button", { name: "批准并实施" })).toBeNull();
    act(() => useChatStore.getState().hydrateEntries([{
      type: "message", id: "m1", parentId: null, timestamp: new Date().toISOString(),
      message: { role: "assistant", timestamp: 1, stopReason: "stop", content: [...blocks, { type: "text", text: "</proposed_plan>\n结语" }] },
    } as SessionEntry]));
    const card = screen.getByRole("region", { name: "分析方案" });
    expect(card).toHaveTextContent("提取水体");
    expect(within(card).getByRole("button", { name: "批准并实施" })).toBeVisible();
    expect(screen.getByText("前言")).toBeVisible();
    expect(screen.getByText("结语")).toBeVisible();
    expect(screen.getByText("思考过程")).toBeVisible();
  });

  test("跨块围栏中的标签和未闭合的历史方案保留为原文", () => {
    const blocks = ["~~~md", "<proposed_plan>\n示例\n</proposed_plan>", "~~~", "<proposed_plan>", "未完成"];
    expect(splitProposedPlanBlocks(blocks)).toEqual(blocks.map((text) => [{ kind: "markdown", text }]));
  });

  test("忽略代码围栏内标签并支持流式未闭合方案渲染", () => {
    const splitProposedPlanSegments = (text: string, streaming: boolean) => splitProposedPlanBlocks([text], streaming)[0];
    const fenced = "说明：\n```md\n<proposed_plan>\n示例\n</proposed_plan>\n```\n<proposed_plan>\n## 目标\n提取水体\n```xml\n</proposed_plan>\n```\n## 步骤\n1. 勘查\n</proposed_plan>\n结语";
    expect(splitProposedPlanSegments(fenced, false)).toEqual([
      { kind: "markdown", text: "说明：\n```md\n<proposed_plan>\n示例\n</proposed_plan>\n```" },
      { kind: "plan", text: "## 目标\n提取水体\n```xml\n</proposed_plan>\n```\n## 步骤\n1. 勘查", streaming: false },
      { kind: "markdown", text: "结语" },
    ]);

    const streaming = "先梳理一下：\n<proposed_plan>\n## 目标\n持续输出中";
    expect(splitProposedPlanSegments(streaming, true)).toEqual([
      { kind: "markdown", text: "先梳理一下：" },
      { kind: "plan", text: "## 目标\n持续输出中", streaming: true },
    ]);
    expect(splitProposedPlanSegments(streaming, false)).toEqual([
      { kind: "markdown", text: streaming },
    ]);

    // 行首内联反引号（如 ```geo_inspect``` 已完成）出现在 <proposed_plan> 之前或内部时，不得误判为代码围栏
    const inlineBefore = "```geo_inspect``` 已完成\n<proposed_plan>\n## 目标\n提取水体\n</proposed_plan>";
    expect(splitProposedPlanSegments(inlineBefore, false)).toEqual([
      { kind: "markdown", text: "```geo_inspect``` 已完成" },
      { kind: "plan", text: "## 目标\n提取水体", streaming: false },
    ]);
    const inlineInside = "<proposed_plan>\n```NDVI``` 阈值设为 0.2\n</proposed_plan>\n收尾";
    expect(splitProposedPlanSegments(inlineInside, false)).toEqual([
      { kind: "plan", text: "```NDVI``` 阈值设为 0.2", streaming: false },
      { kind: "markdown", text: "收尾" },
    ]);
  });

  test("ProposedPlanCard 在规划态最新非流式助手消息展示操作栏，支持继续修改与批准并实施", async () => {
    const user = userEvent.setup();
    const approveSpy = vi.spyOn(useSessionStore.getState(), "approveProposedPlan").mockResolvedValue(true);
    useSessionStore.setState({ activeSessionId: "s1", sessionState: { status: "idle", collaborationMode: "plan" }, draftFocusRevision: 0 });
    useChatStore.setState({
      items: [
        {
          id: "a-plan", kind: "assistant", timestamp: 2000, isStreaming: false,
          blocks: [{ type: "text", text: "方案如下：\n<proposed_plan>\n## 目标\n提取湖泊水体面积\n</proposed_plan>" }],
        },
      ],
    });

    const { rerender } = render(<MessageList />);
    const card = screen.getByRole("region", { name: "分析方案" });
    expect(within(card).getByText("提取湖泊水体面积")).toBeVisible();
    await user.click(within(card).getByRole("button", { name: "批准并实施" }));
    expect(approveSpy).toHaveBeenCalledTimes(1);

    await user.click(within(card).getByRole("button", { name: "继续修改" }));
    expect(usePlanStore.getState().dismissedPlanIds["a-plan"]).toBe(true);
    expect(useSessionStore.getState().draftFocusRevision).toBe(1);
    expect(within(card).queryByRole("button", { name: "批准并实施" })).toBeNull();

    // 归档只读、非规划模式、运行中或 error/aborted/toolUse 结束消息均不显示操作栏
    act(() => usePlanStore.getState().resetSessionPlan());
    rerender(<MessageList readOnly />);
    expect(screen.queryByRole("button", { name: "批准并实施" })).toBeNull();
    act(() => useSessionStore.setState({ sessionState: { status: "running", collaborationMode: "plan" } }));
    rerender(<MessageList />);
    expect(screen.queryByRole("button", { name: "批准并实施" })).toBeNull();
    for (const stopReason of ["error", "aborted", "toolUse"] as const) {
      act(() => {
        useSessionStore.setState({ sessionState: { status: "idle", collaborationMode: "plan" } });
        useChatStore.setState({
          items: [{
            id: `a-${stopReason}`, kind: "assistant", timestamp: 2001, isStreaming: false, stopReason,
            blocks: [{ type: "text", text: "<proposed_plan>\n## 方案\n内容\n</proposed_plan>" }],
          }],
        });
      });
      rerender(<MessageList />);
      expect(screen.queryByRole("button", { name: "批准并实施" })).toBeNull();
    }
    act(() => {
      useSessionStore.setState({ sessionState: { status: "idle", collaborationMode: "default" } });
      useChatStore.setState({
        items: [{
          id: "a-default", kind: "assistant", timestamp: 2002, isStreaming: false, stopReason: "stop",
          blocks: [{ type: "text", text: "<proposed_plan>\n## 方案\n内容\n</proposed_plan>" }],
        }],
      });
    });
    rerender(<MessageList />);
    expect(screen.queryByRole("button", { name: "批准并实施" })).toBeNull();
  });

  test("ChecklistDock 默认折叠为单行进度条并支持展开查看全部步骤与说明", async () => {
    const user = userEvent.setup();
    const { container } = render(<ChecklistDock />);
    expect(container).toBeEmptyDOMElement();

    act(() => usePlanStore.getState().applyChecklist({
      explanation: "先核对 CRS 再算指数",
      plan: [
        { step: "读取元数据", status: "completed" },
        { step: "计算 MNDWI", status: "in_progress" },
        { step: "导出结果报告", status: "pending" },
      ],
    }));

    const trigger = screen.getByRole("button", { name: "展开执行清单" });
    expect(trigger).toHaveTextContent("计算 MNDWI");
    expect(trigger).toHaveTextContent("1/3");
    await user.click(trigger);
    expect(screen.getByText("先核对 CRS 再算指数")).toBeVisible();
    expect(screen.getByText("读取元数据")).toBeVisible();
    expect(screen.getByText("导出结果报告")).toBeVisible();

    act(() => usePlanStore.getState().applyChecklist({
      plan: [{ step: "读取元数据", status: "completed" }],
    }));
    expect(screen.getByRole("button", { name: "展开执行清单" })).toHaveTextContent("全部步骤已完成");
    expect(screen.getByRole("button", { name: "展开执行清单" })).toHaveTextContent("1/1");
  });

  test("splitCompletedMarkdownBlocks 仅在非代码块/非表格空白行处冻结已完成块", () => {
    const md = "第一段结论\n\n```python\na = 1\n\nb = 2\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n尾段进行中";
    const { completed, tail } = splitCompletedMarkdownBlocks(md);
    expect(completed).toEqual(["第一段结论", "```python\na = 1\n\nb = 2\n```"]);
    expect(tail).toContain("| A | B |");
    expect(tail).toContain("尾段进行中");
    const unclosed = splitCompletedMarkdownBlocks("前言\n\n```ts\nline1\n\nline2");
    expect(unclosed.completed).toEqual(["前言"]);
    expect(unclosed.tail).toBe("```ts\nline1\n\nline2");
  });

  test("渲染消息流/工具卡/重试提示，思考块流式自动展开、转正文自动收起并支持手动切换", async () => {
    const user = userEvent.setup();
    useChatStore.setState({
      items: [
        { id: "u1", kind: "user", timestamp: 1000, text: "分析 scene.tif 洪水范围", images: [] },
        { id: "a1", kind: "assistant", timestamp: 1001, isStreaming: true, blocks: [
          { type: "thinking", thinking: "第一步：读取投影信息\n\n\n\n第二步：核对波段" },
          { type: "toolCall", toolCallId: "tc-geo" },
        ] },
      ],
      toolCalls: { "tc-geo": { id: "tc-geo", name: "geo_inspect", args: { path: "data/scene.tif" }, argsText: '{"path":"data/scene.tif"}', status: "running" } },
      retryNotice: "正在自动重试 (1/3)：429",
    });

    render(<MessageList><div data-testid="inline-slot">内联审批</div></MessageList>);
    expect(screen.getByText("分析 scene.tif 洪水范围")).toBeInTheDocument();
    expect(screen.getByText("勘查影像元数据")).toBeInTheDocument();
    expect(screen.getByText("正在自动重试 (1/3)：429")).toBeInTheDocument();
    expect(screen.getByTestId("inline-slot")).toBeInTheDocument();
    // 只有思考块在最后时流式展开；此处后面已有 toolCall，故默认收起，点击可展开
    await user.click(screen.getByRole("button", { name: /思考过程/i }));
    expect(screen.getByText(/第一步：读取投影信息/).textContent).toBe("第一步：读取投影信息\n\n第二步：核对波段");

    // 纯思考块流式自动展开，进入正文后自动收起并保持收起直到手动展开
    act(() => useChatStore.setState({ items: [{ id: "a-t", kind: "assistant", timestamp: 1002, isStreaming: true, blocks: [{ type: "thinking", thinking: "第一步：读取投影信息\n\n\n\n第二步：核对波段" }] }] }));
    expect(screen.getByText(/第二步：核对波段/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: /思考过程/i }));
    expect(screen.queryByText(/第二步：核对波段/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /思考过程/i }));
    expect(screen.getByText(/第二步：核对波段/)).toBeVisible();

    act(() => useChatStore.setState({ items: [{ id: "a-t", kind: "assistant", timestamp: 1002, isStreaming: true, blocks: [{ type: "thinking", thinking: "第一步\n\n第二步：核对波段" }, { type: "text", text: "影像为 EPSG:32650 投影。" }] }] }));
    expect(screen.queryByText(/第二步：核对波段/)).not.toBeInTheDocument();
    expect(screen.getByText("影像为 EPSG:32650 投影。")).toBeInTheDocument();

    act(() => useChatStore.setState({ items: [{ id: "a-t", kind: "assistant", timestamp: 1002, isStreaming: false, blocks: [{ type: "thinking", thinking: "第一步\n\n第二步：核对波段" }, { type: "text", text: "影像为 EPSG:32650 投影。" }] }] }));
    expect(screen.queryByText(/第二步：核对波段/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /思考过程/i }));
    expect(screen.getByText(/第二步：核对波段/)).toBeVisible();
  });
});

describe("Composer & Slash Command Popover", () => {
  beforeEach(() => {
    useChatStore.getState().reset(); useUiRequestStore.getState().resetSessionState(); useLayoutStore.getState().reset();
    vi.spyOn(restApi, "getModelSettings").mockResolvedValue({
      models: [
        { provider: "h100", id: "qwen3-32b", name: "Qwen3 32B", reasoning: true, input: ["text", "image"], thinkingLevels: ["off", "low", "medium", "high"] },
        { provider: "h100", id: "qwen3-fast", name: "Qwen3 Fast", reasoning: false, input: ["text"], thinkingLevels: ["off"] },
      ],
      providers: [{ id: "h100", name: "H100 节点", kind: "custom", hasApiKey: true, headerKeys: [], builtinModelCount: 0, customModels: [], totalModelCount: 2 }],
      presets: [], defaultModel: { provider: "h100", modelId: "qwen3-32b" }, defaultThinkingLevel: "medium",
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  test("斜杠命令面板、全量命令统一回填不自动发送、失败保留、未知命令阻止与 editorPrefill", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => true), onCompact = vi.fn(async () => true);
    const merged = mergeSlashCommands([{ name: "skill:ndvi", description: "计算 NDVI", source: "skill" }]);
    expect(merged.every((c) => c.mode === "prefill")).toBe(true);
    expect(merged.find((c) => c.name === "plan")?.argHint).toBe("[on|off|任务描述]");
    expect(merged.find((c) => c.name === "yolo")?.argHint).toBe("[on|off|default]");

    useUiRequestStore.getState().receiveRequest({ type: "extension_ui_request", id: "pf", method: "set_editor_text", text: "/plan 洪水分析" });
    render(
      <Composer
        isRunning={false}
        disabled={false}
        slashCommands={[
          { name: "plan", description: "生成计划", source: "skill" },
          { name: "skill:ndvi", description: "计算 NDVI", source: "skill" },
        ]}
        onSend={onSend}
        onCompact={onCompact}
        onAbort={() => {}}
      />,
    );
    const input = screen.getByRole("textbox");
    expect(input).toHaveValue("/plan 洪水分析");
    expect(screen.queryByRole("button", { name: "/plan" })).not.toBeInTheDocument();

    await user.clear(input);
    await user.type(input, "/");
    expect(screen.getByRole("listbox", { name: "快捷命令列表" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /\/compact/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /\/todos/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /\/export/ })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    // /pl{Enter} 仅回填 "/plan " 并收起菜单，再按 Enter 才发送无参 /plan
    await user.clear(input);
    await user.type(input, "/pl{Enter}");
    expect(input).toHaveValue("/plan ");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/plan" });
    expect(input).toHaveValue("");

    // /plan{Enter} 仅回填，支持继续追加 on
    await user.type(input, "/plan{Enter}");
    expect(input).toHaveValue("/plan ");
    expect(onSend).toHaveBeenCalledTimes(1);
    await user.type(input, "on{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/plan on" });

    // 点击 /plan 菜单项仅回填，支持继续追加 off
    await user.type(input, "/");
    await user.click(screen.getByRole("option", { name: /\/plan/ }));
    expect(input).toHaveValue("/plan ");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onSend).toHaveBeenCalledTimes(2);
    await user.type(input, "off{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/plan off" });

    // Tab 回填 /plan，支持追加任务描述后发送
    await user.type(input, "/plan");
    await user.keyboard("{Tab}");
    expect(input).toHaveValue("/plan ");
    expect(onSend).toHaveBeenCalledTimes(3);
    await user.type(input, "分析洪水变化{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/plan 分析洪水变化" });

    // /yolo 回填并支持带参与无参发送
    await user.type(input, "/yo{Enter}");
    expect(input).toHaveValue("/yolo ");
    expect(onSend).toHaveBeenCalledTimes(4);
    await user.type(input, "on{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/yolo on" });

    await user.type(input, "/");
    await user.click(screen.getByRole("option", { name: /\/yolo/ }));
    expect(input).toHaveValue("/yolo ");
    expect(onSend).toHaveBeenCalledTimes(5);
    await user.keyboard("{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/yolo" });

    // /compact 回填并支持带参与无参发送
    await user.type(input, "/co{Enter}");
    expect(input).toHaveValue("/compact ");
    expect(onCompact).not.toHaveBeenCalled();
    await user.type(input, "保留坐标系信息{Enter}");
    expect(onCompact).toHaveBeenLastCalledWith("保留坐标系信息");

    await user.type(input, "/compact{Enter}");
    expect(input).toHaveValue("/compact ");
    expect(onCompact).toHaveBeenCalledTimes(1);
    await user.keyboard("{Enter}");
    expect(onCompact).toHaveBeenLastCalledWith(undefined);

    // /memory 回填并支持带参与无参发送
    await user.type(input, "/me{Enter}");
    expect(input).toHaveValue("/memory ");
    expect(onSend).toHaveBeenCalledTimes(6);
    await user.type(input, "datasets.md{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/memory datasets.md" });

    await user.type(input, "/memory{Enter}");
    expect(input).toHaveValue("/memory ");
    expect(onSend).toHaveBeenCalledTimes(7);
    await user.keyboard("{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/memory" });

    // 动态技能命令仅回填，支持追加参数
    await user.type(input, "/nd{Enter}");
    expect(input).toHaveValue("/skill:ndvi ");
    expect(onSend).toHaveBeenCalledTimes(8);
    await user.type(input, "scene.tif{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/skill:ndvi scene.tif" });

    // 未知命令阻止发送并保留原输入
    await user.type(input, "/unknown_cmd{Enter}");
    expect(onSend).toHaveBeenCalledTimes(9);
    expect(input).toHaveValue("/unknown_cmd");

    // 发送失败保留草稿
    onSend.mockResolvedValueOnce(false);
    await user.clear(input);
    await user.type(input, "/pl{Enter}on{Enter}");
    expect(onSend).toHaveBeenLastCalledWith({ text: "/plan on" });
    expect(input).toHaveValue("/plan on");
  });

  test.each([
    { source: "edit", typed: "正在发送{Enter}", expected: "正在发送" },
    { source: "prefill", typed: "正在发送{Enter}", expected: "正在发送" },
    { source: "edit", typed: "/pl{Enter}{Enter}", expected: "/plan" },
    { source: "prefill", typed: "/pl{Enter}on{Enter}", expected: "/plan on" },
  ])("发送 $expected 后保留等待期间的草稿 $source", async ({ source, typed, expected }) => {
    const user = userEvent.setup();
    let finishSend!: (ok: boolean) => void;
    const onSend = vi.fn(() => new Promise<boolean>((r) => { finishSend = r; }));
    render(<Composer isRunning={false} isDormant disabled={false} onSend={onSend} onAbort={() => {}} />);
    const input = screen.getByRole("textbox");
    await user.type(input, typed);
    expect(onSend).toHaveBeenCalledWith({ text: expected });
    if (source === "edit") { await user.clear(input); await user.type(input, "后续草稿"); }
    else act(() => useUiRequestStore.getState().receiveRequest({ type: "extension_ui_request", method: "set_editor_text", id: "next", text: "后续草稿" }));
    await act(async () => finishSend(true));
    expect(input).toHaveValue("后续草稿");
  });

  test("Enter/Shift+Enter、运行态 steer/followUp/abort、上传发送、模型与权限切换、会话切换草稿与在途上传隔离", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => true), onAbort = vi.fn(), onSelectModel = vi.fn(async () => true);
    const onSelectThinking = vi.fn(async () => true), onSelectPerm = vi.fn(async () => true);
    const upload = vi.spyOn(restApi, "uploadFile").mockResolvedValue({ path: "inputs/scene.tif" });

    const { rerender } = render(
      <Composer isRunning={false} isDormant={false} disabled={false} projectId="p1" sessionId="s1"
        currentModel={{ provider: "h100", modelId: "qwen3-32b" }} thinkingLevel="medium" permissionMode="default"
        onSelectModel={onSelectModel} onSelectThinkingLevel={onSelectThinking} onSelectPermissionMode={onSelectPerm}
        onSend={onSend} onAbort={onAbort} />,
    );
    const ta = screen.getByPlaceholderText(/输入遥感分析指令/i);
    await user.type(ta, "第一行{Shift>}{Enter}{/Shift}第二行{Enter}");
    expect(onSend).toHaveBeenCalledWith({ text: "第一行\n第二行" });

    // 模型与思考强度选择层
    await user.click(screen.getByRole("button", { name: "选择模型与思考强度" }));
    expect(useLayoutStore.getState().settingsOpen).toBe(false);
    const pop = await screen.findByRole("dialog", { name: "模型与思考强度" });
    await user.click(within(pop).getByRole("menuitem", { name: /H100 节点/ }));
    await user.click(within(pop).getByRole("menuitemradio", { name: /Qwen3 Fast/ }));
    expect(onSelectModel).toHaveBeenCalledWith("h100", "qwen3-fast");
    await user.click(screen.getByRole("button", { name: "选择模型与思考强度" }));
    const pop2 = await screen.findByRole("dialog", { name: "模型与思考强度" });
    await user.click(within(pop2).getByRole("menuitem", { name: /思考强度/ }));
    await user.click(within(pop2).getByRole("menuitemradio", { name: "高" }));
    expect(onSelectThinking).toHaveBeenCalledWith("high");

    // 权限模式切换
    await user.click(screen.getByRole("button", { name: "权限模式" }));
    await user.click(within(screen.getByRole("menu", { name: "权限模式选择" })).getByRole("menuitemradio", { name: /YOLO 权限/ }));
    expect(onSelectPerm).toHaveBeenCalledWith("yolo");

    // 加号菜单上传并无正文发送
    await user.click(screen.getByRole("button", { name: "上传文件与快捷命令" }));
    expect(within(screen.getByRole("listbox", { name: "快捷命令列表" })).getByRole("button", { name: /上传文件/ })).toBeVisible();
    const fileInput = screen.getByLabelText("上传文件到对话") as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(["raster"], "scene.tif", { type: "image/tiff" })] } });
    expect(await screen.findByText("scene.tif")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenLastCalledWith({ text: "", files: ["inputs/scene.tif"] });

    // 运行态 queue、插话、排队、中止
    useChatStore.setState({ queue: { steering: ["优先看波段 4"], followUp: ["导出报告"] } });
    rerender(<Composer isRunning isDormant={false} disabled={false} projectId="p1" sessionId="s1" permissionMode="yolo" onSend={onSend} onAbort={onAbort} />);
    expect(screen.getByText(/优先看波段 4/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /插话/ })).not.toBeInTheDocument();
    const abortBtn = screen.getByRole("button", { name: /中止/ });
    expect(screen.getByRole("button", { name: "权限模式" }).parentElement?.nextElementSibling).toBe(abortBtn);
    await user.type(ta, "改成假彩色");
    await user.click(screen.getByRole("button", { name: /插话/ }));
    expect(onSend).toHaveBeenLastCalledWith({ text: "改成假彩色", mode: "steer" });
    await user.type(ta, "完成后写报告");
    await user.click(screen.getByRole("button", { name: /排队/ }));
    expect(onSend).toHaveBeenLastCalledWith({ text: "完成后写报告", mode: "followUp" });
    await user.click(abortBtn);
    expect(onAbort).toHaveBeenCalledTimes(1);

    // 跨会话切换清空草稿，草稿转正保留；在途上传跨上下文隔离
    await user.type(ta, "会话一草稿");
    rerender(<Composer isRunning={false} disabled={false} projectId="p1" sessionId="s2" onSend={onSend} onAbort={onAbort} />);
    expect(ta).toHaveValue("");
    rerender(<Composer isRunning={false} disabled={false} projectId="p1" sessionId={null} draftSessionId={null} onSend={onSend} onAbort={onAbort} />);
    await user.type(ta, "草稿转正保留");
    rerender(<Composer isRunning={false} disabled={false} projectId="p1" sessionId="s-draft" draftSessionId="s-draft" onSend={onSend} onAbort={onAbort} />);
    expect(ta).toHaveValue("草稿转正保留");

    useWorkspaceStore.setState({ versions: {}, fileReference: null, mapRequest: 0 });
    useUiRequestStore.getState().resetSessionState();
    const invSpy = vi.spyOn(useWorkspaceStore.getState(), "invalidate");
    let resUp!: (v: { path: string }) => void, rejUp!: (e: Error) => void;
    upload.mockReset()
      .mockImplementationOnce(() => new Promise((r) => { resUp = r; }))
      .mockImplementationOnce(() => new Promise((_, j) => { rejUp = j; }));
    fireEvent.change(fileInput, { target: { files: [new File(["a"], "a.tif")] } });
    rerender(<Composer isRunning={false} disabled={false} projectId="p1" sessionId="s9" onSend={onSend} onAbort={onAbort} />);
    await act(async () => resUp({ path: "inputs/a.tif" }));
    fireEvent.change(fileInput, { target: { files: [new File(["b"], "b.tif")] } });
    rerender(<Composer isRunning={false} disabled={false} projectId="p2" sessionId="s10" onSend={onSend} onAbort={onAbort} />);
    await act(async () => rejUp(new Error("disk full")));
    expect(invSpy).not.toHaveBeenCalled();
    expect(useUiRequestStore.getState().notifications).toEqual([]);
  });

  test("规划模式按钮、Shift+Tab 切换（菜单打开时不触发）与过滤 rspi-mode 状态徽章", async () => {
    const user = userEvent.setup();
    const onSelectCollab = vi.fn(async () => true);
    useUiRequestStore.getState().receiveRequest({ type: "extension_ui_request", id: "st-mode", method: "setStatus", statusKey: "rspi-mode", statusText: "规划模式" });
    useUiRequestStore.getState().receiveRequest({ type: "extension_ui_request", id: "st-other", method: "setStatus", statusKey: "other", statusText: "已挂载数据" });

    const { rerender } = render(
      <Composer isRunning={false} disabled={false} projectId="p1" sessionId="s1" collaborationMode="default"
        onSelectCollaborationMode={onSelectCollab} onSend={vi.fn(async () => true)} onAbort={vi.fn()} />,
    );
    const planBtn = screen.getByRole("button", { name: "规划模式" });
    expect(planBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("已挂载数据")).toBeVisible();
    // rspi-mode 徽章已过滤，页面仅保留工具栏按钮上的「规划模式」
    expect(screen.getAllByText("规划模式")).toHaveLength(1);

    await user.click(planBtn);
    expect(onSelectCollab).toHaveBeenLastCalledWith("plan");

    rerender(
      <Composer isRunning={false} disabled={false} projectId="p1" sessionId="s1" collaborationMode="plan"
        onSelectCollaborationMode={onSelectCollab} onSend={vi.fn(async () => true)} onAbort={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "规划模式" })).toHaveAttribute("aria-pressed", "true");
    const ta = screen.getByRole("textbox");
    ta.focus();
    fireEvent.keyDown(ta, { key: "Tab", shiftKey: true });
    expect(onSelectCollab).toHaveBeenLastCalledWith("default");

    // 快捷命令菜单打开时，Shift+Tab 不应切换规划模式
    onSelectCollab.mockClear();
    await user.type(ta, "/");
    expect(screen.getByRole("listbox", { name: "快捷命令列表" })).toBeVisible();
    fireEvent.keyDown(ta, { key: "Tab", shiftKey: true });
    expect(onSelectCollab).not.toHaveBeenCalled();
  });
});

describe("ModelPickerPopover", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  test("子菜单打开时按原生 Escape 仅关闭子菜单，保留外层模型 Popover 打开", async () => {
    const user = userEvent.setup();
    vi.spyOn(restApi, "getModelSettings").mockResolvedValue({
      models: [{ provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet", reasoning: true }],
      defaultModel: null,
    });
    render(<ModelPickerPopover currentModel={null} onSelectModel={vi.fn(() => true)} onSelectThinkingLevel={vi.fn(() => true)} onManageModels={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "选择模型与思考强度" }));
    const pop = await screen.findByRole("dialog", { name: "模型与思考强度" });
    fireEvent.keyDown(await within(pop).findByRole("menuitem", { name: /anthropic/ }), { key: "ArrowRight" });
    const leaf = await screen.findByRole("menuitemradio", { name: /Claude Sonnet/ });
    act(() => { leaf.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(screen.queryByRole("menu", { name: "anthropic 模型" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "模型与思考强度" })).toBeInTheDocument();
  });
});
