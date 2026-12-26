import { inspectBackgroundTaskGraph, executeBackgroundTaskGraph } from "./localTaskGraph";
import { executeAccountFocus, executeAlarmFencedFocus, inspectAutomaticFocus } from "./focusAuthority";
import type { RecoverableFocusAlarmPort } from "./focusAlarmPort";
import { bindWorkerSnapshot, type CachedSnapshot } from "./workerReadiness";

const proofPattern=/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):([1-9]\d{0,2})$/;
type StorageReader=Pick<Storage,"getItem">;
type SnapshotReader=(account:string)=>Promise<CachedSnapshot>;

/** Sync may discover an eligible receipt, but cannot mutate the timer. */
export async function inspectWorkerAutomaticFocus(scope:string,storage:StorageReader,snapshot:SnapshotReader,
  allowed:(account:string,nonce:string)=>boolean,clock=Date.now):Promise<string|null> {
  const binding=await bindWorkerSnapshot(scope,storage,snapshot);
  if(binding.status!=="bound") return null;
  const current=()=>binding.current() && allowed(binding.account,binding.nonce);
  return inspectBoundAutomaticFocus(binding.account,binding.nonce,current,clock);
}

/** Reuse the already verified sync binding without loading another task snapshot. */
export async function inspectBoundAutomaticFocus(account:string,nonce:string,current:()=>boolean,clock=Date.now):Promise<string|null> {
  if(!current()) return null;
  const ready=await inspectAutomaticFocus(account,nonce,current,clock,true);
  if(!current()) return null;
  const graphProof=ready?null:await inspectBackgroundTaskGraph(account,nonce,current);
  if((!ready && !graphProof) || !current()) return null;
  // Background cannot migrate legacy notification ownership or bind a scope.
  const state=await executeAccountFocus(account,{kind:"status"},current,clock);
  if(!state.ok || !state.alarmIntent || !current()) return null;
  if(ready) return `${ready.proposalId}:${ready.minutes}`;
  return state.state.state==="idle" ? graphProof : null;
}

/** Separate native-authorized mode, with no arbitrary transcript or device command.
 * The exact preflight proof and background consent are rechecked at commit. */
export async function executeWorkerAutomaticFocus(scope:string,proof:string,storage:StorageReader,snapshot:SnapshotReader,
  auth:{account:string;current:()=>boolean;alarmPort:(nonce:string,current:()=>boolean)=>RecoverableFocusAlarmPort},clock=Date.now):Promise<{status:"automatic_focus_started"|"automatic_focus_deferred"}> {
  const deferred={status:"automatic_focus_deferred"} as const;
  try {
    if(proof.startsWith("graph:")) {
      if(!auth.current()) return deferred;
      const binding=await bindWorkerSnapshot(scope,storage,snapshot);
      if(binding.status!=="bound" || binding.account!==auth.account) return deferred;
      const current=()=>binding.current() && auth.current();
      const state=await executeAccountFocus(binding.account,{kind:"status"},current,clock);
      if(!state.ok || !state.alarmIntent || state.state.state!=="idle" || !current()) return deferred;
      const started=await executeBackgroundTaskGraph(binding.account,binding.nonce,proof,current,(minutes,eligible)=>executeAlarmFencedFocus(binding.account,{kind:"start",minutes,taskId:null,taskTitle:null},eligible,auth.alarmPort(binding.nonce,eligible),clock));
      return started && current()?{status:"automatic_focus_started"}:deferred;
    }
    const match=proof.match(proofPattern),minutes=Number(match?.[2]);
    if(!match || minutes<1 || minutes>180 || !auth.current()) return deferred;
    const binding=await bindWorkerSnapshot(scope,storage,snapshot);
    if(binding.status!=="bound" || binding.account!==auth.account) return deferred;
    const current=()=>binding.current() && auth.current();
    const ready=await inspectAutomaticFocus(binding.account,binding.nonce,current,clock,true);
    if(!ready || ready.proposalId!==match[1] || ready.minutes!==minutes || !current()) return deferred;
    const state=await executeAccountFocus(binding.account,{kind:"status"},current,clock);
    if(!state.ok || !state.alarmIntent || !current()) return deferred;
    const result=await executeAlarmFencedFocus(binding.account,{kind:"start",minutes,taskId:null,taskTitle:null},current,auth.alarmPort(binding.nonce,current),clock,undefined,ready);
    return result.ok && result.committedAt!==undefined && current()?{status:"automatic_focus_started"}:deferred;
  }catch{return deferred;}
}
