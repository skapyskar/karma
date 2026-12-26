import { completionDrafts, COMPLETION_DRAFT_KEY } from "../../src/lib/assistant/durableCompletion.ts";
import { parseLocalWorkflow, resolveLocalWorkflow } from "../../src/lib/assistant/localWorkflow.ts";
import { commitReviewedWorkflow, WORKFLOW_RECEIPT_PREFIX, WORKFLOW_QUEUED_REPLY } from "../../src/lib/assistant/localWorkflowCommit.ts";
import { BACKGROUND_CHAT_KEY, makeBackgroundChat } from "../../src/lib/assistant/backgroundChatJournal.ts";
import { getMeta, setMeta, putTasks, getOutbox, removeOutboxMutation, clearAccountData } from "../../src/lib/offline/db.ts";
import { readLatestWorkflowStatus } from "../../src/lib/offline/workflowReceipts.ts";
import { setDevicePolicy } from "../../src/lib/activeDeviceClient.ts";
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const eq = (a,b,message) => assert(JSON.stringify(a)===JSON.stringify(b),`${message}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const id = () => crypto.randomUUID();
export async function runWorkflowIndexedDbChecks() {
  const accounts=[], results=[];
  async function fixture() {
    const account=`test-local-workflow-${id()}`, nonce=id(); accounts.push(account);
    const rows=[{id:"dsa",userId:account,title:"DSA",type:"DAILY",version:1,tier:"C"},{id:"os",userId:account,title:"OS",type:"BACKLOG",version:2,tier:"C"}];
    await setMeta(account,"userProfile",{id:account}); await putTasks(account,rows);
    const plan=parseLocalWorkflow("rename DSA to Algorithms and set OS to tier A"), targets=resolveLocalWorkflow(plan,rows);
    const draft=await completionDrafts.saveWorkflow(account,nonce,id(),plan,targets,()=>true);
    assert(draft,"fixture draft saved");
    const receipt=()=>getMeta(account,WORKFLOW_RECEIPT_PREFIX+draft.proof.proposalId);
    const savedDraft=()=>getMeta(account,COMPLETION_DRAFT_KEY);
    return {account,nonce,rows,draft,receipt,savedDraft,commit:(turn=id(),current=()=>true,chat)=>commitReviewedWorkflow(account,nonce,draft.proof,turn,current,chat)};
  }
  const check=async (name,run)=>{await run();results.push(name);};
  try {
    await check("serializable confirmation race and durable queued receipt",async()=>{
      const f=await fixture(), a=id(), b=id();
      const outcome=await Promise.all([f.commit(a),f.commit(b)]);
      eq([...outcome].sort(),["duplicate","saved"],"exactly one winner");
      const queued=await getOutbox(f.account), receipt=await f.receipt();
      eq(queued.map(m=>m.entityId),["dsa","os"],"two ordered mutations");
      eq(queued.map(m=>m.clientMutationId),receipt.steps.map(s=>s.mutationId),"matching IDs");
      eq(await f.savedDraft(),null,"approval consumed");
      eq(queued.map(m=>m.workflowProposalId),[receipt.proposalId,receipt.proposalId],"durable workflow links");
      eq((await readLatestWorkflowStatus(f.account)).steps.map(s=>s.state),["pending","pending"],"latest pointer committed");
      assert([a,b].includes(receipt.turnId),"winning turn persisted");
      for(const m of queued) await removeOutboxMutation(f.account,m.clientMutationId);
      eq((await readLatestWorkflowStatus(f.account)).steps.map(s=>s.state),["uncertain","uncertain"],"absence is not confirmation");
      eq(await f.commit(),"duplicate","receipt prevents replay after drain");
      eq(await getOutbox(f.account),[],"no requeue");
    });
    await check("second-task version change rejects both writes",async()=>{
      const f=await fixture();await putTasks(f.account,[{...f.rows[1],version:3}]);
      eq(await f.commit(),"stale","stale second task");eq(await getOutbox(f.account),[],"no outbox writes");eq(await f.receipt(),null,"no receipt");
    });
    await check("background chat, receipt and both steps commit together",async()=>{
      const f=await fixture(),turn=id(),chat=makeBackgroundChat(turn,"Confirm action",WORKFLOW_QUEUED_REPLY);
      eq(await f.commit(turn,()=>true,chat),"saved","background commit");
      const inbox=await getMeta(f.account,BACKGROUND_CHAT_KEY);
      eq(inbox.pending,[chat],"background chat persisted");eq((await getOutbox(f.account)).length,2,"two edits");assert(await f.receipt(),"receipt persisted");
    });
    await check("transaction abort rolls back first queued step, chat, receipt and approval consumption",async()=>{
      const f=await fixture(),turn=id(),chat=makeBackgroundChat(turn,"Confirm action",WORKFLOW_QUEUED_REPLY);
      const orig=IDBObjectStore.prototype.add;let inserts=0;
      IDBObjectStore.prototype.add=function(...args){if(this.name==="outbox" && ++inserts===2)throw new DOMException("injected failure","QuotaExceededError");return orig.apply(this,args);};
      try {eq(await f.commit(turn,()=>true,chat),"journal_invalid","injected write failure");}
      finally {IDBObjectStore.prototype.add=orig;}
      eq(await readLatestWorkflowStatus(f.account),null,"latest pointer rolled back");
      eq(inserts,2,"fault hit second insert");eq(await getOutbox(f.account),[],"first queued step rolled back");eq(await f.receipt(),null,"receipt absent");eq(await getMeta(f.account,BACKGROUND_CHAT_KEY),null,"chat rolled back");eq(await f.savedDraft(),f.draft,"original draft retained, requires fresh review");
      eq(await f.commit(),"saved","fresh confirmation may succeed");
    });
    await check("account revocation and enforced ownership prevent admission",async()=>{
      const f=await fixture();let checks=0;
      eq(await f.commit(id(),()=>++checks===1),"binding_mismatch","live fence failed");eq(await getOutbox(f.account),[],"no queued writes");
      setDevicePolicy(true);
      try {eq(await f.commit(),"journal_invalid","unavailable ownership");} finally {setDevicePolicy(false);}
      eq(await getOutbox(f.account),[],"no writes with enforcement");
    });
    await check("full background journal blocks both edits",async()=>{
      const f=await fixture();const pending=Array.from({length:32},()=>makeBackgroundChat(id(),"Question","Answer"));await setMeta(f.account,BACKGROUND_CHAT_KEY,{pending,seen:[]});
      const turn=id();eq(await f.commit(turn,()=>true,makeBackgroundChat(turn,"Confirm action",WORKFLOW_QUEUED_REPLY)),"journal_full","journal full");
      eq(await getOutbox(f.account),[],"no effects");eq(await f.receipt(),null,"no receipt");eq(await f.savedDraft(),f.draft,"draft retained");
    });
    return results;
  } finally {for(const account of accounts) await clearAccountData(account);}
}
