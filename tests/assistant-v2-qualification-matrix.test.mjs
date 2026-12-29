import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { buildQualificationMatrix, QUALIFICATION_LOCALES } from "./fixtures/assistant-v2-qualification-matrix.mjs";

// Matrix integrity is a fast cloud gate. The executable separately exercises
// the actual route, Prisma, workflow, approval, tools and real receipts.
globalThis.prisma=new Proxy({}, {get(_,key){if(key==="then")return undefined;throw Error("Matrix unit test must not access persistence");}});
const jiti=createJiti(import.meta.url,{alias:{"@":fileURLToPath(new URL("../src",import.meta.url))}});
const {ASSISTANT_CAPABILITIES}=await jiti.import("../src/lib/assistant/tools.ts");
const {routineCapabilities}=await jiti.import("../src/lib/assistant/routinePolicy.ts");
const {validateWorkflowPlan}=await jiti.import("../src/lib/assistant/workflowPlan.ts");
const {validateV2IntentLedger}=await jiti.import("../src/lib/assistant/intentLedger.ts");
const caps=[...ASSISTANT_CAPABILITIES,...routineCapabilities(ASSISTANT_CAPABILITIES,{includeWorkflowContinuations:true})
  .filter(cap=>!ASSISTANT_CAPABILITIES.some(existing=>existing.id===cap.id))];
test("all locale scenarios retain distinct semantic coverage and real operation schemas",()=>{
  const common={token:"f7abc1",day:"2032-03-10",weekday:new Date("2032-03-10T00:00:00Z").getUTCDay(),start:"2032-03-10T11:30:00.000Z",end:"2032-03-10T12:30:00.000Z"};
  let ids=[];
  for(const locale of QUALIFICATION_LOCALES){
    const matrix=buildQualificationMatrix({locale,...common});
    assert.equal(matrix.length,21);assert.equal(new Set(matrix.map(row=>row.id)).size,21);
    assert.equal(matrix.filter(row=>row.supplemental).length,3);
    if(ids.length)assert.deepEqual(matrix.map(row=>row.id),ids);else ids=matrix.map(row=>row.id);
    for(const row of matrix){
      assert.ok(row.request.trim()&&row.expected.kind,row.id);
      if(row.mock.action==="PLAN"||row.mock.action==="READ"){
        const checked=validateWorkflowPlan(row.mock.plan,caps);
        assert.equal(checked.valid,true,`${locale} ${row.id}: ${checked.error??""}`);
        assert.equal(validateV2IntentLedger(row.mock.intentLedger,checked.plan,row.request).valid,true,`${locale} ${row.id} ledger`);
      }else{
        assert.equal(row.mock.plan,null);assert.equal(row.mock.intentLedger,null);
      }
      if(row.followup){
        const followup=row.followup(row.answer),checked=validateWorkflowPlan(followup.plan,caps);
        assert.equal(checked.valid,true);
        const bound={priorRequest:row.request,question:row.mock.message,priorTurnId:"prior-turn",conversationId:"test",expiresAt:"2032-03-10T13:00:00Z"};
        assert.equal(validateV2IntentLedger(followup.intentLedger,checked.plan,row.answer,bound).valid,true);
      }
    }
    const title=matrix[0].expected.created[0].title;
    if(locale!=="en")assert.match(title,/\p{Script=Devanagari}/u,"native or code-switched literal title");
  }
});
