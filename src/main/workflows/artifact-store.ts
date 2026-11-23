import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { app } from "electron";
import { getDatabase } from "../database/connection";
import type { WorkflowArtifactInput } from "./contracts";

const SAFE_SEGMENT=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const SHA256=/^[a-f0-9]{64}$/;
type ArtifactIdentity={runId:string;stageId:string;key:string};
type ArtifactCacheKey=ArtifactIdentity & {sourceFingerprint:string;stageConfigHash:string;producerVersion:string};
type ArtifactRow={id:string;run_id:string;stage_id:string;artifact_key:string;uri:string;media_type:string;sha256:string|null;source_fingerprint:string|null;stage_config_hash:string|null;producer_version:string|null;size_bytes:number|null;metadata_json:string};
function assertIdentity(input:ArtifactIdentity):void {
 for(const [label,value] of [["runId",input.runId],["stageId",input.stageId],["key",input.key]] as const){
  if(!SAFE_SEGMENT.test(value))throw new Error(`工作流产物 ${label} 格式无效`);
 }
}
function assertCacheKey(input:ArtifactCacheKey):void {
 assertIdentity(input);
 if(!input.sourceFingerprint||input.sourceFingerprint.length>256)throw new Error("产物 sourceFingerprint 缺失或过长");
 if(!SHA256.test(input.stageConfigHash))throw new Error("stageConfigHash 必须为 SHA-256");
 if(!input.producerVersion||input.producerVersion.length>120)throw new Error("producerVersion 缺失或过长");
}
function artifactRoot():string{return path.join(app.getPath("userData"),"artifacts","workflows");}
function artifactUri(input:ArtifactIdentity,sha256:string):string{return `muxi-artifact://${input.runId}/${input.stageId}/${input.key}/${sha256}`;}
function parseArtifactUri(uri:string):{identity:ArtifactIdentity;sha256:string}|null {
 const match=/^muxi-artifact:\/\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,99})\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,99})\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,99})\/([a-f0-9]{64})$/.exec(uri);
 return match?{identity:{runId:match[1],stageId:match[2],key:match[3]},sha256:match[4]}:null;
}
function artifactPath(root:string,input:ArtifactIdentity,sha256:string):string {
 return path.join(root,input.runId,input.stageId,`${input.key}-${sha256}.artifact`);
}
async function hashFile(filePath:string):Promise<{sha256:string;sizeBytes:number}> {
 const hash=createHash("sha256");let sizeBytes=0;
 for await(const chunk of createReadStream(filePath)){const bytes=chunk as Buffer;hash.update(bytes);sizeBytes+=bytes.length;}
 return {sha256:hash.digest("hex"),sizeBytes};
}
async function commitTempFile(input:ArtifactCacheKey & {mediaType:string;tempPath:string;root:string;metadata?:Record<string,unknown>}):Promise<WorkflowArtifactInput>{
 const {sha256,sizeBytes}=await hashFile(input.tempPath);
 const dir=path.join(input.root,input.runId,input.stageId);
 await fs.mkdir(dir,{recursive:true});
 const finalPath=artifactPath(input.root,input,sha256);
 try { await fs.rename(input.tempPath,finalPath); }
 catch(error) {
  const code=(error as NodeJS.ErrnoException).code;
  if(code!=="EEXIST"&&code!=="EPERM")throw error;
  const existing=await hashFile(finalPath).catch(()=>null);
  if(!existing||existing.sha256!==sha256)throw new Error("产物文件目标冲突且内容不一致");
  await fs.unlink(input.tempPath).catch(()=>undefined);
 }
 const now=new Date().toISOString(),uri=artifactUri(input,sha256);
 const metadata={...(input.metadata??{}),sourceFingerprint:input.sourceFingerprint,stageConfigHash:input.stageConfigHash,producerVersion:input.producerVersion,sizeBytes,committedAt:now};
 const db=getDatabase();
 db.prepare(`INSERT INTO workflow_artifacts
  (id,run_id,stage_id,artifact_key,uri,media_type,sha256,source_fingerprint,metadata_json,stage_config_hash,producer_version,size_bytes,verified_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(run_id,stage_id,artifact_key) DO UPDATE SET
   uri=excluded.uri,media_type=excluded.media_type,sha256=excluded.sha256,
   source_fingerprint=excluded.source_fingerprint,metadata_json=excluded.metadata_json,
   stage_config_hash=excluded.stage_config_hash,producer_version=excluded.producer_version,
   size_bytes=excluded.size_bytes,verified_at=excluded.verified_at`)
  .run(randomUUID(),input.runId,input.stageId,input.key,uri,input.mediaType,sha256,input.sourceFingerprint,JSON.stringify(metadata),input.stageConfigHash,input.producerVersion,sizeBytes,now);
 return {key:input.key,uri,mediaType:input.mediaType,sha256,sourceFingerprint:input.sourceFingerprint,producerStageId:input.stageId,stageConfigHash:input.stageConfigHash,producerVersion:input.producerVersion,sizeBytes,metadata};
}
export async function writeWorkflowArtifact(input:ArtifactCacheKey & {mediaType:string;data:Uint8Array;metadata?:Record<string,unknown>}):Promise<WorkflowArtifactInput>{
 assertCacheKey(input);
 if(!input.mediaType||input.mediaType.length>120)throw new Error("产物 mediaType 无效");
 const root=artifactRoot(),dir=path.join(root,input.runId,input.stageId);
 await fs.mkdir(dir,{recursive:true});
 const tempPath=path.join(dir,`.tmp-${randomUUID()}`);
 try {const handle=await fs.open(tempPath,"wx");try{await handle.writeFile(input.data);await handle.sync();}finally{await handle.close();}
  return await commitTempFile({...input,root,tempPath});
 }catch(error){await fs.unlink(tempPath).catch(()=>undefined);throw error;}
}
export async function importWorkflowArtifact(input:ArtifactCacheKey & {mediaType:string;sourcePath:string;metadata?:Record<string,unknown>}):Promise<WorkflowArtifactInput>{
 assertCacheKey(input);
 if(!input.mediaType||input.mediaType.length>120)throw new Error("产物 mediaType 无效");
 const root=artifactRoot(),dir=path.join(root,input.runId,input.stageId);
 await fs.mkdir(dir,{recursive:true});
 const tempPath=path.join(dir,`.tmp-${randomUUID()}`);
 try {await pipeline(createReadStream(input.sourcePath),createWriteStream(tempPath,{flags:"wx"}));
  const handle=await fs.open(tempPath,"r+");try{await handle.sync();}finally{await handle.close();}
  return await commitTempFile({...input,root,tempPath});
 }catch(error){await fs.unlink(tempPath).catch(()=>undefined);throw error;}
}
export async function verifyWorkflowArtifactReference(input:ArtifactIdentity & {uri:string;sha256:string}):Promise<boolean>{
 assertIdentity(input);
 if(!SHA256.test(input.sha256))return false;
 const parsed=parseArtifactUri(input.uri);
 if(!parsed||parsed.sha256!==input.sha256||parsed.identity.runId!==input.runId||parsed.identity.stageId!==input.stageId||parsed.identity.key!==input.key)return false;
 const filePath=artifactPath(artifactRoot(),input,input.sha256);
 try {const result=await hashFile(filePath);return result.sha256===input.sha256;}catch{return false;}
}
export async function findReusableWorkflowArtifact(input:ArtifactCacheKey & {mediaType?:string}):Promise<WorkflowArtifactInput|null>{
 assertCacheKey(input);
 const row=getDatabase().prepare(`SELECT * FROM workflow_artifacts
  WHERE run_id=? AND stage_id=? AND artifact_key=? AND source_fingerprint=? AND stage_config_hash=? AND producer_version=?`)
  .get(input.runId,input.stageId,input.key,input.sourceFingerprint,input.stageConfigHash,input.producerVersion) as ArtifactRow|undefined;
 if(!row||!row.sha256||!row.uri|| (input.mediaType&&row.media_type!==input.mediaType))return null;
 const valid=await verifyWorkflowArtifactReference({runId:input.runId,stageId:input.stageId,key:input.key,uri:row.uri,sha256:row.sha256});
 if(!valid)return null;
 const now=new Date().toISOString();
 getDatabase().prepare("UPDATE workflow_artifacts SET verified_at=? WHERE id=?").run(now,row.id);
 let metadata:Record<string,unknown>={};try{metadata=JSON.parse(row.metadata_json) as Record<string,unknown>;}catch{/* keep empty metadata */}
 return {key:row.artifact_key,uri:row.uri,mediaType:row.media_type,sha256:row.sha256,sourceFingerprint:row.source_fingerprint??undefined,producerStageId:row.stage_id,stageConfigHash:row.stage_config_hash??undefined,producerVersion:row.producer_version??undefined,sizeBytes:row.size_bytes??undefined,metadata};
}
export async function getWorkflowArtifactFilePath(input:ArtifactIdentity & {uri:string;sha256:string}):Promise<string>{
 const valid=await verifyWorkflowArtifactReference(input);
 if(!valid)throw new Error("产物不存在或 SHA-256 校验失败");
 return artifactPath(artifactRoot(),input,input.sha256);
}
