import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith(".")&&!specifier.endsWith(".ts")&&context.parentURL&&existsSync(fileURLToPath(new URL(`${specifier}.ts`,context.parentURL))))return nextResolve(`${specifier}.ts`,context);return nextResolve(specifier,context);}});
const {dependencyOrder,dependencyEvidence,dependencyClosed,readyDependencyNodes}=await import("../src/lib/assistant/dependencyGraph.ts");
const {localMutationGraph,workflowPrerequisitesApplied,summarizeWorkflow}=await import("../src/lib/offline/workflowReceipts.ts");
const node=(id,...dependsOn)=>({id,dependsOn});
const diamond=[node("d","b","c"),node("c","a"),node("a"),node("b","a"),node("e")];
test("shared topology supports stable fan-out and fan-in in review order",()=>{
 assert.deepEqual(dependencyOrder(diamond),["a","e","c","b","d"]);
 assert.deepEqual(readyDependencyNodes(diamond,new Set()).map(n=>n.id),["a","e"]);
 assert.deepEqual(readyDependencyNodes(diamond,new Set(["a","c","e"])).map(n=>n.id),["b"]);
 assert.deepEqual(readyDependencyNodes(diamond,new Set(["a","b","c","e"])).map(n=>n.id),["d"]);
});
test("invalid graph is rejected regardless of apparent progress",()=>{
 for(const graph of [[],[node("a","a")],[node("a","b"),node("b","a")],[node("a","absent")],[node("a"),node("a")],[node("a"),node("b","a","a")]]){
  assert.equal(dependencyOrder(graph),null);assert.equal(dependencyClosed(graph,new Set()),false);
 }
});
test("restored completion must be dependency closed",()=>{
 for(const ids of [["d"],["a","b","d"],["absent"],["c"]])assert.equal(dependencyClosed(diamond,new Set(ids)),false);
 for(const ids of [[],["e"],["a","b"],["a","b","c","d"]])assert.equal(dependencyClosed(diamond,new Set(ids)),true);
});
test("only authoritative applied evidence satisfies every edge",()=>{
 for(const [b,expected] of [["applied","applied"],["pending","pending"],["blocked","blocked"],["uncertain","uncertain"],[undefined,"uncertain"]]){
  const evidence=new Map([["a","applied"]]);if(b)evidence.set("b",b);
  assert.equal(dependencyEvidence(["a","b"],evidence),expected);
 }
 assert.equal(dependencyEvidence(["a","b"],new Map([["a","blocked"],["b","uncertain"]])),"uncertain");
});
const steps=[{taskId:"a",mutationId:"m1",expectedVersion:0,label:"A",outcome:{status:"applied",version:1}},{taskId:"b",mutationId:"m2",expectedVersion:0,label:"B",outcome:{status:"applied",version:1}}];
test("local receipt projection retains immutable independent or ordered edges",()=>{
 const receipt={steps};assert.deepEqual(localMutationGraph(receipt),[node("m1"),node("m2")]);assert.equal(workflowPrerequisitesApplied(receipt),true);
 const ordered={...receipt,dependency:"after_first_applied",release:"queued"};assert.deepEqual(localMutationGraph(ordered),[node("m1"),node("m2","m1")]);assert.equal(workflowPrerequisitesApplied(ordered),true);
 for(const release of ["waiting","blocked","cancelled"])assert.equal(workflowPrerequisitesApplied({...ordered,release}),false);
 assert.equal(workflowPrerequisitesApplied({steps:[]}),false);assert.equal(workflowPrerequisitesApplied({...ordered,steps:[steps[0],{...steps[1],outcome:undefined}]}),false);
});
test("local terminal summary cannot turn contradictory outbox evidence into readiness",()=>{
 const receipt={steps,focusAfter:{minutes:25,expires:Date.now()+60000,state:"waiting"}};
 assert.equal(summarizeWorkflow(receipt,[]).steps.at(-1).state,"ready");
 assert.equal(summarizeWorkflow(receipt,[{clientMutationId:"m1"}]).steps.at(-1).state,"uncertain");
 assert.equal(summarizeWorkflow({...receipt,steps:[steps[0],{...steps[1],outcome:{status:"rejected"}}]},[]).steps.at(-1).state,"blocked");
});
