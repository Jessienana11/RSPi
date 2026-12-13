import { expectTypeOf, test } from "vitest";
import type {
  ChecklistState, ChecklistStep, ChecklistStepStatus, CollaborationMode, GeoAsset,
  InteractiveUiRequest, PermissionMode, ProposedPlanRecord, RspiEntry, SessionListItem,
  SessionState, TaskRecord, TaskStatus, ThinkingLevel, UserInputOption, UserInputQuestion,
  UserInputRequestPayload, UserInputResponsePayload, WsClientMessage, WsServerMessage,
} from "./index.js";

test("协议条目、WS 帧、命令与状态类型契约", () => {
  expectTypeOf<Extract<RspiEntry, { customType: "rspi-plan" }>>().toBeNever();
  expectTypeOf<Extract<RspiEntry, { customType: "rspi-asset" }>["data"]>().toEqualTypeOf<GeoAsset>();
  expectTypeOf<Extract<RspiEntry, { customType: "rspi-task" }>["data"]>().toEqualTypeOf<{ taskId: string; goal?: string; status: TaskStatus }>();
  expectTypeOf<Extract<RspiEntry, { customType: "rspi-mode" }>["data"]>().toEqualTypeOf<{ mode: CollaborationMode }>();
  expectTypeOf<Extract<RspiEntry, { customType: "rspi-checklist" }>["data"]>().toEqualTypeOf<ChecklistState>();
  expectTypeOf<Extract<RspiEntry, { customType: "rspi-proposed-plan" }>["data"]>().toEqualTypeOf<ProposedPlanRecord>();
  expectTypeOf<Extract<RspiEntry, { customType: "rspi-permission" }>["data"]>().toEqualTypeOf<{ mode: PermissionMode }>();
  expectTypeOf<RspiEntry["type"]>().toEqualTypeOf<"custom">();

  expectTypeOf<CollaborationMode>().toEqualTypeOf<"default" | "plan">();
  expectTypeOf<ChecklistStepStatus>().toEqualTypeOf<"pending" | "in_progress" | "completed">();
  expectTypeOf<ChecklistState["plan"]>().toEqualTypeOf<ChecklistStep[]>();
  expectTypeOf<TaskStatus>().toEqualTypeOf<"running" | "done" | "failed">();
  expectTypeOf<TaskRecord>().toEqualTypeOf<{ taskId: string; goal: string; status: TaskStatus }>();
  expectTypeOf<UserInputQuestion["options"]>().toEqualTypeOf<UserInputOption[]>();
  expectTypeOf<UserInputRequestPayload>().toEqualTypeOf<{ kind: "rspi-user-input"; questions: UserInputQuestion[] }>();
  expectTypeOf<UserInputResponsePayload>().toEqualTypeOf<{ answers: Record<string, { answers: string[] }> }>();

  type EventFrame = Extract<WsServerMessage, { type: "event" }>;
  type Delta = Extract<Extract<EventFrame["payload"], { type: "message_update" }>["assistantMessageEvent"], { type: "text_delta" }>;
  expectTypeOf<EventFrame["seq"]>().toBeNumber();
  expectTypeOf<Delta["delta"]>().toBeString();
  expectTypeOf<Extract<"partial", keyof Delta>>().toBeNever();

  expectTypeOf<{ type: "prompt"; text: string; files: string[]; mode: "followUp" }>().toExtend<WsClientMessage>();
  expectTypeOf<Extract<"attachments", keyof Extract<WsClientMessage, { type: "prompt" }>>>().toBeNever();
  expectTypeOf<Extract<"remoteRefs", keyof GeoAsset>>().toBeNever();
  expectTypeOf<{ type: "set_thinking_level"; level: ThinkingLevel }>().toExtend<WsClientMessage>();
  expectTypeOf<{ type: "set_permission_mode"; mode: PermissionMode }>().toExtend<WsClientMessage>();
  expectTypeOf<{ type: "set_collaboration_mode"; mode: CollaborationMode }>().toExtend<WsClientMessage>();
  expectTypeOf<{ type: "ui_response"; response: { type: "extension_ui_response"; id: string; cancelled: true } }>().toExtend<WsClientMessage>();
  expectTypeOf<{ type: "ui_response"; response: { type: "extension_ui_response"; id: string } }>().not.toExtend<WsClientMessage>();

  expectTypeOf<SessionState["pendingUiCount"]>().toEqualTypeOf<number | undefined>();
  expectTypeOf<SessionState["thinkingLevel"]>().toEqualTypeOf<ThinkingLevel | undefined>();
  expectTypeOf<SessionState["availableThinkingLevels"]>().toEqualTypeOf<ThinkingLevel[] | undefined>();
  expectTypeOf<SessionState["permissionMode"]>().toEqualTypeOf<PermissionMode | undefined>();
  expectTypeOf<SessionState["collaborationMode"]>().toEqualTypeOf<CollaborationMode | undefined>();
  expectTypeOf<SessionListItem["state"]>().toEqualTypeOf<SessionState>();
  expectTypeOf<InteractiveUiRequest["method"]>().toEqualTypeOf<"select" | "confirm" | "input" | "editor">();
});
