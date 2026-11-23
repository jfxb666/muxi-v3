import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { app } from "electron";
import { getDatabase } from "../database/connection";
import type { WorkflowArtifactInput } from "./contracts";
import { withWorkflowArtifactLock } from "./artifact-lock";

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
 if(!SHA256.test(input.sourceFingerprint))throw new Error("sourceFingerprint 必须为 SHA-256");
 if(!SHA256.test(input.stageConfigHash))throw new Error("stageConfigHash 必须为 SHA-256");
 if(!input.producerVersion||input.producerVersion.length>120)throw new Error("producerVersion 缺失或过长");
}
function artifactRoot():string{return path.join(app.getPath("userData"),"artifacts","workflows");}
function artifactUri(_input:ArtifactIdentity,sha256:string):string{return `muxi-artifact://sha256/${sha256}`;}
function parseArtifactUri(uri:string):{sha256:string}|null {
 const match=/^muxi-artifact:\/\/sha256\/([a-f0-9]{64})$/.exec(uri);
 return match?{sha256:match[1]}:null;
}
function artifactPath(root:string,sha256:string):string {
 return path.join(root,"objects",sha256.slice(0,2),`${sha256}.artifact`);
}
async function hashFile(filePath:string):Promise<{sha256:string;sizeBytes:number}> {
 const hash=createHash("sha256");let sizeBytes=0;
 for await(const chunk of createReadStream(filePath)){const bytes=chunk as Buffer;hash.update(bytes);sizeBytes+=bytes.length;}
 return {sha256:hash.digest("hex"),sizeBytes};
}
export async function hashWorkflowArtifactFile(filePath:string):Promise<{sha256:string;sizeBytes:number}> { return hashFile(filePath); }
export async function verifyWorkflowArtifactFileAtPath(filePath:string,expectedSha256:string,expectedSizeBytes?:number):Promise<boolean> {
 if(!SHA256.test(expectedSha256))return false;
 try {const result=await hashFile(filePath);return result.sha256===expectedSha256&&(expectedSizeBytes===undefined||result.sizeBytes===expectedSizeBytes);}catch{return false;}
}
function canonicalize(value:unknown,seen=new WeakSet<object>()):unknown {
 if(value===null||typeof value==="string"||typeof value==="boolean")return value;
 if(typeof value==="number"){if(!Number.isFinite(value))throw new Error("指纹数据不能包含非有限数字");return value;}
 if(Array.isArray(value)){if(seen.has(value))throw new Error("指纹数据不能包含循环引用");seen.add(value);const result=value.map(item=>canonicalize(item,seen));seen.delete(value);return result;}
 if(typeof value==="object"){const object=value as Record<string,unknown>;if(seen.has(object))throw new Error("指纹数据不能包含循环引用");seen.add(object);const result:Record<string,unknown>={};for(const key of Object.keys(object).sort()){if(object[key]===undefined)throw new Error("指纹数据不能包含 undefined");result[key]=canonicalize(object[key],seen);}seen.delete(object);return result;}
 throw new Error("指纹数据只允许 JSON 类型");
}
export function computeWorkflowFingerprint(value:unknown):string {
 const serialized=JSON.stringify(canonicalize(value));
 if(serialized===undefined)throw new Error("无法序列化工作流指纹");
 return createHash("sha256").update(serialized).digest("hex");
}
export function computeWorkflowStageConfigHash(input:{config:Record<string,unknown>;inputs:Array<{key:string;sha256:string}>;parameters?:Record<string,unknown>}):string {
 const inputs=[...input.inputs].sort((a,b)=>a.key.localeCompare(b.key));
 if(new Set(inputs.map(item=>item.key)).size!==inputs.length)throw new Error("阶段输入产物 key 重复");
 for(const item of inputs)if(!item.key||!SHA256.test(item.sha256))throw new Error("阶段输入产物指纹无效");
 return computeWorkflowFingerprint({config:input.config,inputs,parameters:input.parameters??{}});
}
export function computeWorkflowSourceFingerprint(input:{sources:Array<{relativePath:string;sizeBytes:number;mtimeMs:number;sha256?:string}>;profileVersion?:string}):string {
 const sources=[...input.sources].map(source=>({...source,relativePath:source.relativePath.replace(/\\/g,"/")})).sort((a,b)=>a.relativePath.localeCompare(b.relativePath));
 for(const source of sources){if(!source.relativePath||path.isAbsolute(source.relativePath)||/^[a-z]:\//i.test(source.relativePath)||source.relativePath.startsWith("/")||source.relativePath.split("/").includes("..")||!Number.isSafeInteger(source.sizeBytes)||source.sizeBytes<0||!Number.isFinite(source.mtimeMs)||(source.sha256&&!SHA256.test(source.sha256)))throw new Error("素材来源指纹数据无效");}
 if(new Set(sources.map(source=>source.relativePath)).size!==sources.length)throw new Error("素材来源相对路径重复");
 return computeWorkflowFingerprint({sources,profileVersion:input.profileVersion??"1"});
}
export async function cleanupWorkflowArtifactTemps():Promise<number>{
 const root=artifactRoot();let removed=0;
 async function visit(dir:string):Promise<void>{
  let entries;try{entries=await fs.readdir(dir,{withFileTypes:true});}catch{return;}
  for(const entry of entries){const full=path.join(dir,entry.name);if(entry.isDirectory()){await visit(full);continue;}if(entry.isFile()&&entry.name.startsWith(".tmp-")){await fs.unlink(full).then(()=>{removed++;}).catch(()=>undefined);}}
 }
 await visit(root);return removed;
}
async function commitTempFileUnlocked(input:ArtifactCacheKey & {mediaType:string;tempPath:string;root:string;metadata?:Record<string,unknown>}):Promise<WorkflowArtifactInput>{
 const {sha256,sizeBytes}=await hashFile(input.tempPath);
 const dir=path.join(input.root,"objects",sha256.slice(0,2));
 await fs.mkdir(dir,{recursive:true});
 const finalPath=artifactPath(input.root,sha256);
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
   size_bytes=excluded.size_bytes,verified_at=excluded.verified_at,created_at=CURRENT_TIMESTAMP`)
  .run(randomUUID(),input.runId,input.stageId,input.key,uri,input.mediaType,sha256,input.sourceFingerprint,JSON.stringify(metadata),input.stageConfigHash,input.producerVersion,sizeBytes,now);
 return {key:input.key,uri,mediaType:input.mediaType,sha256,sourceFingerprint:input.sourceFingerprint,producerStageId:input.stageId,stageConfigHash:input.stageConfigHash,producerVersion:input.producerVersion,sizeBytes,metadata};
}
async function commitTempFile(input:ArtifactCacheKey & {mediaType:string;tempPath:string;root:string;metadata?:Record<string,unknown>}):Promise<WorkflowArtifactInput>{
 return withWorkflowArtifactLock(() => commitTempFileUnlocked(input));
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
export async function verifyWorkflowArtifactReference(input:ArtifactIdentity & {uri:string;sha256:string;sizeBytes?:number}):Promise<boolean>{
 assertIdentity(input);
 if(!SHA256.test(input.sha256))return false;
 const parsed=parseArtifactUri(input.uri);
 if(!parsed||parsed.sha256!==input.sha256)return false;
 const filePath=artifactPath(artifactRoot(),input.sha256);
 try {const result=await hashFile(filePath);return result.sha256===input.sha256&&(input.sizeBytes===undefined||result.sizeBytes===input.sizeBytes);}catch{return false;}
}
async function findReusableWorkflowArtifactUnlocked(input:ArtifactCacheKey & {mediaType?:string}):Promise<WorkflowArtifactInput|null>{
 assertCacheKey(input);
 const row=getDatabase().prepare(`SELECT a.* FROM workflow_artifacts a
  JOIN workflow_runs owner_run ON owner_run.id=a.run_id
  JOIN workflow_runs current_run ON current_run.id=?
  WHERE owner_run.project_id=current_run.project_id AND owner_run.workflow_id=current_run.workflow_id AND owner_run.workflow_version=current_run.workflow_version
   AND a.stage_id=? AND a.artifact_key=? AND a.source_fingerprint=? AND a.stage_config_hash=? AND a.producer_version=?
  ORDER BY a.created_at DESC LIMIT 1`)
  .get(input.runId,input.stageId,input.key,input.sourceFingerprint,input.stageConfigHash,input.producerVersion) as ArtifactRow|undefined;
 if(!row||!row.sha256||!row.uri|| (input.mediaType&&row.media_type!==input.mediaType))return null;
 const valid=await verifyWorkflowArtifactReference({runId:input.runId,stageId:input.stageId,key:input.key,uri:row.uri,sha256:row.sha256,sizeBytes:row.size_bytes??undefined});
 if(!valid)return null;
 const now=new Date().toISOString();
 const currentRow=getDatabase().prepare("SELECT id FROM workflow_artifacts WHERE run_id=? AND stage_id=? AND artifact_key=?").get(input.runId,input.stageId,input.key) as {id:string}|undefined;
 if(!currentRow||row.run_id!==input.runId){
  let cachedMetadata:Record<string,unknown>={};try{cachedMetadata=JSON.parse(row.metadata_json||"{}") as Record<string,unknown>;}catch{/* corrupted metadata is not trusted */}
  const metadata={...cachedMetadata,reusedFromRunId:row.run_id,reusedAt:now};
  getDatabase().prepare(`INSERT INTO workflow_artifacts (id,run_id,stage_id,artifact_key,uri,media_type,sha256,source_fingerprint,metadata_json,stage_config_hash,producer_version,size_bytes,verified_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id,stage_id,artifact_key) DO UPDATE SET uri=excluded.uri,media_type=excluded.media_type,sha256=excluded.sha256,source_fingerprint=excluded.source_fingerprint,metadata_json=excluded.metadata_json,stage_config_hash=excluded.stage_config_hash,producer_version=excluded.producer_version,size_bytes=excluded.size_bytes,verified_at=excluded.verified_at,created_at=CURRENT_TIMESTAMP`)
   .run(randomUUID(),input.runId,input.stageId,input.key,row.uri,row.media_type,row.sha256,row.source_fingerprint,JSON.stringify(metadata),row.stage_config_hash,row.producer_version,row.size_bytes,now);
 }else getDatabase().prepare("UPDATE workflow_artifacts SET verified_at=? WHERE id=?").run(now,row.id);
 let metadata:Record<string,unknown>={};try{metadata=JSON.parse(row.metadata_json) as Record<string,unknown>;}catch{/* keep empty metadata */}
 return {key:row.artifact_key,uri:row.uri,mediaType:row.media_type,sha256:row.sha256,sourceFingerprint:row.source_fingerprint??undefined,producerStageId:row.stage_id,stageConfigHash:row.stage_config_hash??undefined,producerVersion:row.producer_version??undefined,sizeBytes:row.size_bytes??undefined,metadata};
}
export async function findReusableWorkflowArtifact(input:ArtifactCacheKey & {mediaType?:string}):Promise<WorkflowArtifactInput|null>{
 return withWorkflowArtifactLock(() => findReusableWorkflowArtifactUnlocked(input));
}
export async function getWorkflowArtifactFilePath(input:ArtifactIdentity & {uri:string;sha256:string}):Promise<string>{
 const valid=await verifyWorkflowArtifactReference(input);
 if(!valid)throw new Error("产物不存在或 SHA-256 校验失败");
 return artifactPath(artifactRoot(),input.sha256);
}
