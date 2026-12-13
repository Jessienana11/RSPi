import type { InteractiveUiRequest, RpcExtensionUIResponse, UserInputRequestPayload } from "@rspi/protocol";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { useUiRequestStore } from "@/stores/ui-request-store";
import { InlineUiRequestList } from "./inline-ui-request.js";
import { UiRequestModal } from "./ui-request-modal.js";

const receive = (req: InteractiveUiRequest) => useUiRequestStore.getState().receiveRequest(req);
const renderBoth = (onRespond: (r: RpcExtensionUIResponse) => boolean) =>
  render(<><InlineUiRequestList onRespond={onRespond} /><UiRequestModal onRespond={onRespond} /></>);

describe("non-blocking approval & user input clarification cards", () => {
  beforeEach(() => {
    useUiRequestStore.getState().resetSessionState();
  });

  test("内联审批支持允许/拒绝/防重复提交、放大弹窗无后端文案且 ui_resolved 同步清除", async () => {
    const user = userEvent.setup();
    const responses: RpcExtensionUIResponse[] = [];
    const onRespond = vi.fn((r: RpcExtensionUIResponse) => { responses.push(r); useUiRequestStore.getState().setSubmitting(r.id, true); return true; });

    receive({ type: "extension_ui_request", id: "b1", method: "confirm", title: "允许执行 bash？", message: "rm -rf outputs/tmp" });
    renderBoth(onRespond);
    expect(screen.queryByRole("dialog")).toBeNull();
    const allow = within(screen.getByTestId("inline-ui-requests")).getByRole("button", { name: /允许/ });
    await user.click(allow);
    expect(responses).toEqual([{ type: "extension_ui_response", id: "b1", confirmed: true }]);
    expect(allow).toBeDisabled();

    act(() => {
      useUiRequestStore.getState().resolveRequest("b1");
      receive({ type: "extension_ui_request", id: "w2", method: "confirm", title: "允许写入？", message: "outputs/t1/notes.txt" });
    });
    await user.click(screen.getByRole("button", { name: "放大查看" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByText(/断线重连后会自动恢复/)).toBeNull();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /拒绝/ }));
    expect(responses.at(-1)).toEqual({ type: "extension_ui_response", id: "w2", confirmed: false });

    act(() => useUiRequestStore.getState().resolveRequest("w2"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("允许写入？")).toBeNull();
  });

  test("普通 select 支持选项提交与取消", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn(() => true);
    receive({ type: "extension_ui_request", id: "sel-1", method: "select", title: "选择重采样方法", options: ["nearest", "bilinear"] });
    render(<InlineUiRequestList onRespond={onRespond} />);
    await user.click(screen.getByRole("button", { name: "bilinear" }));
    expect(onRespond).toHaveBeenCalledWith({ type: "extension_ui_response", id: "sel-1", value: "bilinear" });
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(onRespond).toHaveBeenLastCalledWith({ type: "extension_ui_response", id: "sel-1", cancelled: true });
  });

  test("UserInputCard 支持多题页签切换、推荐标识、其他自定义输入、Inline/Modal 草稿同步与 JSON 提交", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn<(r: RpcExtensionUIResponse) => boolean>(() => true);
    const payload: UserInputRequestPayload = {
      kind: "rspi-user-input",
      questions: [
        {
          id: "method",
          header: "提取方法",
          question: "倾向采用哪种水体提取方法？",
          options: [
            { label: "MNDWI 阈值法 (Recommended)", description: "适合绿光与短波红外清晰的光学影像" },
            { label: "NDWI 阈值法", description: "仅使用绿光与近红外波段" },
          ],
          isOther: true,
        },
        {
          id: "output",
          header: "输出格式",
          question: "需要输出哪种结果文件？",
          options: [
            { label: "GeoJSON 矢量", description: "便于地图叠加与面积统计" },
            { label: "二值 GeoTIFF", description: "保留像元级掩膜" },
          ],
          isOther: true,
        },
      ],
    };
    receive({
      type: "extension_ui_request",
      id: "ui-clarify",
      method: "editor",
      title: "需要确认方案细节",
      prefill: JSON.stringify(payload),
    });
    renderBoth(onRespond);

    const card = screen.getByRole("region", { name: "需要澄清" });
    expect(card.querySelector('[data-icon="HelpCircle"]')).not.toBeNull();
    expect(within(card).getByText("推荐")).toBeVisible();
    expect(within(card).getByText("适合绿光与短波红外清晰的光学影像")).toBeVisible();

    const submitBtn = within(card).getByRole("button", { name: "提交回答" });
    expect(submitBtn).toBeDisabled();

    // 选择第一题推荐项后自动推进到第二题
    await user.click(within(card).getByRole("radio", { name: /MNDWI 阈值法/ }));
    expect(within(card).getByText("需要输出哪种结果文件？")).toBeVisible();
    expect(within(card).getByText("已答 1/2")).toBeVisible();
    expect(submitBtn).toBeDisabled();

    // 第二题选「其他」：空输入时提交禁用，输入自定义内容后启用，并同步到放大弹窗
    await user.click(within(card).getByRole("radio", { name: /其他/ }));
    const customInput = within(card).getByLabelText("输出格式 自定义输入");
    expect(submitBtn).toBeDisabled();
    await user.type(customInput, "同时输出 GeoJSON 与统计表");
    expect(within(card).getByText("已答 2/2")).toBeVisible();
    expect(submitBtn).toBeEnabled();

    // 切回第一题确认已选状态仍保持，再点放大查看提交
    await user.click(within(card).getByRole("tab", { name: /1\.\s*提取方法/ }));
    expect(within(card).getByRole("radio", { name: /MNDWI 阈值法/ })).toHaveAttribute("aria-checked", "true");

    await user.click(within(card).getByRole("button", { name: "放大查看" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("需要澄清")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "提交回答" }));

    expect(onRespond).toHaveBeenCalledTimes(1);
    const call = onRespond.mock.calls[0][0] as Extract<RpcExtensionUIResponse, { value: string }>;
    expect(call).toMatchObject({ type: "extension_ui_response", id: "ui-clarify" });
    expect(JSON.parse(call.value)).toEqual({
      answers: {
        method: { answers: ["MNDWI 阈值法 (Recommended)"] },
        output: { answers: ["同时输出 GeoJSON 与统计表"] },
      },
    });
  });

  test("input/editor 支持提交与取消，且 Inline 与 Modal 双向同步草稿并在多弹窗切换间互不串扰", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn(() => true);
    receive({ type: "extension_ui_request", id: "req-in", method: "input", title: "输入参数名", placeholder: "请输入参数" });
    receive({ type: "extension_ui_request", id: "req-ed", method: "editor", title: "编辑脚本", prefill: "a" });
    renderBoth(onRespond);

    await user.type(screen.getByPlaceholderText("请输入参数"), "band_nir");
    expect(useUiRequestStore.getState().draftValues["req-in"]).toBe("band_nir");

    await user.click(screen.getAllByRole("button", { name: "放大查看" })[0]);
    const modalIn = within(screen.getByRole("dialog")).getByPlaceholderText("请输入参数");
    expect(modalIn).toHaveValue("band_nir");
    await user.type(modalIn, "_v2");
    act(() => useUiRequestStore.getState().dismissModal());
    expect(screen.getByPlaceholderText("请输入参数")).toHaveValue("band_nir_v2");

    const inlineTa = screen.getAllByRole("textbox").find((el) => el.tagName === "TEXTAREA")!;
    await user.type(inlineTa, "1");
    await user.click(screen.getAllByRole("button", { name: "放大查看" })[1]);
    expect(within(screen.getByRole("dialog")).getAllByRole("textbox").find((el) => el.tagName === "TEXTAREA")).toHaveValue("a1");

    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "上一项" }));
    expect(within(screen.getByRole("dialog")).getByPlaceholderText("请输入参数")).toHaveValue("band_nir_v2");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "提交" }));
    expect(onRespond).toHaveBeenCalledWith({ type: "extension_ui_response", id: "req-in", value: "band_nir_v2" });

    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "下一项" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "取消" }));
    expect(onRespond).toHaveBeenLastCalledWith({ type: "extension_ui_response", id: "req-ed", cancelled: true });
  });
});
