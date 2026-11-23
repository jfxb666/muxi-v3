import type { WorkflowRunSnapshot } from "./contracts";
import { claimNextWorkflowStage, completeWorkflowStage, failWorkflowStage, getWorkflowRun } from "./workflow-service";
import { resolveWorkflowExecutor } from "./executor-registry-core";
export { registerWorkflowExecutor, resolveWorkflowExecutor } from "./executor-registry-core";
export type { WorkflowExecutorContext, WorkflowExecutorRegistration, WorkflowExecutorResult } from "./executor-registry-core";

export async function executeNextWorkflowStage(input:{runId:string;approved?:boolean;signal?:AbortSignal}):Promise<WorkflowRunSnapshot|null>{
 const before=getWorkflowRun(input.runId);
 if(!before)throw new Error("工作流不存在");
 const stage=claimNextWorkflowStage({runId:input.runId,approved:input.approved});
 if(!stage)return getWorkflowRun(input.runId);
 try{
  const registration=resolveWorkflowExecutor(before.workflowId,stage);
  const result=await registration.execute({run:before,stage,signal:input.signal??new AbortController().signal});
  return completeWorkflowStage({runId:input.runId,stageId:stage.id,artifacts:result.artifacts,validation:result.validation});
 }catch(error){
  failWorkflowStage({runId:input.runId,stageId:stage.id,error:error instanceof Error?error.message:"工作流阶段执行失败"});
  throw error;
 }
}
