import { registerPlugin } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { getWakeSessionNonce } from "../voice/wakeSessionNonce";
import { accountFocusCueKey, captureForegroundFocusBinding, executeAccountFocus, type AccountFocusResult, type ReviewedFocusBinding } from "./focusAuthority";
import { createFocusAlarmPort, type FocusAlarmOperation } from "./focusAlarmPort";
import { prepareFocusAlarmCutover, runCutoverFocus } from "./focusAlarmCutover";
import type { FocusTransition } from "./focusRuntime";
import type { FocusCueTransition } from "./focusAlarmIntent";

const api=registerPlugin<{focusAlarm(options:{account:string;nonce:string;operation:FocusAlarmOperation|"bind";token:string;deadline:number}):Promise<{result:string}>}>("KarmaApi");
const LEGACY_ID=2_000_000_001;
let preparation:{key:string;promise:Promise<boolean>}|null=null;

/** Foreground-only bootstrap; it does not require enabling the wake detector.
 * Background calls cannot bind a scope or migrate legacy scheduler ownership. */
export async function executeForegroundAlarmFocus(account:string,command:FocusTransition|FocusCueTransition,owner:()=>boolean,reviewed?:ReviewedFocusBinding):Promise<AccountFocusResult> {
  const binding=captureForegroundFocusBinding(account), nonce=getWakeSessionNonce();
  const current=()=>owner() && binding();
  if (!nonce || !current() || (reviewed && (!reviewed.automatic || reviewed.nonce!==nonce))) return {ok:false,reason:"storage-unverified"};
  const port=createFocusAlarmPort(current,async(operation,token,deadline)=>(await api.focusAlarm({account,nonce,operation,token,deadline})).result);
  const key=`${account}:${nonce}`;
  if (preparation?.key!==key) {
    // Bootstrap is shared among foreground callers, but still fenced to the
    // captured account/session, not the lifetime of an individual component.
    const bootstrapCurrent=binding;
    const bootstrapPort=createFocusAlarmPort(bootstrapCurrent,async(operation,token,deadline)=>(await api.focusAlarm({account,nonce,operation,token,deadline})).result);
    const promise=(async()=>{
      try {
        if (!bootstrapCurrent() || (await api.focusAlarm({account,nonce,operation:"bind",token:"",deadline:0})).result!=="BOUND") return false;
        return await prepareFocusAlarmCutover(account,bootstrapCurrent,bootstrapPort,{
          cancelAndVerify:async()=>{
            await LocalNotifications.cancel({notifications:[{id:LEGACY_ID}]});
            return !(await LocalNotifications.getPending()).notifications.some((n:{id:number})=>n.id===LEGACY_ID);
          },
          persistent:()=>window.localStorage.getItem(accountFocusCueKey(account,"karma-focus-end-notification-v1"))==="true",
        });
      } catch {return false;}
    })();
    preparation={key,promise};
    void promise.then(ok=>{if (!ok && preparation?.promise===promise) preparation=null;});
  }
  const prepared=await preparation.promise;
  if (!current()) return {ok:false,reason:"storage-unverified"};
  if (!prepared && command.kind==="status") {
    const state=await executeAccountFocus(account,command,current);
    return {...state,alarmStatus:"UNCERTAIN"};
  }
  const result=await runCutoverFocus(account,command,current,port,prepared,Date.now,reviewed);
  // Do not retry a mutation. A later explicit refresh can reconcile its
  // committed intent. A live orphan cannot be stolen even by that refresh.
  if ((result.alarmStatus==="UNCERTAIN" || result.alarmStatus==="STALE") && preparation?.key===key) preparation=null;
  return result;
}
