import type { WorkflowRunSnapshot } from "./contracts";
import { claimNextWorkflowStage, completeWorkflowStage, failWorkflowStage, getWorkflowRun, getWorkflowStageDefinition, pauseWorkflowAwaitingDependencies, waitForWorkflowStageExecutor } from "./workflow-service";
import { resolveWorkflowExecutor } from "./executor-registry-core";
export { registerWorkflowExecutor, resolveWorkflowExecutor } from "./executor-registry-core";
export type { WorkflowExecutorContext, WorkflowExecutorRegistration, WorkflowExecutorResult } from "./executor-registry-core";

const activeDispatches = new Map<string, Promise<WorkflowRunSnapshot | null>>();

export async function executeNextWorkflowStage(input:{runId:string;approved?:boolean;expectedStageId?:string;signal?:AbortSignal}):Promise<WorkflowRunSnapshot|null>{
 const before=getWorkflowRun(input.runId);
 if(!before)throw new Error("工作流不存在");
 const targetStageId=input.expectedStageId??nextDependencyReadyStage(before)?.id??"";
 const definition=getWorkflowStageDefinition(input.runId,targetStageId);
 if(!definition)throw new Error("工作流阶段定义不存在");
 let registration: ReturnType<typeof resolveWorkflowExecutor>;
 try{
  registration=resolveWorkflowExecutor(before.workflowId,definition);
 }catch(error){
  const reason=error instanceof Error?error.message:"工作流阶段执行器不可用";
  return waitForWorkflowStageExecutor({runId:input.runId,stageId:definition.id,reason});
 }
 // Persist the user-consent gate only after a matching executor is known to exist.
 if((definition.risk!=="read_only"||definition.requiresApproval)&&input.approved!==true){
  try{claimNextWorkflowStage({runId:input.runId,approved:false,expectedStageId:definition.id});}
  catch(error){
   if(error instanceof Error&&error.message.includes("需要用户明确批准"))return getWorkflowRun(input.runId);
   throw error;
  }
  return getWorkflowRun(input.runId);
 }
 const stage=claimNextWorkflowStage({runId:input.runId,approved:input.approved,expectedStageId:definition.id});
 if(!stage)return getWorkflowRun(input.runId);
 try{
  const latest=getWorkflowRun(input.runId);
  if(!latest)throw new Error("工作流在阶段启动后消失");
  const result=await registration.execute({run:latest,stage,signal:input.signal??new AbortController().signal});
  return completeWorkflowStage({runId:input.runId,stageId:stage.id,artifacts:result.artifacts,validation:result.validation});
 }catch(error){
  const message=error instanceof Error?error.message:"工作流阶段执行失败";
  failWorkflowStage({runId:input.runId,stageId:stage.id,error:message});
  throw error;
 }
}

function nextDependencyReadyStage(run:WorkflowRunSnapshot) {
 const completed=new Set(run.stages.filter((stage)=>stage.status==="completed"||stage.status==="skipped").map((stage)=>stage.id));
 return run.stages.find((stage)=>
  (stage.status==="pending"||stage.status==="ready"||(stage.status==="blocked"&&stage.error==="该阶段需要用户明确批准后才能执行")) &&
  stage.dependsOn.every((dependency)=>completed.has(dependency))
 ) || null;
}

/**
 * Runs dependency-ready stages in order. High-risk stages are never auto-approved:
 * the dispatcher stops at the approval gate and only accepts an approval for the
 * exact next stage. A user-approved stage may be followed by safe read-only stages,
 * but approval is not carried forward to another stage.
 */
export function dispatchWorkflowRun(input:{runId:string;approvedStageId?:string;signal?:AbortSignal}):Promise<WorkflowRunSnapshot|null>{
 const active=activeDispatches.get(input.runId);
 if(active){
  if(input.approvedStageId)return active.then(()=>dispatchWorkflowRun(input));
  return active;
 }
 const task=(async()=>{
  let approval=input.approvedStageId;
  for(let step=0;step<64;step++){
   const before=getWorkflowRun(input.runId);
   if(!before)throw new Error("工作流不存在");
   if(["completed","completed_with_errors","failed","cancelled"].includes(before.status))return before;
   const next=nextDependencyReadyStage(before);
   if(!next)return pauseWorkflowAwaitingDependencies(input.runId);
   if(approval && approval!==next.id)throw new Error("审批阶段不是当前依赖就绪的下一阶段，请刷新工作流后重新确认");
   if(next.status==="blocked" && next.error!=="该阶段需要用户明确批准后才能执行")return before;
   try{
    const after=await executeNextWorkflowStage({runId:input.runId,approved:approval===next.id,expectedStageId:next.id,signal:input.signal});
    approval=undefined;
    if(!after)return getWorkflowRun(input.runId);
    const updated=after.stages.find((stage)=>stage.id===next.id);
    if(updated?.status==="completed")continue;
    if(updated?.status==="failed")continue;
    if(updated?.status==="blocked"&&updated.error!=="该阶段需要用户明确批准后才能执行")continue;
    return after;
   }catch(error){
    const current=getWorkflowRun(input.runId);
    const state=current?.stages.find((stage)=>stage.id===next.id);
    if(state?.status==="failed")continue;
    if(state?.status==="blocked"&&state.error!=="该阶段需要用户明确批准后才能执行")continue;
    if(state?.status==="blocked")return current;
    throw error;
   }
  }
  throw new Error("单次 dispatcher 推进超过 64 个阶段，已安全停止");
 })();
 activeDispatches.set(input.runId,task);
 void task.finally(()=>{if(activeDispatches.get(input.runId)===task)activeDispatches.delete(input.runId);}).catch(()=>undefined);
 return task;
}
