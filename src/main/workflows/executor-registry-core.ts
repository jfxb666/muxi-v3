import type { WorkflowStageDefinition } from "./contracts";
export interface WorkflowExecutorContext {
 run: import("./contracts").WorkflowRunSnapshot;
 stage: WorkflowStageDefinition;
 signal: AbortSignal;
}
export interface WorkflowExecutorResult {
 artifacts: import("./contracts").WorkflowArtifactInput[];
 validation: import("./contracts").WorkflowValidationReport;
}
export interface WorkflowExecutorRegistration {
 workflowId: string;
 stageId: string;
 permission: WorkflowStageDefinition["permission"];
 risk: WorkflowStageDefinition["risk"];
 execute: (context:WorkflowExecutorContext)=>Promise<WorkflowExecutorResult>;
}
const EXECUTOR_KEY=/^[a-z][a-z0-9._-]{1,79}:[a-z][a-z0-9_-]{1,63}$/;
const FORBIDDEN_PERMISSIONS=new Set<WorkflowStageDefinition["permission"]>(["shell.execute"]);
const executors=new Map<string,WorkflowExecutorRegistration>();
const key=(workflowId:string,stageId:string)=>`${workflowId}:${stageId}`;
export function registerWorkflowExecutor(registration:WorkflowExecutorRegistration):()=>void {
 const id=key(registration.workflowId,registration.stageId);
 if(!EXECUTOR_KEY.test(id))throw new Error("工作流执行器标识无效");
 if(FORBIDDEN_PERMISSIONS.has(registration.permission))throw new Error("通用工作流内核不允许注册 shell.execute 权限");
 if(executors.has(id))throw new Error(`工作流阶段执行器重复注册：${id}`);
 executors.set(id,registration);
 return ()=>{if(executors.get(id)===registration)executors.delete(id);};
}
export function resolveWorkflowExecutor(workflowId:string,stage:WorkflowStageDefinition):WorkflowExecutorRegistration {
 const registration=executors.get(key(workflowId,stage.id));
 if(!registration)throw new Error(`没有注册工作流阶段执行器：${workflowId}:${stage.id}`);
 if(registration.permission!==stage.permission||registration.risk!==stage.risk)throw new Error("阶段声明的权限/风险与执行器注册不匹配");
 if(FORBIDDEN_PERMISSIONS.has(stage.permission))throw new Error("阶段请求了内核禁止的权限");
 return registration;
}
