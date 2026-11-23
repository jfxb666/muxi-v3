import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
 computeWorkflowFingerprint,
 computeWorkflowSourceFingerprint,
 computeWorkflowStageConfigHash,
 verifyWorkflowArtifactFileAtPath,
} from "../src/main/workflows/artifact-store";

describe("workflow artifact provenance",()=>{
 const dirs:string[]=[];
 afterEach(async()=>{await Promise.all(dirs.map(dir=>fs.rm(dir,{recursive:true,force:true})));});
 it("canonicalizes object key order but preserves array order",()=>{
  expect(computeWorkflowFingerprint({b:2,a:1})).toBe(computeWorkflowFingerprint({a:1,b:2}));
  expect(computeWorkflowFingerprint({a:[1,2]})).not.toBe(computeWorkflowFingerprint({a:[2,1]}));
  expect(()=>computeWorkflowFingerprint({a:undefined})).toThrow(/undefined/);
 });
 it("invalidates stage cache identity when inputs, config or parameters change",()=>{
  const inputHash="a".repeat(64),changedHash="b".repeat(64);
  const base={config:{language:"zh",crop:{x:1,y:2}},inputs:[{key:"source",sha256:inputHash}],parameters:{model:"ocr-v1"}};
  const hash=computeWorkflowStageConfigHash(base);
  expect(computeWorkflowStageConfigHash({...base,config:{crop:{y:2,x:1},language:"zh"}})).toBe(hash);
  expect(computeWorkflowStageConfigHash({...base,inputs:[{key:"source",sha256:changedHash}]})).not.toBe(hash);
  expect(computeWorkflowStageConfigHash({...base,parameters:{model:"ocr-v2"}})).not.toBe(hash);
 });
 it("builds stable source fingerprints and changes them when source metadata changes",()=>{
  const sources=[{relativePath:"ep2/video.mp4",sizeBytes:200,mtimeMs:20},{relativePath:"ep1/video.mp4",sizeBytes:100,mtimeMs:10}];
  const hash=computeWorkflowSourceFingerprint({sources});
  expect(computeWorkflowSourceFingerprint({sources:[...sources].reverse()})).toBe(hash);
  expect(computeWorkflowSourceFingerprint({sources:[{...sources[0],sizeBytes:201},sources[1]]})).not.toBe(hash);
  expect(()=>computeWorkflowSourceFingerprint({sources:[{relativePath:"../outside.mp4",sizeBytes:1,mtimeMs:1}]})).toThrow(/无效/);
 });
 it("verifies artifact content hash and byte size rather than trusting metadata",async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"muxi-artifact-test-"));dirs.push(dir);
  const file=path.join(dir,"result.json"),data=Buffer.from('{"ok":true}');
  await fs.writeFile(file,data);
  const hash=createHash("sha256").update(data).digest("hex");
  expect(await verifyWorkflowArtifactFileAtPath(file,hash,data.length)).toBe(true);
  expect(await verifyWorkflowArtifactFileAtPath(file,hash,data.length+1)).toBe(false);
  await fs.writeFile(file,'{"ok":false}');
  expect(await verifyWorkflowArtifactFileAtPath(file,hash)).toBe(false);
 });
});
