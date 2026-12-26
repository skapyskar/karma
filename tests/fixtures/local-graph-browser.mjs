import { setMeta, getMeta, putTasks, getOutbox, clearAccountData, localTransaction } from '../../src/lib/offline/db.ts';
import { taskGraphCommand, continueAutomaticTaskGraphs } from '../../src/lib/assistant/localTaskGraph.ts';
import { LOCAL_GRAPH_PREFIX, readLocalGraph } from '../../src/lib/assistant/localGraphJournal.ts';
import { reconcileWorkflowAck, verifyWorkflowPush } from '../../src/lib/offline/workflowReceipts.ts';
import { executeAlarmFencedFocus, ACCOUNT_FOCUS_KEY } from '../../src/lib/assistant/focusAuthority.ts';

// Isolated synthetic accounts only; real browser storage, simulated external effects.
const rows = account => ['DSA', 'OS', 'DBMS'].map((title,i)=>({id:`task${i}`,userId:account,title,version:3,type:'DAILY',tier:'C'}));
export async function seed(account) {
  await setMeta(account,'userProfile',{id:account}); await putTasks(account,rows(account));
}
export async function state(account,id) {
  const found=await readLocalGraph(account,id,()=>true),j=found.journal;
  return { states:j.progress.map(p=>p.state), operations:j.review.nodes.map(n=>n.operationId), archived:found.archived, out:await getOutbox(account), timer:await getMeta(account,ACCOUNT_FOCUS_KEY) };
}
export async function acknowledge(account,mutation) {
  await verifyWorkflowPush(account,[mutation],()=>{});
  await reconcileWorkflowAck(account,mutation,{clientMutationId:mutation.clientMutationId,status:'APPLIED',data:{...rows(account).find(r=>r.id===mutation.entityId),tier:mutation.payload.tier,version:4}},()=>{});
}
export function duplicateAck(account,mutation) {
  return reconcileWorkflowAck(account,mutation,{clientMutationId:mutation.clientMutationId,status:'APPLIED',data:{...rows(account).find(r=>r.id===mutation.entityId),tier:mutation.payload.tier,version:4}},()=>{});
}
let calls=[];
export function effects(){return [...calls];}
function ports(account,lost=false) {
  const request=async(path,init)=>{
    if(path!=='/api/assistant/reminders'||init.method!=='GET'||init.headers['X-Karma-Account']!==account) throw Error('Unexpected request');
    calls.push('read'); if(lost) throw Error('Simulated lost response');
    return new Response(JSON.stringify({reminders:[{id:'r',title:'Synthetic reminder'}]}));
  };
  const alarm={reserve:async()=>crypto.randomUUID(),finish:async()=> 'SCHEDULED',repair:async()=> 'STALE'};
  return {request,device:{startFocus:(minutes,current)=>{calls.push('focus');return executeAlarmFencedFocus(account,{kind:'start',minutes,taskId:null,taskTitle:null},current,alarm);},pauseMusic:async()=>{calls.push('audio');return {success:true,state:{playing:false}};}}};
}
export function command(account,nonce,text,lost=false){const p=ports(account,lost);return taskGraphCommand(account,nonce,text,()=>true,()=>{},p.request,p.device);}
export function automatic(account,nonce){const p=ports(account);return continueAutomaticTaskGraphs(account,nonce,()=>true,()=>{},p.request,p.device);}
export { clearAccountData as cleanup };

export async function fillGraphCapacity(account) {
  await localTransaction(account,['meta'],'readwrite',tx=>{const meta=tx.objectStore('meta');for(let i=0;i<255;i++)meta.put({key:LOCAL_GRAPH_PREFIX+crypto.randomUUID(),value:{legacy:true}});return()=>undefined;});
}
export async function previewAfterExpiry(account,nonce,id) {
  const found=await readLocalGraph(account,id,()=>true),clock=Date.now;
  try {Date.now=()=>found.journal.review.expires+1;return await command(account,nonce,'review task graph set OS to tier S');}finally{Date.now=clock;}
}

// Real browser IndexedDB admission; the ownership proof is synthetic, not a server lease.
export async function admitOfflineTask(account) {
  const {enqueueOfflineMutation}=await import('../../src/lib/offline/syncEngine.ts');
  return enqueueOfflineMutation(account,'CREATE_TASK','TASK','local_'+crypto.randomUUID(),{title:'Synthetic offline task'});
}
export async function offlineOwnership(account,enabled=true) {
  const {setDevicePolicy,setDeviceProof,setDeviceWritable,makeClientProof,clearDeviceProof}=await import('../../src/lib/activeDeviceClient.ts');
  if (!enabled) {clearDeviceProof();return;}
  setDevicePolicy(true,true);setDeviceProof(makeClientProof(account,'synthetic-holder','synthetic-lease',Date.now(),performance.now()));setDeviceWritable(true);
}
export async function offlineOwnershipReset() {
  const {setDevicePolicy}=await import('../../src/lib/activeDeviceClient.ts');setDevicePolicy(false);
}
export async function offlineOutbox(account) {return getOutbox(account);}
