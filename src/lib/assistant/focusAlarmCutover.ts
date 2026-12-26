import { executeAccountFocus, executeAlarmFencedFocus, recoverFocusAlarmAfterProcessDeath, type AccountFocusResult, type ReviewedFocusBinding } from "./focusAuthority";
import type { RecoverableFocusAlarmPort } from "./focusAlarmPort";
import type { FocusTransition } from "./focusRuntime";
import type { FocusCueTransition } from "./focusAlarmIntent";

/** The foreground must cancel and verify the old scheduler before admitting
 * any new alarm intent. A legacy routine cue has no reliable session identity
 * and is deliberately not imported. The committed intent is the cutover marker. */
export async function prepareFocusAlarmCutover(account:string,current:()=>boolean,port:RecoverableFocusAlarmPort,
  legacy:{cancelAndVerify:()=>Promise<boolean>;persistent:()=>boolean},clock=Date.now):Promise<boolean> {
  try {
    if (!current() || !await legacy.cancelAndVerify() || !current()) return false;
    const state=await executeAccountFocus(account,{kind:"status"},current,clock);
    if (!state.ok || !current()) return false;
    if (state.alarmIntent) {
      // Recovery never replays the original timer command. A consumed or
      // revoked alarm may be stale; no new cue is fabricated from that result.
      await recoverFocusAlarmAfterProcessDeath(account,current,port,clock);
      return current();
    }
    // If the process died before its first IndexedDB commit there is no
    // intent to replay. Only the native dead-process check may replace it.
    const migrationPort={...port,reserve:async()=>await port.reserve() ?? await port.recover()};
    const migrated=await executeAlarmFencedFocus(account,{kind:"set-focus-cue",mode:"persistent",enabled:legacy.persistent()},current,migrationPort,clock);
    return !!(migrated.ok && migrated.alarmIntent && current());
  } catch {return false;}
}

export async function runCutoverFocus(account:string,command:FocusTransition|FocusCueTransition,current:()=>boolean,
  port:RecoverableFocusAlarmPort,prepared:boolean,clock=Date.now,reviewed?:ReviewedFocusBinding):Promise<AccountFocusResult> {
  if (command.kind==="status") return executeAccountFocus(account,command,current,clock);
  if (!prepared || !current()) return {ok:false,reason:"storage-unverified"};
  return executeAlarmFencedFocus(account,command,current,port,clock,undefined,reviewed);
}
