import type { InteractiveUiRequest, WireUiRequest } from "@rspi/protocol";
import { beforeEach, describe, expect, test } from "vitest";
import { parseUserInputRequest } from "@/dialogs/user-input-card";
import { useUiRequestStore } from "./ui-request-store.js";

const confirmReq = (id: string, title = id, message = id): InteractiveUiRequest =>
  ({ type: "extension_ui_request", id, method: "confirm", title, message });

describe("useUiRequestStore", () => {
  beforeEach(() => { useUiRequestStore.getState().resetSessionState(); });

  test("顺序入队、非阻断、重连去重、解锁与弹窗顺延", () => {
    const store = useUiRequestStore.getState();
    const u1 = confirmReq("u1", "允许执行 bash？", "ls -la");
    const u2: InteractiveUiRequest = { type: "extension_ui_request", id: "u2", method: "input", title: "输入区域名称" };

    store.receiveRequest(u1);
    expect(useUiRequestStore.getState()).toMatchObject({ pendingDialogs: [u1], activeModalId: null });
    store.openModal("u1");
    expect(useUiRequestStore.getState().activeModalId).toBe("u1");
    store.dismissModal();
    expect(useUiRequestStore.getState().activeModalId).toBeNull();

    // 重连重发 u1：去重、不遮屏、且清除旧提交锁
    store.setSubmitting("u1", true);
    store.receiveRequest(u1);
    expect(useUiRequestStore.getState().pendingDialogs).toHaveLength(1);
    expect(useUiRequestStore.getState().submittingIds.u1).toBeUndefined();

    store.receiveRequest(u2);
    store.openModal("u2");
    store.setSubmitting("u2", true);
    store.resolveRequest("u2");
    expect(useUiRequestStore.getState()).toMatchObject({ pendingDialogs: [u1], activeModalId: "u1", submittingIds: {} });

    store.resolveRequest("u1");
    expect(useUiRequestStore.getState()).toMatchObject({ pendingDialogs: [], activeModalId: null });

    store.receiveRequest(u1);
    store.setSubmitting("u1", true);
    store.clearPendingDialogs();
    expect(useUiRequestStore.getState()).toMatchObject({ pendingDialogs: [], activeModalId: null, submittingIds: {} });
  });

  test("处理 notify / setStatus / setWidget / set_editor_text 且不污染 pendingDialogs", () => {
    const store = useUiRequestStore.getState();
    const events: WireUiRequest[] = [
      { type: "extension_ui_request", id: "n1", method: "notify", message: "上传完成", notifyType: "info" },
      { type: "extension_ui_request", id: "s1", method: "setStatus", statusKey: "mode", statusText: "/plan 只读" },
      { type: "extension_ui_request", id: "w1", method: "setWidget", widgetKey: "progress", widgetLines: ["步骤 1/3"], widgetPlacement: "aboveEditor" },
      { type: "extension_ui_request", id: "e1", method: "set_editor_text", text: "/plan " },
    ];
    for (const r of events) store.receiveRequest(r);
    expect(useUiRequestStore.getState()).toMatchObject({
      pendingDialogs: [], statuses: { mode: "/plan 只读" },
      widgets: { progress: { lines: ["步骤 1/3"], placement: "aboveEditor" } },
      editorPrefill: { text: "/plan " },
    });
    expect(useUiRequestStore.getState().notifications[0]).toMatchObject({ message: "上传完成", level: "info" });

    store.receiveRequest({ type: "extension_ui_request", id: "s2", method: "setStatus", statusKey: "mode" });
    store.receiveRequest({ type: "extension_ui_request", id: "w2", method: "setWidget", widgetKey: "progress" });
    store.consumeEditorPrefill();
    expect(useUiRequestStore.getState()).toMatchObject({ statuses: {}, widgets: {}, editorPrefill: null });
  });

  test("parseUserInputRequest 精确识别结构化澄清请求并忽略普通 editor 或非法载荷", () => {
    const valid = parseUserInputRequest({
      type: "extension_ui_request", id: "q1", method: "editor", title: "需要确认方案细节",
      prefill: JSON.stringify({
        kind: "rspi-user-input",
        questions: [{ id: "scope", header: "范围", question: "分析范围是哪里？", options: [{ label: "全幅 (Recommended)", description: "覆盖整景影像" }] }],
      }),
    });
    expect(valid).toEqual({
      kind: "rspi-user-input",
      questions: [{ id: "scope", header: "范围", question: "分析范围是哪里？", options: [{ label: "全幅 (Recommended)", description: "覆盖整景影像" }], isOther: true }],
    });
    expect(parseUserInputRequest({ type: "extension_ui_request", id: "e1", method: "editor", title: "普通编辑", prefill: "plain text" })).toBeNull();
    expect(parseUserInputRequest({ type: "extension_ui_request", id: "e2", method: "editor", title: "其他 JSON", prefill: '{"kind":"other"}' })).toBeNull();
    expect(parseUserInputRequest({ type: "extension_ui_request", id: "s1", method: "select", title: "选择", options: ["A", "B"] })).toBeNull();
    expect(parseUserInputRequest(confirmReq("c1", "确认", "继续？"))).toBeNull();
  });
});
