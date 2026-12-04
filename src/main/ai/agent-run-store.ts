import { randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";

export type PersistedAgentRunStatus = "queued" | "running" | "completed" | "completed_with_errors" | "cancelled" | "failed";
export type PersistedAgentRunTool = "scan_project" | "prepare_local_evidence";
export interface PersistedAgentRunEvent { id:string; at:string; type:"info"|"progress"|"warning"|"success"|"error"; message:string; progress?:number; }
export interface PersistedAgentRun {
 id:string; projectId:string; tool:PersistedAgentRunTool; status:PersistedAgentRunStatus; progress:number; currentStep:string;
 createdAt:string; updatedAt:string; linkedScanId?:string; result?:Record<string,number>; error?:string; events:PersistedAgentRunEvent[];
}
type RunRow={id:string;project_id:string;tool:PersistedAgentRunTool;status:PersistedAgentRunStatus;progress:number;current_step:string;result_json:string|null;error:string|null;created_at:string;updated_at:string;linked_scan_id:string|null};
type EventRow={id:string;event_type:PersistedAgentRunEvent["type"];message:string;progress:number|null;created_at:string};
export function insertAgentRun(run:PersistedAgentRun):void {
 getDatabase().prepare("INSERT INTO agent_runs (id,project_id,tool,status,progress,current_step,result_json,error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
 .run(run.id,run.projectId,run.tool,run.status,run.progress,run.currentStep,run.result?JSON.stringify(run.result):null,run.error??null,run.createdAt,run.updatedAt);
}
export function saveAgentRun(run:PersistedAgentRun):void {
 getDatabase().prepare("UPDATE agent_runs SET status=?,progress=?,current_step=?,result_json=?,error=?,updated_at=? WHERE id=? AND status NOT IN ('completed','completed_with_errors','cancelled','failed')")
 .run(run.status,run.progress,run.currentStep,run.result?JSON.stringify(run.result):null,run.error??null,run.updatedAt,run.id);
}
export function persistAgentRunEvent(run:PersistedAgentRun,event:PersistedAgentRunEvent):void {
 const db=getDatabase();
 db.exec("BEGIN IMMEDIATE");
 try {
  saveAgentRun(run);
  appendAgentRunEvent(run.id,event);
  db.exec("COMMIT");
 } catch(error) {
  try { db.exec("ROLLBACK"); } catch { /* preserve original error */ }
  throw error;
 }
}
export function appendAgentRunEvent(runId:string,event:PersistedAgentRunEvent):void {
 const db=getDatabase();
 const row=db.prepare("SELECT COALESCE(MAX(sequence),0) AS n FROM agent_run_events WHERE run_id=?").get(runId) as {n:number};
 db.prepare("INSERT INTO agent_run_events (id,run_id,sequence,event_type,message,progress,created_at) VALUES (?,?,?,?,?,?,?)")
 .run(event.id,runId,row.n+1,event.type,event.message.slice(0,1000),event.progress??null,event.at);
}
function readRun(id:string):PersistedAgentRun|null {
 const db=getDatabase(),row=db.prepare("SELECT * FROM agent_runs WHERE id=?").get(id) as RunRow|undefined;
 if(!row)return null;
 const events=db.prepare("SELECT id,event_type,message,progress,created_at FROM agent_run_events WHERE run_id=? ORDER BY sequence DESC LIMIT 200").all(id) as EventRow[];
 let result:Record<string,number>|undefined;
 try { result=row.result_json?JSON.parse(row.result_json) as Record<string,number>:undefined; } catch { result=undefined; }
 return {id:row.id,projectId:row.project_id,tool:row.tool,status:row.status,progress:row.progress,currentStep:row.current_step,createdAt:row.created_at,updatedAt:row.updated_at,...(result?{result}:{}),...(row.error?{error:row.error}:{}),...(row.linked_scan_id?{linkedScanId:row.linked_scan_id}:{}),events:events.reverse().map(e=>({id:e.id,at:e.created_at,type:e.event_type,message:e.message,...(e.progress===null?{}:{progress:e.progress})}))};
}
export function getPersistedAgentRun(id:string):PersistedAgentRun|null { return readRun(id); }
export function listPersistedAgentRuns(projectId:string,limit=30):PersistedAgentRun[] {
 const ids=getDatabase().prepare("SELECT id FROM agent_runs WHERE project_id=? ORDER BY created_at DESC LIMIT ?").all(projectId,Math.max(1,Math.min(100,Math.floor(limit)))) as {id:string}[];
 return ids.map(row=>readRun(row.id)).filter((run):run is PersistedAgentRun=>run!==null);
}
export function listAllPersistedAgentRuns(limit=50):PersistedAgentRun[] {
 const ids=getDatabase().prepare("SELECT id FROM agent_runs ORDER BY created_at DESC LIMIT ?").all(Math.max(1,Math.min(100,Math.floor(limit)))) as {id:string}[];
 return ids.map(row=>readRun(row.id)).filter((run):run is PersistedAgentRun=>run!==null);
}
export function setAgentRunScanId(runId:string,scanId:string):void {
 getDatabase().prepare("UPDATE agent_runs SET linked_scan_id=?,updated_at=? WHERE id=?").run(scanId,new Date().toISOString(),runId);
}
export function recoverInterruptedAgentRuns():number {
 const db=getDatabase(),rows=db.prepare("SELECT id FROM agent_runs WHERE status IN ('queued','running')").all() as {id:string}[];
 for(const row of rows){
  const now=new Date().toISOString(),message="应用重启导致 Agent 任务中断；原任务记录与事件已保留，请检查关联扫描/证据任务后重新启动";
  db.exec("BEGIN IMMEDIATE");
  try {
   db.prepare("UPDATE agent_runs SET status='failed',error=?,current_step=?,updated_at=? WHERE id=? AND status IN ('queued','running')").run(message,message,now,row.id);
   appendAgentRunEvent(row.id,{id:randomUUID(),at:now,type:"error",message});
   db.exec("COMMIT");
  } catch(error) {
   try { db.exec("ROLLBACK"); } catch { /* preserve original error */ }
   throw error;
  }
 }
 return rows.length;
}
export function pruneAgentRuns(projectId:string,keep=30):void {
 const db=getDatabase();
 db.prepare(`DELETE FROM agent_runs WHERE project_id=? AND id NOT IN (
  SELECT id FROM agent_runs WHERE project_id=? ORDER BY created_at DESC LIMIT ?
 ) AND status IN ('completed','completed_with_errors','cancelled','failed')`).run(projectId,projectId,Math.max(1,Math.min(100,keep)));
}
