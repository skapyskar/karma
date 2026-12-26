import { assertDeviceWritable } from "../activeDeviceClient";
import { localTransaction } from "../offline/db";
import { executeFocusTransition, readFocusRuntime, FOCUS_SESSION_KEY, type FocusTransition, type FocusTransitionResult } from "./focusRuntime";
import { focusCommandResult } from "./focusCommands";
import { appendBackgroundChat, decodeBackgroundInbox, makeBackgroundChat, groupBackgroundTurn, BACKGROUND_CHAT_KEY, BACKGROUND_EFFECT_RECEIPT_PREFIX, MAX_BACKGROUND_EFFECT_RECEIPTS, type SaveBackgroundResult } from "./backgroundChatJournal";
import { WORKFLOW_RECEIPT_PREFIX, type LocalWorkflowReceipt } from "../offline/workflowReceipts";
import { decodeFocusAlarmIntent, makeFocusAlarmIntent, validFocusAlarmToken, type FocusAlarmIntent, type FocusAlarmOutcome, type FocusAlarmPort, type FocusCueTransition } from "./focusAlarmIntent";
import type { RecoverableFocusAlarmPort } from "./focusAlarmPort";
import { withReadyDeviceWorkflow } from "./deviceWorkflowAdmission";
import { getWakeSessionNonce } from "../voice/wakeSessionNonce";

export const ACCOUNT_FOCUS_KEY = "focus-session-v2";
export const FOCUS_AUTHORITY_CHANNEL = "karma:focus-authority-v2";
export const accountFocusCueKey = (account: string, key: string) => `${key}:${encodeURIComponent(account)}`;
export type AccountFocusResult = FocusTransitionResult & { committedAt?: number; journalStatus?: SaveBackgroundResult | "receipt_full"; alarmIntent?: FocusAlarmIntent; alarmStatus?: FocusAlarmOutcome };
export type ReviewedFocusBinding = { proposalId: string; nonce: string; minutes: number; automatic?:true; backgroundAutomatic?:true };

/** Resolve the latest reviewed workflow within the caller's transaction. The
 * native authorization round trip must not silently switch proposal identity. */
function readyFocusHandoff(tx: IDBTransaction, account: string, nonce: string, minutes: number | undefined,
  current: () => boolean, clock: () => number, expected: string | undefined,
  done: (receipt: LocalWorkflowReceipt, at: number) => void, automatic=false, backgroundAutomatic=false) {
  withReadyDeviceWorkflow(tx, account, {kind:"focus",nonce,minutes,automatic,backgroundAutomatic}, current, clock, expected, done);
}

/** Read-only preflight. This ID is routing evidence, not authorization. */
export async function inspectReviewedFocus(account:string, nonce:string, minutes:number, current:()=>boolean, clock=Date.now):Promise<string|null> {
  try {
    if (!current()) return null;
    const id=await localTransaction<string|null>(account,["meta","outbox"],"readonly",tx=>{
      let ready:string|null=null;
      readyFocusHandoff(tx,account,nonce,minutes,current,clock,undefined,r=>{ready=r.proposalId;});
      return ()=>ready;
    });
    return current()?id:null;
  } catch { return null; }
}
/** No transcript or synthetic chat is needed for an explicitly opted-in automatic handoff. */
export async function inspectAutomaticFocus(account:string,nonce:string,current:()=>boolean,clock=Date.now, backgroundAutomatic=false):Promise<ReviewedFocusBinding|null> {
  try {
    if (!current()) return null;
    const binding=await localTransaction<ReviewedFocusBinding|null>(account,["meta","outbox"],"readonly",tx=>{
      let ready:ReviewedFocusBinding|null=null;
      readyFocusHandoff(tx,account,nonce,undefined,current,clock,undefined,r=>{ if(r.focusAfter) ready={proposalId:r.proposalId,nonce,minutes:r.focusAfter.minutes,automatic:true,...(backgroundAutomatic && {backgroundAutomatic:true as const})}; },true,backgroundAutomatic);
      return ()=>ready;
    });
    return current()?binding:null;
  } catch {return null;}
}
export type BackgroundFocusTurn = { id: string; transcript: string; conversationId: string };
const unavailable = (): AccountFocusResult => ({ ok: false, reason: "storage-unverified" });

/** Foreground binding is captured once; never regenerate a nonce while checking it. */
export function captureForegroundFocusBinding(account: string): (() => boolean) {
  try {
    if (!account || window.localStorage.getItem("karma.mobile.account") !== account) return () => false;
    const nonce = getWakeSessionNonce();
    return () => {
      try { return !!nonce && window.localStorage.getItem("karma.mobile.account") === account && window.localStorage.getItem("karma-wake-session-v1") === nonce; }
      catch { return false; }
    };
  } catch { return () => false; }
}

/** One same-origin, account-scoped transaction owns every timer transition.
 * The current callback is a mandatory runtime authorization fence, not an IDB
 * credential. Background callers must additionally satisfy native authorization.
 * Never import the legacy unowned localStorage snapshot into an account. */
export async function executeAccountFocus(account: string, command: FocusTransition, current: () => boolean, clock = Date.now, turn?: BackgroundFocusTurn, reviewed?: ReviewedFocusBinding): Promise<AccountFocusResult> {
  return executeFocusTransaction(account,command,current,clock,turn,reviewed);
}

/** The opt-in reservation protocol is intentionally not installed by either
 * production runtime yet. Once an alarm intent exists, legacy writers cannot
 * alter its timer. The cutover must wire every writer before enabling it. */
export async function executeAlarmFencedFocus(account:string, command:FocusTransition|FocusCueTransition, current:()=>boolean,
  port:FocusAlarmPort, clock=Date.now, turn?:BackgroundFocusTurn, reviewed?:ReviewedFocusBinding):Promise<AccountFocusResult> {
  if (command.kind==="status") return executeAccountFocus(account,command,current,clock);
  try {
    if (!account || account.length>128 || !current()) return unavailable();
    assertDeviceWritable(account);
    const token=await port.reserve();
    if (!validFocusAlarmToken(token) || !current()) return unavailable();
    let transactionCompleted=false;
    const result=await executeFocusTransaction(account,command,current,clock,turn,reviewed,token,()=>{transactionCompleted=true;});
    // A verified rejection may renew the unchanged timer's intent, under the
    // still-exclusive reservation. Never do this after an unknown outcome.
    let intent=result.alarmIntent;
    if (!intent && !result.ok && transactionCompleted && current()) {
      intent=await preserveUnchangedAlarm(account,current,clock,token) ?? undefined;
    }
    if (!intent || intent.token!==token || !current()) return {...result,alarmStatus:"UNCERTAIN"};
    let alarmStatus:FocusAlarmOutcome="UNCERTAIN";
    try {alarmStatus=await port.finish(token,intent.deadline);} catch { /* durable intent remains available for reconciliation */ }
    return current()?{...result,alarmIntent:intent,alarmStatus}:unavailable();
  } catch {return unavailable();}
}

/** Only for a completed transaction that made no timer effect. The native
 * reservation remains exclusive; read the unchanged row and renew its intent.
 * If even this transaction fails, leave the reservation fenced. */
async function preserveUnchangedAlarm(account:string,current:()=>boolean,clock:()=>number,token:string):Promise<FocusAlarmIntent|null> {
  try {
    return await localTransaction<FocusAlarmIntent|null>(account,["meta"],"readwrite",tx=>{
      const meta=tx.objectStore("meta"),row=meta.get(ACCOUNT_FOCUS_KEY),profile=meta.get("userProfile");
      let result:FocusAlarmIntent|null=null;
      profile.onsuccess=()=>{try {
        if (!current() || profile.result?.value?.id!==account) return;
        assertDeviceWritable(account);
        const value=row.result?.value;
        if (row.result && (!value || value.account!==account || typeof value.snapshot!=="string")) return;
        const old=decodeFocusAlarmIntent(value?.alarmIntent);
        if (value?.alarmIntent!==undefined && !old) return;
        const now=clock();
        if (!Number.isSafeInteger(now) || now<=0) return;
        const session=readFocusRuntime({getItem:()=>value?.snapshot??null,setItem:()=>{}},FOCUS_SESSION_KEY,now);
        if (!session) return;
        const intent=makeFocusAlarmIntent(token,old,session,session,{kind:"status"},now);
        if (!intent || !current()) return;
        assertDeviceWritable(account);
        meta.put({key:ACCOUNT_FOCUS_KEY,value:{account,snapshot:JSON.stringify(session),alarmIntent:intent}});
        result=intent;
      }catch{tx.abort();}};
      return ()=>result;
    });
  } catch {return null;}
}

/** Recovery may use only the exact committed intent, never a guessed deadline.
 * The native adapter validates the token, scope and phase again at finish/repair.
 * A reservation without a corresponding durable intent needs lifecycle recovery. */
export async function reconcileFocusAlarm(account:string,current:()=>boolean,port:FocusAlarmPort):Promise<FocusAlarmOutcome> {
  try {
    if (!current()) return "STALE";
    const intent=await localTransaction<FocusAlarmIntent|null>(account,["meta"],"readonly",tx=>{
      const meta=tx.objectStore("meta"), row=meta.get(ACCOUNT_FOCUS_KEY), profile=meta.get("userProfile");
      return ()=>{
        if (!current() || profile.result?.value?.id!==account || row.result?.value?.account!==account) return null;
        const value=row.result.value, decoded=decodeFocusAlarmIntent(value.alarmIntent);
        if (!decoded || typeof value.snapshot!=="string") return null;
        const raw=JSON.parse(value.snapshot);
        // Validate raw timer (without expiring the historical deadline) before
        // allowing a native replay of the exact stored intent.
        if (!readFocusRuntime({getItem:()=>value.snapshot,setItem:()=>{}},FOCUS_SESSION_KEY,1) ||
            (raw.endsAt!==null && (!Number.isSafeInteger(raw.endsAt) || raw.endsAt<=0)) ||
            decoded.deadline!==((decoded.persistent||decoded.routine) ? raw.endsAt??0 : 0)) return null;
        return decoded;
      };
    });
    if (!intent || !current()) return "STALE";
    const finished=await port.finish(intent.token,intent.deadline);
    if (!current()) return "STALE";
    if (finished!=="STALE" || !intent.deadline) return finished;
    const repaired=await port.repair(intent.token,intent.deadline);
    return current()?repaired:"STALE";
  } catch {return "UNCERTAIN";}
}

/** Explicit startup recovery only. First replay exact committed evidence. If
 * there is no match, native may replace a reservation from a dead process, not
 * a live writer. Re-read the committed timer in a new serialized transaction.
 * Never recover by re-executing the user's original command. */
export async function recoverFocusAlarmAfterProcessDeath(account:string,current:()=>boolean,port:RecoverableFocusAlarmPort,clock=Date.now):Promise<FocusAlarmOutcome> {
  try {
    if (!current()) return "STALE";
    assertDeviceWritable(account);
    const exact=await reconcileFocusAlarm(account,current,port);
    if (exact!=="STALE" || !current()) return exact;
    const token=await port.recover();
    if (!validFocusAlarmToken(token) || !current()) return "STALE";
    const intent=await preserveUnchangedAlarm(account,current,clock,token);
    if (!intent || !current()) return "UNCERTAIN";
    const result=await port.finish(token,intent.deadline);
    return current()?result:"STALE";
  } catch {return "UNCERTAIN";}
}

async function executeFocusTransaction(account: string, command: FocusTransition | FocusCueTransition, current: () => boolean, clock = Date.now, turn?: BackgroundFocusTurn, reviewed?: ReviewedFocusBinding, alarmToken?:string, onTransactionComplete?:()=>void): Promise<AccountFocusResult> {
  try {
    if (!account || account.length > 128 || !current()) return unavailable();
    const writes = command.kind !== "status";
    if (command.kind==="set-focus-cue" && (!alarmToken || turn || reviewed)) return unavailable();
    if (reviewed?.backgroundAutomatic && !reviewed.automatic) return unavailable();
    if (reviewed && ((!turn && !(reviewed.automatic && alarmToken)) || (turn && reviewed.automatic) || command.kind!=="start" || command.minutes!==reviewed.minutes || command.taskId!==null || command.taskTitle!==null)) return unavailable();
    // A journaled effect must be a single ordinary timer control, never a selection or read.
    if (turn && (!makeBackgroundChat(turn.id, turn.transcript, "Pending", 1) ||
        !(command.kind === "start" || command.kind === "pause" || command.kind === "resume" || command.kind === "stop" || command.kind === "adjust"))) return unavailable();
    if (writes) assertDeviceWritable(account);
    const result = await localTransaction<AccountFocusResult>(account, reviewed ? ["meta","outbox"] : ["meta"], writes ? "readwrite" : "readonly", tx => {
      const meta = tx.objectStore("meta"), row = meta.get(ACCOUNT_FOCUS_KEY), profile = meta.get("userProfile");
      const receiptKey = turn ? BACKGROUND_EFFECT_RECEIPT_PREFIX + turn.id : "";
      const receipt = turn ? meta.get(receiptKey) : null;
      const inbox = turn ? meta.get(BACKGROUND_CHAT_KEY) : null;
      const count = turn ? meta.count(IDBKeyRange.bound(BACKGROUND_EFFECT_RECEIPT_PREFIX, BACKGROUND_EFFECT_RECEIPT_PREFIX + "\uffff")) : null;
      let result = unavailable();
      const apply = (reviewedReceipt?:LocalWorkflowReceipt, reviewedAt?:number) => {
        try {
          if (!current() || profile.result?.value?.id !== account) return;
          if (writes) assertDeviceWritable(account);
          if (turn && receipt && inbox && count) {
            if (receipt.result !== undefined) { result = {...unavailable(), journalStatus:"duplicate"}; return; }
            if (count.result >= MAX_BACKGROUND_EFFECT_RECEIPTS) { result = {...unavailable(),journalStatus:"receipt_full"}; return; }
          }
          const stored = row.result;
          if (stored && (stored.value?.account !== account || typeof stored.value?.snapshot !== "string")) return;
          let snapshot: string | null = stored ? stored.value.snapshot : null;
          const now = reviewedAt ?? clock();
          const oldIntent=decodeFocusAlarmIntent(stored?.value?.alarmIntent);
          // No legacy writer may bypass the native reservation once this
          // account has entered the new protocol. Read-only status is safe.
          if (writes && stored?.value?.alarmIntent!==undefined && (!oldIntent || !alarmToken)) return;
          const storage={getItem:()=>snapshot,setItem:(_key:string,value:string)=>{snapshot=value;}};
          const before=alarmToken?readFocusRuntime(storage,FOCUS_SESSION_KEY,now):null;
          if (alarmToken && !before) return;
          const next=executeFocusTransition(storage,command.kind==="set-focus-cue"?{kind:"status"}:command,now,FOCUS_SESSION_KEY);
          if (!next.ok) {
            if (reviewed?.automatic && reviewedReceipt?.focusAfter && (next.reason==="running" || next.reason==="paused") && current()) {
              assertDeviceWritable(account);
              meta.put({key:WORKFLOW_RECEIPT_PREFIX+reviewedReceipt.proposalId,value:{...reviewedReceipt,focusAfter:{...reviewedReceipt.focusAfter,autoBlocked:true}}});
            }
            result = next; return;
          }
          const alarmIntent=alarmToken && before ? makeFocusAlarmIntent(alarmToken,oldIntent,before,next.session,command,now) : null;
          if (alarmToken && !alarmIntent) return;
          if (command.kind==="set-focus-cue") snapshot=JSON.stringify(next.session);
          if (!current()) return;
          if (writes) {
            assertDeviceWritable(account);
            if (turn && inbox) {
              if (!(command.kind === "start" || command.kind === "pause" || command.kind === "resume" || command.kind === "stop" || command.kind === "adjust")) return;
              const message = reviewedReceipt ? {success:true,message:`The reviewed ${reviewed!.minutes}-minute Focus start was acknowledged and recorded on this device.`} : focusCommandResult(command,next);
              if (!message.success) return;
              const chat = makeBackgroundChat(turn.id,turn.transcript,message.message,now);
              const box = decodeBackgroundInbox(inbox.result?.value);
              if (!chat || !box) { result = {...unavailable(),journalStatus:"journal_invalid"}; return; }
              const appended = appendBackgroundChat(box,groupBackgroundTurn(chat,turn.conversationId));
              if (appended.status !== "saved") { result = {...unavailable(),journalStatus:appended.status}; return; }
              if (!current()) return;
              assertDeviceWritable(account);
              meta.put({key:BACKGROUND_CHAT_KEY,value:appended.inbox});
              meta.add({key:receiptKey,value:true});
            }
            if (reviewedReceipt && reviewedReceipt.focusAfter) {
              // The timer, workflow terminal evidence and chat are all local
              // effects. Commit them together instead of claiming then replaying.
              meta.put({key:WORKFLOW_RECEIPT_PREFIX+reviewedReceipt.proposalId,value:{...reviewedReceipt,focusAfter:{...reviewedReceipt.focusAfter,state:"started",claimedAt:now,startedAt:now}}});
            }
            meta.put({key: ACCOUNT_FOCUS_KEY, value: {account, snapshot, ...(alarmIntent ? {alarmIntent} : {})}});
          }
          result = { ...next, ...(writes ? { committedAt: now } : {}), ...(alarmIntent ? {alarmIntent} : !writes && oldIntent ? {alarmIntent:oldIntent} : {}) };
        } catch { tx.abort(); }
      };
      (count ?? profile).onsuccess = () => {
        try {
          if (!reviewed) { apply(); return; }
          // Check duplicate turns even when the previous execution consumed the
          // handoff. Never let an already used turn bind a new workflow.
          if (!current() || profile.result?.value?.id!==account) return;
          if (receipt?.result!==undefined) { result={...unavailable(),journalStatus:"duplicate"}; return; }
          readyFocusHandoff(tx,account,reviewed.nonce,reviewed.minutes,current,clock,reviewed.proposalId,apply,reviewed.automatic===true,reviewed.backgroundAutomatic===true);
        } catch {tx.abort();}
      };
      return () => result;
    });
    onTransactionComplete?.();
    if (!current()) return unavailable();
    if (writes && result.ok) notifyFocusAuthority(account);
    return result;
  } catch { return unavailable(); }
}

/** Same-origin invalidation only; receivers always reread their own account. */
export function notifyFocusAuthority(account: string) {
  try {
    const channel = new BroadcastChannel(FOCUS_AUTHORITY_CHANNEL);
    channel.postMessage({account}); channel.close();
  } catch { /* Foreground refresh is the fallback. */ }
}
