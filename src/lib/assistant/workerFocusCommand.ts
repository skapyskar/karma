import { accountFocusCueKey, executeAccountFocus, executeAlarmFencedFocus, inspectReviewedFocus } from "./focusAuthority";
import { reviewedFocusRequest } from "./focusWorkflowHandoff";
import { focusCommandResult, parseFocusCommand } from "./focusCommands";
import { bindWorkerSnapshot, type CachedSnapshot } from "./workerReadiness";
import type { CreateResult } from "./workerCreateCommand";
import type { RecoverableFocusAlarmPort } from "./focusAlarmPort";
import type { FocusTransition } from "./focusRuntime";

/** Only a complete, standalone, unlinked timer command may enter the native
 * authorization path. No AI interpretation, compound or reviewed handoff. */
export function workerFocusCommand(transcript: string) {
  if (!transcript.trim() || transcript.length > 4000) return null;
  const command = parseFocusCommand(transcript);
  return command && command.kind !== "status" && !(command.kind === "start" && command.taskQuery) ? command : null;
}

/** Legacy compatibility guard for callers without the native alarm port.
 * The packaged worker uses the migrated authority instead. */
export function backgroundFocusCuesOff(storage: Pick<Storage,"getItem">, account: string) {
  try {
    return ["karma-focus-end-notification-v1", "karma-routine-focus-end-cue-v1"].every(key => {
      const value=storage.getItem(accountFocusCueKey(account,key));
      return value===null || value==="false";
    });
  } catch { return false; }
}

export async function executeWorkerFocus(scope:string, transcript:string, turnId:string, conversationId:string,
  storage:Pick<Storage,"getItem">, readSnapshot:(account:string)=>Promise<CachedSnapshot>,
  authorization:{account:string;current:()=>boolean;alarmPort?:(nonce:string,current:()=>boolean)=>RecoverableFocusAlarmPort}, clock=Date.now):Promise<CreateResult> {
  try {
    const command=workerFocusCommand(transcript);
    if (!command || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(turnId)) return {status:"unsupported"};
    if (!authorization || !authorization.current()) return {status:"binding_mismatch"};
    const binding=await bindWorkerSnapshot(scope,storage,readSnapshot);
    if (binding.status!=="bound") return binding;
    const valid=()=>binding.account===authorization.account && binding.current() && authorization.current();
    if (!valid()) return {status:"binding_mismatch"};
    const port=authorization.alarmPort?.(binding.nonce,valid);
    const state=port ? await executeAccountFocus(binding.account,{kind:"status"},valid,clock) : null;
    if (port ? !state?.ok || !state.alarmIntent : !backgroundFocusCuesOff(storage,binding.account)) return {status:"command_failed",text:CUES_BLOCKED};
    const current=()=>valid() && (!!port || backgroundFocusCuesOff(storage,binding.account));
    const transition:FocusTransition=command.kind==="start" ? {kind:"start",minutes:command.minutes,taskId:null,taskTitle:null} : command.kind==="adjust" ? {kind:"adjust",seconds:command.seconds} : {kind:command.kind};
    const turn={id:turnId,transcript,conversationId};
    const result=port ? await executeAlarmFencedFocus(binding.account,transition,current,port,clock,turn) : await executeAccountFocus(binding.account,transition,current,clock,turn);
    if (!valid()) return {status:"binding_mismatch"};
    if (result.journalStatus && result.journalStatus!=="saved") return {status:result.journalStatus};
    if (!result.ok || result.committedAt===undefined) return {status:"command_failed",text:focusCommandResult(command,result).message};
    return {status:"create_complete",text:focusCommandResult(command,result).message+alarmWarning(result.alarmStatus)};
  } catch { return {status:"command_failed"}; }
}

const HANDOFF_PREFIX="focus-handoff:";
const HANDOFF_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const NO_HANDOFF="No matching ready Focus handoff. Check workflow status; no new timer was started.";
const CUES_BLOCKED="Focus-end cues are enabled or notification ownership is not initialized. Open Karma to update the timer. No change was made.";
const alarmWarning=(status?:string)=>status==="STALE"||status==="UNCERTAIN" ? " Completion cue scheduling could not be verified." : "";

/** Native dispatch must carry this exact proposal ID across authorization. */
export async function inspectWorkerReviewedFocus(scope:string, transcript:string, storage:Pick<Storage,"getItem">,
  readSnapshot:(account:string)=>Promise<CachedSnapshot>, clock=Date.now, nativeCutover=false):Promise<CreateResult | {status:"create_candidate";focusHandoffId:string}> {
  const minutes=reviewedFocusRequest(transcript);
  if (minutes===null) return {status:"command_failed",text:"Say start reviewed focus for the exact reviewed number of minutes."};
  const binding=await bindWorkerSnapshot(scope,storage,readSnapshot);
  if (binding.status!=="bound") return binding;
  const state=nativeCutover ? await executeAccountFocus(binding.account,{kind:"status"},binding.current,clock) : null;
  if (nativeCutover ? !state?.ok || !state.alarmIntent : !backgroundFocusCuesOff(storage,binding.account)) return {status:"command_failed",text:CUES_BLOCKED};
  const id=await inspectReviewedFocus(binding.account,binding.nonce,minutes,binding.current,clock);
  if (!binding.current()) return {status:"binding_mismatch"};
  return id?{status:"create_candidate",focusHandoffId:id}:{status:"command_failed",text:NO_HANDOFF};
}

export async function executeWorkerReviewedFocus(scope:string, transcript:string, turnId:string, conversationId:string, answer:string,
  storage:Pick<Storage,"getItem">, readSnapshot:(account:string)=>Promise<CachedSnapshot>,
  authorization:{account:string;current:()=>boolean;alarmPort?:(nonce:string,current:()=>boolean)=>RecoverableFocusAlarmPort},clock=Date.now):Promise<CreateResult> {
  try {
    const minutes=reviewedFocusRequest(transcript), id=answer.startsWith(HANDOFF_PREFIX)?answer.slice(HANDOFF_PREFIX.length):"";
    if (minutes===null || !HANDOFF_ID.test(id) || !HANDOFF_ID.test(turnId)) return {status:"command_failed",text:NO_HANDOFF};
    if (!authorization.current()) return {status:"binding_mismatch"};
    const binding=await bindWorkerSnapshot(scope,storage,readSnapshot);
    if (binding.status!=="bound") return binding;
    const valid=()=>binding.account===authorization.account && binding.current() && authorization.current();
    if (!valid()) return {status:"binding_mismatch"};
    const port=authorization.alarmPort?.(binding.nonce,valid);
    const state=port ? await executeAccountFocus(binding.account,{kind:"status"},valid,clock) : null;
    if (port ? !state?.ok || !state.alarmIntent : !backgroundFocusCuesOff(storage,binding.account)) return {status:"command_failed",text:CUES_BLOCKED};
    const current=()=>valid() && (!!port || backgroundFocusCuesOff(storage,binding.account));
    const transition={kind:"start",minutes,taskId:null,taskTitle:null} as const;
    const turn={id:turnId,transcript,conversationId}, reviewed={proposalId:id,nonce:binding.nonce,minutes};
    const result=port ? await executeAlarmFencedFocus(binding.account,transition,current,port,clock,turn,reviewed) : await executeAccountFocus(binding.account,transition,current,clock,turn,reviewed);
    if (!valid()) return {status:"binding_mismatch"};
    if (result.journalStatus && result.journalStatus!=="saved") return {status:result.journalStatus};
    if (!result.ok || result.committedAt===undefined) return {status:"command_failed",text:"The reviewed Focus start was not confirmed. Check workflow status and the current timer before trying again."};
    return {status:"create_complete",text:`The reviewed ${minutes}-minute Focus start was acknowledged and recorded on this device.`+alarmWarning(result.alarmStatus)};
  } catch {return {status:"command_failed"};}
}
