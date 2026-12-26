import { localTransaction, setMeta, getOutbox, getLocalTasks, putTasks, removeOutboxMutation, clearAccountData } from "../../src/lib/offline/db.ts";
import { WORKFLOW_RECEIPT_PREFIX, LATEST_WORKFLOW_KEY, readLatestWorkflowStatus, reconcileWorkflowAck, retryWorkflowMutation, verifyWorkflowPush, recordWorkflowResolution, formatWorkflowStatus } from "../../src/lib/offline/workflowReceipts.ts";
const assert=(v,msg)=>{if(!v)throw Error(msg);};
const eq=(a,b,msg)=>assert(JSON.stringify(a)===JSON.stringify(b),`${msg}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const rejects=async(run,msg)=>{let failed=false;try{await run();}catch{failed=true;}assert(failed,msg);};
const uuid=()=>crypto.randomUUID();
export async function runWorkflowReconciliationChecks() {
  const accounts=[], results=[];
  const check=async(name,fn)=>{await fn();results.push(name);};
  async function fixture(){
    const account="workflow-reconcile-"+uuid(), proposalId=uuid(), key=WORKFLOW_RECEIPT_PREFIX+proposalId;
    accounts.push(account);
    const rows=[{id:"dsa",userId:account,version:7,title:"DSA",type:"DAILY",tier:"C"},{id:"os",userId:account,version:3,title:"OS",type:"BACKLOG",tier:"C"}];
    const mutations=rows.map((r,i)=>({clientMutationId:uuid(),operation:"UPDATE_TASK",entityType:"TASK",entityId:r.id,workflowProposalId:proposalId,payload:{taskId:r.id,expectedVersion:r.version,timeZone:"UTC",...(i===0?{title:"Algorithms"}:{tier:"A"})},createdAt:100+i,retries:0}));
    const receipt={proposalId,turnId:uuid(),queuedAt:100,steps:rows.map((r,i)=>({taskId:r.id,mutationId:mutations[i].clientMutationId,expectedVersion:r.version,reviewedPayload:mutations[i].payload,label:r.title}))};
    await setMeta(account,"userProfile",{id:account}); await putTasks(account,rows);
    await localTransaction(account,["meta","outbox"],"readwrite",tx=>{const meta=tx.objectStore("meta");meta.put({key,value:receipt});meta.put({key:LATEST_WORKFLOW_KEY,value:proposalId});for(const m of mutations)tx.objectStore("outbox").add(m);return()=>undefined;});
    const applied=(i)=>({clientMutationId:mutations[i].clientMutationId,status:"APPLIED",data:{...rows[i],version:rows[i].version+1,...(i===0?{title:"Algorithms"}:{tier:"A"})}});
    const conflict=(i)=>({clientMutationId:mutations[i].clientMutationId,status:"CONFLICT",data:{serverTask:{...rows[i],version:rows[i].version+2}},error:"Version conflict"});
    const ack=(i,a=applied(i),current=()=>{})=>reconcileWorkflowAck(account,mutations[i],a,current);
    const state=async()=> (await readLatestWorkflowStatus(account)).steps.map(s=>s.state);
    return {account,proposalId,key,rows,mutations,receipt,applied,conflict,ack,state};
  }
  try {
    await check("separate acknowledgements survive outbox drain and runtime restart",async()=>{
      const f=await fixture();eq(await f.state(),["pending","pending"],"initial");await verifyWorkflowPush(f.account,f.mutations,()=>{});
      await f.ack(0);eq(await f.state(),["applied","pending"],"partial acknowledgement");eq((await getOutbox(f.account)).length,1,"only pending row remains");
      await f.ack(1);eq(await f.state(),["applied","applied"],"both confirmed");eq(await getOutbox(f.account),[],"drained");
      const status=await readLatestWorkflowStatus(f.account);assert(status.complete,"completion proof");assert(formatWorkflowStatus(status).includes("both original edits confirmed"),"honest reply");
    });
    await check("duplicate/replayed acknowledgements do not resurrect mutations or overwrite newer task state",async()=>{
      const f=await fixture();await Promise.all([f.ack(0),f.ack(0)]);await putTasks(f.account,[{...f.rows[0],version:10,title:"Later"}]);await f.ack(0);
      await retryWorkflowMutation(f.account,{...f.mutations[0],retries:1},()=>{});eq((await getOutbox(f.account)).length,1,"no resurrected entry");
      eq((await getLocalTasks(f.account)).find(t=>t.id==="dsa").title,"Later","newer snapshot retained");
      await rejects(()=>f.ack(0,f.conflict(0)),"conflicting historical acknowledgement rejected");eq(await f.state(),["applied","pending"],"immutable outcome");
    });
    await check("lost response retains original ID and a later server receipt resolves it",async()=>{
      const f=await fixture();await retryWorkflowMutation(f.account,{...f.mutations[0],retries:1,nextRetryAt:1234},()=>{});eq(await f.state(),["pending","pending"],"no evidence yet");
      const row=(await getOutbox(f.account)).find(r=>r.entityId==="dsa");eq(row.clientMutationId,f.mutations[0].clientMutationId,"same stable ID");eq(row.retries,1,"backoff retained");
      await verifyWorkflowPush(f.account,[row],()=>{});await f.ack(0);eq(await f.state(),["applied","pending"],"replayed result committed");
    });
    await check("mixed applied/conflict and applied/rejected outcomes never claim completion",async()=>{
      for(const type of ["CONFLICT","REJECTED"]){const f=await fixture();await f.ack(0);await f.ack(1,type==="CONFLICT"?f.conflict(1):{clientMutationId:f.mutations[1].clientMutationId,status:type,error:"Invalid task values"});
        eq(await f.state(),["applied",type.toLowerCase()],"individual outcomes");assert(!(await readLatestWorkflowStatus(f.account)).complete,"not complete");const rows=await getOutbox(f.account);eq(rows.length,1,"blocked row retained");assert(rows[0].rejected||rows[0].conflictServerTask,"blocked row");}
    });
    await check("conflict disposition keeps original outcome; manual retry is a new unlinked operation",async()=>{
      for(const resolution of ["keep_server","force_local"]){const f=await fixture();await f.ack(0);await f.ack(1,f.conflict(1));const m=(await getOutbox(f.account))[0];
        await localTransaction(f.account,["meta","outbox"],"readwrite",tx=>{const store=tx.objectStore("outbox");recordWorkflowResolution(tx,m,resolution,()=>{if(resolution==="force_local")store.add({...m,clientMutationId:uuid(),workflowProposalId:undefined,conflictServerTask:undefined,payload:{...m.payload,expectedVersion:m.conflictServerTask.version}});store.delete(m.clientMutationId);});return()=>undefined;});
        const status=await readLatestWorkflowStatus(f.account);eq(status.steps[1].state,"conflict","historical result");eq(status.steps[1].resolution,resolution==="keep_server"?"discarded":"reapplied_separately","disposition");assert(!status.complete,"not retroactive success");
        const rows=await getOutbox(f.account);eq(rows.length,resolution==="force_local"?1:0,"manual retry or discard");if(rows.length)assert(rows[0].clientMutationId!==m.clientMutationId&&rows[0].workflowProposalId===undefined,"new unlinked operation");}
    });
    await check("wrong ID, account, version, fields or malformed acknowledgement leaves queue intact",async()=>{
      const f=await fixture(), a=f.applied(0);
      for(const bad of [{...a,clientMutationId:uuid()},{...a,data:{...a.data,userId:"other"}},{...a,data:{...a.data,id:"os"}},{...a,data:{...a.data,version:7}},{...a,data:{...a.data,title:"Wrong"}},{...a,data:null},{...a,status:"DUPLICATE"},{...a,status:"CONFLICT",data:{serverTask:{...a.data,userId:"other"}}}])await rejects(()=>f.ack(0,bad),"invalid ack rejected");
      eq(await f.state(),["pending","pending"],"no false terminal outcome");eq((await getOutbox(f.account)).length,2,"outbox preserved");
    });
    await check("aborted receipt write rolls back task and outbox change together",async()=>{
      const f=await fixture(), orig=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==="meta"&&args[0]?.key===f.key)throw Error("Injected storage failure");return orig.apply(this,args);};
      try{await rejects(()=>f.ack(0),"storage failure aborts");}finally{IDBObjectStore.prototype.put=orig;}
      eq(await f.state(),["pending","pending"],"receipt rolled back");eq((await getOutbox(f.account)).length,2,"outbox retained");eq((await getLocalTasks(f.account)).find(t=>t.id==="dsa").title,"DSA","task rolled back");await f.ack(0);
    });
    await check("revoked binding or missing receipt blocks send and acknowledgement",async()=>{
      const f=await fixture();let calls=0;await rejects(()=>f.ack(0,f.applied(0),()=>{if(++calls>1)throw Error("revoked");}),"revoked before transaction writes");eq(await f.state(),["pending","pending"],"no revoked writes");
      await localTransaction(f.account,["outbox"],"readwrite",tx=>{tx.objectStore("outbox").put({...f.mutations[0],payload:{...f.mutations[0].payload,title:"Unreviewed"}});return()=>undefined;});
      const tampered=await getOutbox(f.account);await rejects(()=>verifyWorkflowPush(f.account,tampered,()=>{}),"reviewed fields cannot change");
      await setMeta(f.account,f.key,null);await rejects(()=>verifyWorkflowPush(f.account,f.mutations,()=>{}),"missing receipt blocks send");await rejects(()=>f.ack(0),"missing receipt blocks ack");eq(await f.state(),["uncertain","uncertain"],"missing journal not success");eq((await getOutbox(f.account)).length,2,"no dropped mutations");
    });
    await check("missing outbox and legacy ambiguous server receipt are not success evidence",async()=>{
      const f=await fixture();await removeOutboxMutation(f.account,f.mutations[0].clientMutationId);await f.ack(1,{clientMutationId:f.mutations[1].clientMutationId,status:"REJECTED",error:"Mutation ID already used with different arguments"});eq(await f.state(),["uncertain","uncertain"],"neither step confirmed");assert(!(await readLatestWorkflowStatus(f.account)).complete,"no dependency readiness");
      await rejects(()=>f.ack(0),"missing outbox without prior receipt cannot be filled by late ack");
    });
    await check("first late receipt preserves newer snapshot and tombstone",async()=>{
      const f=await fixture();await putTasks(f.account,[{...f.rows[0],version:12,title:"Changed elsewhere"}]);await localTransaction(f.account,["tasks","meta"],"readwrite",tx=>{tx.objectStore("tasks").delete("os");tx.objectStore("meta").put({key:"deleted:os",value:true});return()=>undefined;});await f.ack(0);await f.ack(1);const rows=await getLocalTasks(f.account);eq(rows.map(r=>[r.id,r.title]),[["dsa","Changed elsewhere"]],"no rollback of newer state or resurrection");eq(await f.state(),["applied","applied"],"historical receipts retained");
    });
    return results;
  }finally{for(const account of accounts)await clearAccountData(account);}
}
