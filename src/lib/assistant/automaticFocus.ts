import { inspectAutomaticFocus, type AccountFocusResult, type ReviewedFocusBinding } from "./focusAuthority";
import type { FocusTransition } from "./focusRuntime";

/** Only an explicitly reviewed, latest and server-confirmed workflow is eligible.
 * The executor revalidates this exact binding inside the timer transaction. */
export async function continueAutomaticFocus(account:string,nonce:string,current:()=>boolean,
  execute:(account:string,command:FocusTransition,current:()=>boolean,reviewed:ReviewedFocusBinding)=>Promise<AccountFocusResult>,
  clock=Date.now):Promise<AccountFocusResult|null> {
  if (!current()) return null;
  const reviewed=await inspectAutomaticFocus(account,nonce,current,clock);
  if (!reviewed || !current()) return null;
  return execute(account,{kind:"start",minutes:reviewed.minutes,taskId:null,taskTitle:null},current,reviewed);
}

/** Coalesce existing lifecycle/sync signals, without timers or polling. */
export function createAutomaticFocusTrigger(current:()=>boolean,run:()=>Promise<unknown>) {
  let inFlight=false, rerun=false;
  return async () => {
    if (!current()) return;
    if (inFlight) {rerun=true;return;}
    inFlight=true;
    try {
      do {
        rerun=false;
        if (current()) {try {await run();} catch { /* Durable state remains authoritative. */ }}
      } while (rerun && current());
    } finally {inFlight=false;}
  };
}
