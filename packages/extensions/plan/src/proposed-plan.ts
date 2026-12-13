import { splitProposedPlanBlocks } from "@rspi/protocol";

export function extractProposedPlan(text: string): string | undefined {
  return splitProposedPlanBlocks([text])[0].findLast((part) => part.kind === "plan")?.text;
}
