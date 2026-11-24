import { describe, expect, it } from "vitest";
import { validateWorkflowDefinition } from "../src/main/workflows/contracts";
import { SHORT_DRAMA_BATCH_WORKFLOW } from "../src/main/workflows/short-drama-batch/workflow";
describe("workflow contracts", () => {
 it("keeps short-drama stages in a domain module", () => {
  expect(SHORT_DRAMA_BATCH_WORKFLOW.domain).toBe("short-drama");
  expect(SHORT_DRAMA_BATCH_WORKFLOW.stages.map((s) => s.id)).toEqual(["inventory","ocr","audio-index","story-understanding","duration-solver","audio-snap","validate-iterate","draft-build","jianying-export","human-review"]);
  expect(SHORT_DRAMA_BATCH_WORKFLOW.stages.find((s) => s.id === "story-understanding")?.risk).toBe("external");
 });
 it("rejects duplicate IDs and dependency cycles", () => {
  const base = { id: "test.workflow", version: "1", title: "test", domain: "test", stages: [
   { id: "stage-a", title: "A", permission: "project.read", risk: "read_only", dependsOn: ["stage-b"] },
   { id: "stage-b", title: "B", permission: "project.read", risk: "read_only", dependsOn: ["stage-a"] },
  ] };
  expect(() => validateWorkflowDefinition(base)).toThrow(/循环/);
  expect(() => validateWorkflowDefinition({ ...base, stages: [base.stages[0], base.stages[0]] })).toThrow(/重复/);
 });
 it("requires explicit approval on mutating stages", () => {
  expect(() => validateWorkflowDefinition({ id:"test.workflow", version:"1", title:"test", domain:"test", stages:[{ id:"write-stage", title:"write", permission:"artifact.write", risk:"local_write" }] })).toThrow(/requiresApproval/);
 });
});
