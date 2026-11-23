import { randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";
import { validateWorkflowDefinition, type WorkflowArtifactInput, type WorkflowDefinition, type WorkflowRunSnapshot, type WorkflowRunStatus, type WorkflowStageDefinition, type WorkflowStageSnapshot, type WorkflowStageStatus, type WorkflowValidationReport } from "./contracts";

type RunRow = { id:string; project_id:string; workflow_id:string; workflow_version:string; title:string; status:WorkflowRunStatus; definition_json:string; current_stage_id:string|null; created_at:string; updated_at:string };
type StageRow = { id:string; stage_id:string; title:string; status:WorkflowStageStatus; stage_order:number; definition_json:string; attempt:number; started_at:string|null; finished_at:string|null; error:string|null; validation_json:string|null };
type ArtifactRow = { id:string; stage_id:string; artifact_key:string; uri:string; media_type:string; sha256:string|null; source_fingerprint:string|null; metadata_json:string };
const TERMINAL: WorkflowRunStatus[] = ["completed","completed_with_errors","failed","cancelled"];
const json = <T>(value:string|null, fallback:T):T => { try { return value ? JSON.parse(value) as T : fallback; } catch { return fallback; } };

function appendEvent(runId:string, type:string, stageId:string|null, message:string, payload:unknown = {}):void {
 const db=getDatabase();
 const row=db.prepare("SELECT COALESCE(MAX(sequence),0) AS n FROM workflow_events WHERE run_id=?").get(runId) as {n:number};
 db.prepare("INSERT INTO workflow_events (id,run_id,sequence,event_type,stage_id,message,payload_json) VALUES (?,?,?,?,?,?,?)")
  .run(randomUUID(),runId,row.n+1,type,stageId,message.slice(0,1000),JSON.stringify(payload));
}
function toStage(row:StageRow, artifacts:ArtifactRow[]):WorkflowStageSnapshot {
 return { id:row.stage_id,title:row.title,status:row.status,attempt:row.attempt,startedAt:row.started_at,finishedAt:row.finished_at,error:row.error,
  validation:json<WorkflowValidationReport|null>(row.validation_json,null),
  artifacts:artifacts.map(a=>({key:a.artifact_key,uri:a.uri,mediaType:a.media_type,...(a.sha256?{sha256:a.sha256}:{}),...(a.source_fingerprint?{sourceFingerprint:a.source_fingerprint}:{}),producerStageId:row.stage_id,metadata:json<Record<string,unknown>>(a.metadata_json,{})})) };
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
export function claimNextWorkflowStage(input:{runId:string;approved?:boolean}):WorkflowStageDefinition|null {
 const db=getDatabase(), run=db.prepare("SELECT * FROM workflow_runs WHERE id=?").get(input.runId) as RunRow|undefined;
 if(!run)throw new Error("工作流不存在"); if(TERMINAL.includes(run.status))throw new Error("工作流已结束");
 const definition=validateWorkflowDefinition(json<WorkflowDefinition>(run.definition_json,{} as WorkflowDefinition));
 const rows=db.prepare("SELECT * FROM workflow_stages WHERE run_id=? ORDER BY stage_order").all(input.runId) as StageRow[];
 const done=new Set(rows.filter(s=>s.status==="completed"||s.status==="skipped").map(s=>s.stage_id));
 const row=rows.find(s=>s.status==="pending"||s.status==="ready"||(s.status==="blocked"&&input.approved===true&&s.error==="该阶段需要用户明确批准后才能执行"));
 if(!row)return null;
 const stage=definition.stages.find(s=>s.id===row.stage_id)!;
 if(!stage.dependsOn.every(dep=>done.has(dep)))return null;
 if(stage.risk!=="read_only"&&(!stage.requiresApproval||input.approved!==true)){
  db.prepare("UPDATE workflow_stages SET status='blocked',error=? WHERE run_id=? AND stage_id=?").run("该阶段需要用户明确批准后才能执行",input.runId,row.stage_id);
  db.prepare("UPDATE workflow_runs SET status='paused',updated_at=? WHERE id=?").run(new Date().toISOString(),input.runId);
  appendEvent(input.runId,"stage.blocked",row.stage_id,"高风险阶段等待用户批准",{risk:stage.risk,permission:stage.permission});
  throw new Error("该阶段需要用户明确批准后才能执行");
 }
 const now=new Date().toISOString();
 db.prepare("UPDATE workflow_stages SET status='running',attempt=attempt+1,started_at=?,finished_at=NULL,error=NULL WHERE run_id=? AND stage_id=?").run(now,input.runId,row.stage_id);
 db.prepare("UPDATE workflow_runs SET status='running',current_stage_id=?,updated_at=? WHERE id=?").run(row.stage_id,now,input.runId);
 appendEvent(input.runId,"stage.started",row.stage_id,"阶段开始执行",{attempt:row.attempt+1,permission:stage.permission,risk:stage.risk});
 return stage;
}
export function completeWorkflowStage(input:{runId:string;stageId:string;artifacts?:WorkflowArtifactInput[];validation?:WorkflowValidationReport}):WorkflowRunSnapshot {
 const db=getDatabase(), row=db.prepare("SELECT * FROM workflow_stages WHERE run_id=? AND stage_id=?").get(input.runId,input.stageId) as StageRow|undefined;
 if(!row||row.status!=="running")throw new Error("阶段不处于执行中状态");
 const definition=json<WorkflowStageDefinition>(row.definition_json,{} as WorkflowStageDefinition), artifacts=input.artifacts??[], keys=new Set(artifacts.map(a=>a.key));
 for(const output of definition.outputs)if(output.required&&!keys.has(output.key))throw new Error(`阶段缺少必需产物：${output.key}`);
 for(const a of artifacts)if(a.producerStageId!==input.stageId||!a.uri||a.uri.length>2000)throw new Error("产物引用无效");
 if(definition.requiresValidation&&(!input.validation||input.validation.status!=="PASS"||input.validation.checks.length===0||input.validation.checks.some(check=>!check.passed)))throw new Error("该阶段必须先通过独立验证器的全部检查，才能标记完成");
 const now=new Date().toISOString(); db.exec("BEGIN IMMEDIATE");
 try {
  const insert=db.prepare("INSERT INTO workflow_artifacts (id,run_id,stage_id,artifact_key,uri,media_type,sha256,source_fingerprint,metadata_json) VALUES (?,?,?,?,?,?,?,?,?)");
  for(const a of artifacts)insert.run(randomUUID(),input.runId,input.stageId,a.key,a.uri,a.mediaType,a.sha256??null,a.sourceFingerprint??null,JSON.stringify(a.metadata??{}));
  db.prepare("UPDATE workflow_stages SET status='completed',finished_at=?,error=NULL,validation_json=? WHERE run_id=? AND stage_id=?").run(now,input.validation?JSON.stringify(input.validation):null,input.runId,input.stageId);
  const counts=db.prepare("SELECT SUM(CASE WHEN status NOT IN ('completed','skipped') THEN 1 ELSE 0 END) AS remaining,SUM(CASE WHEN status IN ('failed','blocked') THEN 1 ELSE 0 END) AS failed FROM workflow_stages WHERE run_id=?").get(input.runId) as {remaining:number;failed:number};
  const status:WorkflowRunStatus=counts.remaining===0?(counts.failed>0?"completed_with_errors":"completed"):"running";
  db.prepare("UPDATE workflow_runs SET status=?,updated_at=? WHERE id=?").run(status,now,input.runId);
  appendEvent(input.runId,"stage.completed",input.stageId,"阶段完成并通过验证",{artifactCount:artifacts.length,validation:input.validation??null});
  db.exec("COMMIT");
 } catch(error){db.exec("ROLLBACK");throw error;}
 return getWorkflowRun(input.runId)!;
}
export function failWorkflowStage(input:{runId:string;stageId:string;error:string}):WorkflowRunSnapshot {
 const db=getDatabase(), row=db.prepare("SELECT status,attempt FROM workflow_stages WHERE run_id=? AND stage_id=?").get(input.runId,input.stageId) as {status:WorkflowStageStatus;attempt:number}|undefined;
 if(!row||row.status!=="running")throw new Error("阶段不处于执行中状态");
 const now=new Date().toISOString();
 db.prepare("UPDATE workflow_stages SET status='failed',finished_at=?,error=? WHERE run_id=? AND stage_id=?").run(now,input.error.slice(0,1000),input.runId,input.stageId);
 db.prepare("UPDATE workflow_runs SET status='paused',updated_at=? WHERE id=?").run(now,input.runId);
 appendEvent(input.runId,"stage.failed",input.stageId,input.error,{attempt:row.attempt});
 return getWorkflowRun(input.runId)!;
}
export function retryFailedWorkflowStage(runId:string,stageId:string):WorkflowRunSnapshot {
 const db=getDatabase(),row=db.prepare("SELECT * FROM workflow_stages WHERE run_id=? AND stage_id=?").get(runId,stageId) as StageRow|undefined;
 if(!row||row.status!=="failed")throw new Error("只有失败阶段可以重试");
 const def=json<WorkflowStageDefinition>(row.definition_json,{} as WorkflowStageDefinition);
 if(!def.idempotent)throw new Error("该阶段不是幂等操作，必须人工检查后重新创建工作流");
 if(row.attempt>def.retryLimit)throw new Error("该阶段已达到自动重试上限");
 db.prepare("UPDATE workflow_stages SET status='pending',error=NULL,started_at=NULL,finished_at=NULL,validation_json=NULL WHERE run_id=? AND stage_id=?").run(runId,stageId);
 db.prepare("UPDATE workflow_runs SET status='queued',current_stage_id=NULL,updated_at=? WHERE id=?").run(new Date().toISOString(),runId);
 appendEvent(runId,"stage.retry_queued",stageId,"失败阶段已排队等待重试",{nextAttempt:row.attempt+1});
 return getWorkflowRun(runId)!;
}
export function recoverInterruptedWorkflowRuns():number {
 const db=getDatabase(),rows=db.prepare("SELECT id FROM workflow_runs WHERE status='running'").all() as {id:string}[]; let count=0;
 for(const {id} of rows){
  const stages=db.prepare("SELECT * FROM workflow_stages WHERE run_id=? AND status='running'").all(id) as StageRow[];
  for(const s of stages){const def=json<WorkflowStageDefinition>(s.definition_json,{} as WorkflowStageDefinition),status:WorkflowStageStatus=def.idempotent?"pending":"blocked";
   db.prepare("UPDATE workflow_stages SET status=?,error=? WHERE run_id=? AND stage_id=?").run(status,def.idempotent?"应用重启中断；可安全重试":"应用重启中断；非幂等阶段需要人工检查",id,s.stage_id);}
  db.prepare("UPDATE workflow_runs SET status='paused',updated_at=? WHERE id=?").run(new Date().toISOString(),id);
  appendEvent(id,"run.recovered",null,"检测到应用重启中断，工作流已暂停并保留阶段产物",{interruptedStages:stages.map(s=>s.stage_id)}); count++;
 }
 return count;
}
export function getWorkflowEvents(runId:string,afterSequence=0):Array<Record<string,unknown>> {
 return getDatabase().prepare("SELECT sequence,event_type AS type,stage_id AS stageId,message,payload_json AS payload,created_at AS createdAt FROM workflow_events WHERE run_id=? AND sequence>? ORDER BY sequence").all(runId,Math.max(0,afterSequence)) as Array<Record<string,unknown>>;
}
