export interface Project { id: string; name: string; rootPath: string; trusted?: boolean; needsTrust?: boolean }
export interface SessionSummary { id: string; projectId: string; name?: string; updatedAt: string; archived?: boolean }
export interface SlashCommandItem { name: string; description?: string; source: "builtin" | "extension" | "prompt" | "skill" }

export interface GeoAsset {
  assetId: string; taskId?: string; localPath?: string; companions?: string[]; compositeHash?: string;
  kind: "raster" | "vector" | "image" | "table" | "report" | "other";
  dataRole?: "quantitative" | "categorical" | "display_only" | "metadata";
  spatial?: {
    frame: "pixel" | "projected" | "geographic"; crs: string | null;
    width?: number; height?: number; pixelSize?: [number, number];
    bbox?: [number, number, number, number]; fileSize?: number; isCog?: boolean; blockBytes?: number;
    overviewLevels?: number[][]; bboxWgs84?: [number, number, number, number];
    parentTransform?: { parentId: string; affine: number[] };
  };
  spectral?: {
    bandCount: number; dtype: string; hasAlpha?: boolean; nodata?: number | null;
    validRatio?: number; displayRanges?: Array<[number, number] | null>; bandSemantics?: string[];
  };
  producedBy?: { tool: string; toolCallId: string; stepId?: string; args?: unknown };
  notes?: string;
}

export type CollaborationMode = "default" | "plan";

export type ChecklistStepStatus = "pending" | "in_progress" | "completed";
export interface ChecklistStep { step: string; status: ChecklistStepStatus; }
export interface ChecklistState { explanation?: string; plan: ChecklistStep[]; }

export interface UserInputOption { label: string; description: string; }
export interface UserInputQuestion {
  id: string; header: string; question: string;
  options: UserInputOption[]; isOther?: boolean;
}
export interface UserInputRequestPayload { kind: "rspi-user-input"; questions: UserInputQuestion[]; }
export interface UserInputResponsePayload { answers: Record<string, { answers: string[] }>; }

export interface ProposedPlanRecord { text: string; messageEntryId?: string; }

export type TaskStatus = "running" | "done" | "failed";
export interface TaskRecord { taskId: string; goal: string; status: TaskStatus; }
