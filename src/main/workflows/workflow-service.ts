import { randomUUID } from "node:crypto";
import { verifyWorkflowArtifactReference } from "./artifact-store";
import { getDatabase } from "../database/connection";
import { inImmediateTransaction } from "../database/transaction";
import { validateWorkflowDefinition, type WorkflowArtifactInput, type WorkflowDefinition, type WorkflowRunSnapshot, type WorkflowRunStatus, type WorkflowStageDefinition, type WorkflowStageSnapshot, type WorkflowStageStatus, type WorkflowValidationReport } from "./contracts";

type RunRow = { id:string; project_id:string; workflow_id:string; workflow_version:string; title:string; status:WorkflowRunStatus; definition_json:string; current_stage_id:string|null; created_at:string; updated_at:string };
type StageRow = { id:string; stage_id:string; title:string; status:WorkflowStageStatus; stage_order:number; definition_json:string; attempt:number; started_at:string|null; finished_at:string|null; error:string|null; validation_json:string|null };
type ArtifactRow = { id:string; stage_id:string; artifact_key:string; uri:string; media_type:string; sha256:string|null; source_fingerprint:string|null; stage_config_hash:string|null; producer_version:string|null; size_bytes:number|null; metadata_json:string };
const TERMINAL: WorkflowRunStatus[] = ["completed","completed_with_errors","failed","cancelled"];
/**
 * "等待人工批准"这条文案同时承担状态语义：dispatcher 与自动调度驱动器都靠它区分
 * "卡在审批"和"卡在失败/依赖"。集中成一个常量，避免改文案时两处判断悄悄失配。
 */
export const STAGE_APPROVAL_REQUIRED_MESSAGE = "该阶段需要用户明确批准后才能执行";
const json = <T>(value:string|null, fallback:T):T => { try { return value ? JSON.parse(value) as T : fallback; } catch { return fallback; } };

function appendEvent(runId:string, type:string, stageId:string|null, message:string, payload:unknown = {}):void {
 const db=getDatabase();
 const row=db.prepare("SELECT COALESCE(MAX(sequence),0) AS n FROM workflow_events WHERE run_id=?").get(runId) as {n:number};
 db.prepare("INSERT INTO workflow_events (id,run_id,sequence,event_type,stage_id,message,payload_json) VALUES (?,?,?,?,?,?,?)")
  .run(randomUUID(),runId,row.n+1,type,stageId,message.slice(0,1000),JSON.stringify(payload));
}

/** 供 dispatcher / 自动调度驱动器记录审计事件；事件按 run 内序号追加。 */
export function appendWorkflowEvent(runId:string,type:string,stageId:string|null,message:string,payload:unknown={}):void {
 appendEvent(runId,type,stageId,message,payload);
}
function toStage(row:StageRow, artifacts:ArtifactRow[]):WorkflowStageSnapshot {
 return { id:row.stage_id,title:row.title,dependsOn:json<WorkflowStageDefinition>(row.definition_json,{} as WorkflowStageDefinition).dependsOn??[],status:row.status,attempt:row.attempt,startedAt:row.started_at,finishedAt:row.finished_at,error:row.error,
  validation:json<WorkflowValidationReport|null>(row.validation_json,null),
  artifacts:artifacts.map(a=>({key:a.artifact_key,uri:a.uri,mediaType:a.media_type,...(a.sha256?{sha256:a.sha256}:{}),...(a.source_fingerprint?{sourceFingerprint:a.source_fingerprint}:{}),...(a.stage_config_hash?{stageConfigHash:a.stage_config_hash}:{}),...(a.producer_version?{producerVersion:a.producer_version}:{}),...(a.size_bytes===null?{}:{sizeBytes:a.size_bytes}),producerStageId:row.stage_id,metadata:json<Record<string,unknown>>(a.metadata_json,{})})) };
}
export function createWorkflowRun(input:{projectId:string;definition:WorkflowDefinition}):WorkflowRunSnapshot {
 const definition=validateWorkflowDefinition(input.definition), db=getDatabase();
 if (!db.prepare("SELECT id FROM projects WHERE id=?").get(input.projectId)) throw new Error("项目不存在");
 if (db.prepare("SELECT id FROM workflow_runs WHERE project_id=? AND status IN ('queued','running','paused') LIMIT 1").get(input.projectId)) throw new Error("当前项目已有未结束的工作流");
 const id=randomUUID(), now=new Date().toISOString();
 db.exec("BEGIN IMMEDIATE");
 try {
  db.prepare("INSERT INTO workflow_runs (id,project_id,workflow_id,workflow_version,title,status,definition_json,created_at,updated_at) VALUES (?,?,?,?,?,'queued',?,?,?)")
   .run(id,input.projectId,definition.id,definition.version,definition.title,JSON.stringify(definition),now,now);
  const insert=db.prepare("INSERT INTO workflow_stages (id,run_id,stage_id,title,stage_order,status,definition_json) VALUES (?,?,?,?,?,'pending',?)");
  definition.stages.forEach((s,i)=>insert.run(randomUUID(),id,s.id,s.title,i,JSON.stringify(s)));
  appendEvent(id,"run.created",null,"工作流已创建",{workflowId:definition.id,version:definition.version,stageCount:definition.stages.length});
  db.exec("COMMIT");
 } catch(error) { db.exec("ROLLBACK"); throw error; }
 return getWorkflowRun(id)!;
}
export function getWorkflowStageDefinition(runId:string,stageId:string):WorkflowStageDefinition|null {
 const row=getDatabase().prepare("SELECT definition_json FROM workflow_stages WHERE run_id=? AND stage_id=?").get(runId,stageId) as {definition_json:string}|undefined;
 if(!row)return null;
 return json<WorkflowStageDefinition|null>(row.definition_json,null);
}

/**
 * 工作流运行状态迁移：必须说明允许从哪些状态来。
 *
 * 这些写入原本是一个个裸 UPDATE —— 恢复扫描、用户暂停、阶段失败可能同时在场，
 * 谁最后写谁说了算，于是「已完成」可能被改回「运行中」。条件更新把这件事变成
 * 一次比较：读到的状态不再是期望值时，这次迁移直接不生效。
 */
function setRunStatus(runId: string, to: string, from: string[], now: string): boolean {
  const db = getDatabase();
  const placeholders = from.map(() => "?").join(", ");
  const result = db.prepare("UPDATE workflow_runs SET status=?,updated_at=? WHERE id=? AND status IN (" + placeholders + ")").run(to, now, runId, ...from);
  return Number(result.changes) === 1;
}
export function waitForWorkflowStageExecutor(input:{runId:string;stageId:string;reason:string}):WorkflowRunSnapshot {
 const db=getDatabase();
 return inImmediateTransaction(db,()=>{
  const row=db.prepare("SELECT status,error FROM workflow_stages WHERE run_id=? AND stage_id=?").get(input.runId,input.stageId) as {status:WorkflowStageStatus;error:string|null}|undefined;
  if(!row)throw new Error("工作流阶段不存在");
  if(row.status==="running")throw new Error("执行中的阶段不能等待执行器注册");
  if(row.status!=="completed"&&row.status!=="failed"&&row.status!=="skipped"){
   const reason=input.reason.slice(0,1000);
   const changed=row.status!=="pending"||row.error!==reason;
   db.prepare("UPDATE workflow_stages SET status='pending',error=? WHERE run_id=? AND stage_id=? AND status IN ('pending','ready','blocked')").run(reason,input.runId,input.stageId);
   setRunStatus(input.runId,"paused",["queued","running"],new Date().toISOString());
   if(changed)appendEvent(input.runId,"stage.executor_missing",input.stageId,"阶段等待执行器注册，未启动执行",{reason:reason.slice(0,500)});
  }
  const run=getWorkflowRun(input.runId);
  if(!run)throw new Error("工作流不存在");
  return run;
 });
}

export function getWorkflowRun(runId:string):WorkflowRunSnapshot|null {
 const db=getDatabase(), run=db.prepare("SELECT * FROM workflow_runs WHERE id=?").get(runId) as RunRow|undefined;
 if(!run)return null;
 const stages=db.prepare("SELECT * FROM workflow_stages WHERE run_id=? ORDER BY stage_order").all(runId) as StageRow[];
 const artifacts=db.prepare("SELECT * FROM workflow_artifacts WHERE run_id=? ORDER BY created_at").all(runId) as ArtifactRow[];
 return {id:run.id,projectId:run.project_id,workflowId:run.workflow_id,workflowVersion:run.workflow_version,title:run.title,status:run.status,createdAt:run.created_at,updatedAt:run.updated_at,currentStageId:run.current_stage_id,stages:stages.map(s=>toStage(s,artifacts.filter(a=>a.stage_id===s.stage_id)))};
}
export function listWorkflowRuns(projectId:string,limit=30):WorkflowRunSnapshot[] {
 const rows=getDatabase().prepare("SELECT id FROM workflow_runs WHERE project_id=? ORDER BY created_at DESC LIMIT ?").all(projectId,Math.max(1,Math.min(100,Math.floor(limit)))) as {id:string}[];
 return rows.map(r=>getWorkflowRun(r.id)).filter((r):r is WorkflowRunSnapshot=>r!==null);
}
export function claimNextWorkflowStage(input:{runId:string;approved?:boolean;expectedStageId?:string}):WorkflowStageDefinition|null {
 const db=getDatabase();
 const outcome=inImmediateTransaction(db,():{claimed:WorkflowStageDefinition|null;blocked:string|null}=>{
  const run=db.prepare("SELECT * FROM workflow_runs WHERE id=?").get(input.runId) as RunRow|undefined;
  if(!run)throw new Error("工作流不存在"); if(TERMINAL.includes(run.status))throw new Error("工作流已结束");
  const definition=validateWorkflowDefinition(json<WorkflowDefinition>(run.definition_json,{} as WorkflowDefinition));
  const rows=db.prepare("SELECT * FROM workflow_stages WHERE run_id=? ORDER BY stage_order").all(input.runId) as StageRow[];
  const done=new Set(rows.filter(s=>s.status==="completed"||s.status==="skipped").map(s=>s.stage_id));
  const row=rows.find(s=>{
   if(input.expectedStageId && s.stage_id!==input.expectedStageId)return false;
   const eligible=s.status==="pending"||s.status==="ready"||(s.status==="blocked"&&input.approved===true&&s.error===STAGE_APPROVAL_REQUIRED_MESSAGE);
   if(!eligible)return false;
   const stage=definition.stages.find(item=>item.id===s.stage_id);
   return !!stage && stage.dependsOn.every(dep=>done.has(dep));
  });
  if(!row)return {claimed:null,blocked:null};
  const stage=definition.stages.find(s=>s.id===row.stage_id)!;
  if(row.attempt>stage.retryLimit){
   const message=`阶段已达到最大执行尝试次数（${stage.retryLimit+1}），必须先检查失败原因并失效该阶段后再重新执行`;
   db.prepare("UPDATE workflow_stages SET status='blocked',error=? WHERE run_id=? AND stage_id=? AND status IN ('pending','ready')").run(message,input.runId,row.stage_id);
   setRunStatus(input.runId,"paused",["queued","running"],new Date().toISOString());
   appendEvent(input.runId,"stage.retry_limit_reached",row.stage_id,message,{attempt:row.attempt,retryLimit:stage.retryLimit});
   return {claimed:null,blocked:message};
  }
  if((stage.risk!=="read_only"||stage.requiresApproval)&&input.approved!==true){
   db.prepare("UPDATE workflow_stages SET status='blocked',error=? WHERE run_id=? AND stage_id=? AND status IN ('pending','ready')").run(STAGE_APPROVAL_REQUIRED_MESSAGE,input.runId,row.stage_id);
   setRunStatus(input.runId,"paused",["queued","running"],new Date().toISOString());
   appendEvent(input.runId,"stage.blocked",row.stage_id,"高风险阶段等待用户批准",{risk:stage.risk,permission:stage.permission});
   return {claimed:null,blocked:"该阶段需要用户明确批准后才能执行"};
  }
  const now=new Date().toISOString();
  // Conditional UPDATE: a second dispatcher that read the same row loses here instead of double-running the stage.
  const claimed=db.prepare("UPDATE workflow_stages SET status='running',attempt=attempt+1,started_at=?,finished_at=NULL,error=NULL WHERE run_id=? AND stage_id=? AND status IN ('pending','ready','blocked')").run(now,input.runId,row.stage_id);
  if(Number(claimed.changes)!==1)return {claimed:null,blocked:null};
  setRunStatus(input.runId,"running",["queued","running","paused","failed"],now);
  db.prepare("UPDATE workflow_runs SET current_stage_id=? WHERE id=?").run(row.stage_id,input.runId);
  appendEvent(input.runId,"stage.started",row.stage_id,"阶段开始执行",{attempt:row.attempt+1,permission:stage.permission,risk:stage.risk});
  return {claimed:stage,blocked:null};
 });
 if(outcome.blocked)throw new Error(outcome.blocked);
 return outcome.claimed;
}
export async function completeWorkflowStage(input:{runId:string;stageId:string;artifacts?:WorkflowArtifactInput[];validation?:WorkflowValidationReport}):Promise<WorkflowRunSnapshot> {
 const db=getDatabase(), row=db.prepare("SELECT * FROM workflow_stages WHERE run_id=? AND stage_id=?").get(input.runId,input.stageId) as StageRow|undefined;
 if(!row||row.status!=="running")throw new Error("阶段不处于执行中状态");
 const definition=json<WorkflowStageDefinition>(row.definition_json,{} as WorkflowStageDefinition), artifacts=input.artifacts??[], keys=new Set(artifacts.map(a=>a.key));
 if(keys.size!==artifacts.length)throw new Error("阶段产物 key 重复");
 for(const output of definition.outputs)if(output.required&&!keys.has(output.key))throw new Error(`阶段缺少必需产物：${output.key}`);
 for(const a of artifacts){
  if(a.producerStageId!==input.stageId||!a.uri||a.uri.length>2000||!a.sha256||!a.sourceFingerprint||!a.stageConfigHash||!a.producerVersion||typeof a.sizeBytes!=="number"||!Number.isSafeInteger(a.sizeBytes)||a.sizeBytes<0)throw new Error("产物引用缺少完整完整性/来源信息");
  const output=definition.outputs.find(candidate=>candidate.key===a.key);
  if(!output||output.mediaType!==a.mediaType)throw new Error(`阶段产物声明不匹配：${a.key}`);
  const stored=db.prepare("SELECT uri,media_type,sha256,source_fingerprint,stage_config_hash,producer_version,size_bytes FROM workflow_artifacts WHERE run_id=? AND stage_id=? AND artifact_key=?").get(input.runId,input.stageId,a.key) as {uri:string;media_type:string;sha256:string|null;source_fingerprint:string|null;stage_config_hash:string|null;producer_version:string|null;size_bytes:number|null}|undefined;
  if(!stored||stored.uri!==a.uri||stored.media_type!==a.mediaType||stored.sha256!==a.sha256||stored.source_fingerprint!==a.sourceFingerprint||stored.stage_config_hash!==a.stageConfigHash||stored.producer_version!==a.producerVersion||stored.size_bytes!==a.sizeBytes)throw new Error(`产物尚未由本地 Artifact Store 持久化：${a.key}`);
  if(!await verifyWorkflowArtifactReference({runId:input.runId,stageId:input.stageId,key:a.key,uri:a.uri,sha256:a.sha256,sizeBytes:a.sizeBytes}))throw new Error(`产物文件缺失或 SHA-256 校验失败：${a.key}`);
 }
 if(definition.requiresValidation&&(!input.validation||input.validation.status!=="PASS"||input.validation.checks.length===0||input.validation.checks.some(check=>!check.passed)))throw new Error("该阶段必须先通过独立验证器的全部检查，才能标记完成");
 const now=new Date().toISOString(); db.exec("BEGIN IMMEDIATE");
 try {
  db.prepare("UPDATE workflow_stages SET status='completed',finished_at=?,error=NULL,validation_json=? WHERE run_id=? AND stage_id=? AND status='running'").run(now,input.validation?JSON.stringify(input.validation):null,input.runId,input.stageId);
  const counts=db.prepare("SELECT SUM(CASE WHEN status NOT IN ('completed','skipped') THEN 1 ELSE 0 END) AS remaining,SUM(CASE WHEN status IN ('failed','blocked') THEN 1 ELSE 0 END) AS failed FROM workflow_stages WHERE run_id=?").get(input.runId) as {remaining:number;failed:number};
  const status:WorkflowRunStatus=counts.remaining===0?(counts.failed>0?"completed_with_errors":"completed"):"running";
  setRunStatus(input.runId,status,["running"],now);
  appendEvent(input.runId,"stage.completed",input.stageId,"阶段完成并通过验证",{artifactCount:artifacts.length,validation:input.validation??null});
  db.exec("COMMIT");
 } catch(error){db.exec("ROLLBACK");throw error;}
 return getWorkflowRun(input.runId)!;
}
export function failWorkflowStage(input:{runId:string;stageId:string;error:string}):WorkflowRunSnapshot {
 const db=getDatabase();
 return inImmediateTransaction(db,()=>{
  const row=db.prepare("SELECT status,attempt FROM workflow_stages WHERE run_id=? AND stage_id=?").get(input.runId,input.stageId) as {status:WorkflowStageStatus;attempt:number}|undefined;
  if(!row||row.status!=="running")throw new Error("阶段不处于执行中状态");
  const now=new Date().toISOString(), message=input.error.slice(0,1000);
  const changed=db.prepare("UPDATE workflow_stages SET status='failed',finished_at=?,error=? WHERE run_id=? AND stage_id=? AND status='running'").run(now,message,input.runId,input.stageId);
  if(Number(changed.changes)!==1)throw new Error("阶段状态已变化，无法记录失败");
  setRunStatus(input.runId,"paused",["running"],now);
  appendEvent(input.runId,"stage.failed",input.stageId,message,{attempt:row.attempt});
  const run=getWorkflowRun(input.runId);
  if(!run)throw new Error("工作流不存在");
  return run;
 });
}
export function retryFailedWorkflowStage(runId:string,stageId:string):WorkflowRunSnapshot {
 const db=getDatabase();
 return inImmediateTransaction(db,()=>{
  const row=db.prepare("SELECT * FROM workflow_stages WHERE run_id=? AND stage_id=?").get(runId,stageId) as StageRow|undefined;
  if(!row||row.status!=="failed")throw new Error("只有失败阶段可以重试");
  const def=json<WorkflowStageDefinition>(row.definition_json,{} as WorkflowStageDefinition);
  if(!def.idempotent)throw new Error("该阶段不是幂等操作，必须人工检查后重新创建工作流");
  if(row.attempt>def.retryLimit)throw new Error("该阶段已达到自动重试上限");
  const updated=db.prepare("UPDATE workflow_stages SET status='pending',error=NULL,started_at=NULL,finished_at=NULL,validation_json=NULL WHERE run_id=? AND stage_id=? AND status='failed'").run(runId,stageId);
  if(Number(updated.changes)!==1)throw new Error("阶段状态已变化，无法重新排队");
  setRunStatus(runId,"queued",["paused","failed","completed_with_errors","running"],new Date().toISOString());
  db.prepare("UPDATE workflow_runs SET current_stage_id=NULL WHERE id=?").run(runId);
  appendEvent(runId,"stage.retry_queued",stageId,"失败阶段已排队等待重试",{nextAttempt:row.attempt+1});
  const run=getWorkflowRun(runId);
  if(!run)throw new Error("工作流不存在");
  return run;
 });
}
export function recoverInterruptedWorkflowRuns():number {
 const db=getDatabase(),rows=db.prepare("SELECT id FROM workflow_runs WHERE status='running'").all() as {id:string}[];
 let count=0;
 for(const {id} of rows){
  const recovered=inImmediateTransaction(db,()=>{
   const stages=db.prepare("SELECT * FROM workflow_stages WHERE run_id=? AND status='running'").all(id) as StageRow[];
   for(const stage of stages){
    const def=json<WorkflowStageDefinition>(stage.definition_json,{} as WorkflowStageDefinition);
    const status:WorkflowStageStatus=def.idempotent?"pending":"blocked";
    const message=def.idempotent?"应用重启中断；可安全重试":"应用重启中断；非幂等阶段需要人工检查";
    db.prepare("UPDATE workflow_stages SET status=?,error=? WHERE run_id=? AND stage_id=? AND status='running'").run(status,message,id,stage.stage_id);
   }
   if(stages.length===0)return false;
   setRunStatus(id,"paused",["running","queued"],new Date().toISOString());
   appendEvent(id,"run.recovered",null,"检测到应用重启中断，工作流已暂停并保留阶段产物",{interruptedStages:stages.map(stage=>stage.stage_id)});
   return true;
  });
  if(recovered)count++;
 }
 return count;
}
/**
 * 主动把工作流置为暂停。用于"单次推进达到阶段预算"：dispatch 循环被打断后
 * 不能把 run 留在 running（那会让它既不算在执行、也不会被下一轮选中）。
 */
export function pauseWorkflowRun(input:{runId:string;reason:string}):WorkflowRunSnapshot {
 const db=getDatabase();
 return inImmediateTransaction(db,()=>{
  const run=db.prepare("SELECT status FROM workflow_runs WHERE id=?").get(input.runId) as {status:WorkflowRunStatus}|undefined;
  if(!run)throw new Error("工作流不存在");
  if(TERMINAL.includes(run.status))return getWorkflowRun(input.runId)!;
  if(run.status==="running"){
   setRunStatus(input.runId,"paused",["queued","running","paused"],new Date().toISOString());
  db.prepare("UPDATE workflow_runs SET current_stage_id=NULL WHERE id=?").run(input.runId);
   appendEvent(input.runId,"run.paused",null,input.reason.slice(0,1000),{});
  }
  const result=getWorkflowRun(input.runId);
  if(!result)throw new Error("工作流不存在");
  return result;
 });
}
export function pauseWorkflowAwaitingDependencies(runId:string):WorkflowRunSnapshot {
 const db=getDatabase();
 return inImmediateTransaction(db,()=>{
  const run=db.prepare("SELECT status FROM workflow_runs WHERE id=?").get(runId) as {status:WorkflowRunStatus}|undefined;
  if(!run)throw new Error("工作流不存在");
  const rows=db.prepare("SELECT stage_id,status,definition_json FROM workflow_stages WHERE run_id=? ORDER BY stage_order").all(runId) as Array<{stage_id:string;status:WorkflowStageStatus;definition_json:string}>;
  const byId=new Map(rows.map(row=>[row.stage_id,row]));
  const blocked=rows.filter(row=>{
   if(row.status!=="pending"&&row.status!=="ready")return false;
   const definition=json<WorkflowStageDefinition>(row.definition_json,{} as WorkflowStageDefinition);
   return definition.dependsOn.some(dependency=>{
    const parent=byId.get(dependency);
    return !parent||parent.status==="failed"||parent.status==="blocked";
   });
  });
  if(blocked.length>0&&run.status!=="paused"){
   setRunStatus(runId,"paused",["queued","running","paused"],new Date().toISOString());
  db.prepare("UPDATE workflow_runs SET current_stage_id=NULL WHERE id=?").run(runId);
   appendEvent(runId,"run.awaiting_dependencies",null,"没有可继续执行的阶段；部分阶段正在等待失败或阻止的前置阶段恢复",{blockedStageIds:blocked.map(item=>item.stage_id)});
  }
  const result=getWorkflowRun(runId);
  if(!result)throw new Error("工作流不存在");
  return result;
 });
}

export function getWorkflowEvents(runId:string,afterSequence=0):Array<Record<string,unknown>> {
 return getDatabase().prepare("SELECT sequence,event_type AS type,stage_id AS stageId,message,payload_json AS payload,created_at AS createdAt FROM workflow_events WHERE run_id=? AND sequence>? ORDER BY sequence").all(runId,Math.max(0,afterSequence)) as Array<Record<string,unknown>>;
}
