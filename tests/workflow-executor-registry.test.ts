import { afterEach, describe, expect, it } from "vitest";
import { registerWorkflowExecutor, resolveWorkflowExecutor } from "../src/main/workflows/executor-registry-core";
import type { WorkflowStageDefinition } from "../src/main/workflows/contracts";
const baseStage:WorkflowStageDefinition={id:"read-status",title:"读取状态",description:"",dependsOn:[],permission:"project.read",risk:"read_only",requiresApproval:false,idempotent:true,retryLimit:1,requiresValidation:true,inputs:[],outputs:[],config:{}};
const handler=async()=>({artifacts:[],validation:{status:"PASS" as const,validator:"test",version:"1",checkedAt:new Date(0).toISOString(),checks:[{id:"ok",passed:true,message:"ok"}],summary:"ok"}});
describe("workflow executor registry",()=>{
 const cleanups:Array<()=>void>=[];
 afterEach(()=>{while(cleanups.length)cleanups.pop()?.();});
 it("resolves only explicitly registered workflow-stage handlers",()=>{
  const registration={workflowId:"test.workflow",stageId:"read-status",permission:"project.read" as const,risk:"read_only" as const,execute:handler};
  cleanups.push(registerWorkflowExecutor(registration));
  expect(resolveWorkflowExecutor("test.workflow",baseStage)).toBe(registration);
  expect(()=>resolveWorkflowExecutor("other.workflow",baseStage)).toThrow(/没有注册/);
 });
 it("rejects duplicate registrations and mismatched permission declarations",()=>{
  const registration={workflowId:"test.workflow",stageId:"read-status",permission:"project.read" as const,risk:"read_only" as const,execute:handler};
  cleanups.push(registerWorkflowExecutor(registration));
  expect(()=>registerWorkflowExecutor(registration)).toThrow(/重复注册/);
  expect(()=>resolveWorkflowExecutor("test.workflow",{...baseStage,permission:"asset.read"})).toThrow(/不匹配/);
 });
 it("never allows arbitrary shell execution capability",()=>{
  expect(()=>registerWorkflowExecutor({workflowId:"test.workflow",stageId:"shell-step",permission:"shell.execute",risk:"external",execute:handler})).toThrow(/不允许注册 shell.execute/);
 });
});
