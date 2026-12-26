import { ACTION_PLAN_PROTOCOL, taskGraphAIRequest, taskGraphPlanCommand } from "./backgroundActionPlan";

/** No task snapshots, history or capability tools leave the device. The
 * provider response is only a proposed canonical review, never an execution. */
export async function requestTaskGraphPlan(account:string,text:string,current:()=>boolean,request:typeof fetch):Promise<string|null> {
  if(!current() || !taskGraphAIRequest(text)) return null;
  const requestId=crypto.randomUUID();
  try {
    const response=await request("/api/assistant/background-text",{method:"POST",signal:AbortSignal.timeout(45_000),
      headers:{"Content-Type":"application/json","X-Karma-Account":account},
      body:JSON.stringify({message:text,requestId,startBefore:Date.now()+20_000,backgroundPurpose:ACTION_PLAN_PROTOCOL})});
    const value=await response.json().catch(()=>null);
    if(!current() || !response.ok || value?.success!==true || value.mode!==ACTION_PLAN_PROTOCOL || value.requestId!==requestId ||
      value.workflowStatus!=="COMPLETED" || value.issue || !Array.isArray(value.toolResults) || value.toolResults.length!==0 || typeof value.reply!=="string") return null;
    return taskGraphPlanCommand(value.reply,text);
  }catch{return null;}
}
