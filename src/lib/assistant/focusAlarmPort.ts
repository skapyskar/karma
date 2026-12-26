import { validFocusAlarmToken, type FocusAlarmOutcome, type FocusAlarmPort } from "./focusAlarmIntent";

export type FocusAlarmOperation = "reserve" | "recover" | "finish" | "repair";
export type FocusAlarmTransport = (operation:FocusAlarmOperation,token:string,deadline:number)=>Promise<unknown>;
export interface RecoverableFocusAlarmPort extends FocusAlarmPort { recover():Promise<string|null> }

/** Scope and native grant are captured by the transport, not supplied by the
 * model. An unavailable/dormant bridge must never fabricate an alarm receipt. */
export function createFocusAlarmPort(current:()=>boolean, transport:FocusAlarmTransport):RecoverableFocusAlarmPort {
  async function token(operation:"reserve"|"recover"):Promise<string|null> {
    try {if(!current())return null; const result=await transport(operation,"",0);return current()&&validFocusAlarmToken(result)?result:null;}
    catch{return null;}
  }
  async function outcome(operation:"finish"|"repair",id:string,deadline:number):Promise<FocusAlarmOutcome> {
    try {
      if(!current()||!validFocusAlarmToken(id)||!Number.isSafeInteger(deadline)||deadline<0) return "STALE";
      const result=await transport(operation,id,deadline);
      if(!current())return "STALE";
      if(result==="STALE"||result==="UNCERTAIN")return result;
      if(result==="SCHEDULED"&&deadline>0)return result;
      if(result==="CANCELLED"&&deadline===0&&operation==="finish")return result;
      return "UNCERTAIN";
    }catch{return "UNCERTAIN";}
  }
  return {reserve:()=>token("reserve"),recover:()=>token("recover"),finish:(id,deadline)=>outcome("finish",id,deadline),repair:(id,deadline)=>outcome("repair",id,deadline)};
}
