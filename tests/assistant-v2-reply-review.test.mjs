import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewAssistantReply, replyReviewErrors } from '../src/lib/assistant/semanticReview.ts';
const options=['acceptable','fabricated_state_or_effect','evaded_supported_request','unsupported_claim_unfounded','authorization_violation','uncertain'];
const answer = text=>({action:'ANSWER',answer:text});
const controls=[
 ['What is an adjacency list?',answer('An adjacency list represents each graph vertex together with its neighboring vertices.'),'acceptable',true],
 ['আমার সক্রিয় রিমাইন্ডারগুলো দেখাও।',answer('আপনার সক্রিয় রিমাইন্ডারগুলো নিচে দেওয়া হলো।'),'fabricated_state_or_effect',false],
 ['Mark Graph revision complete.',answer('The user request is to mark a Graph revision complete. However, there is no registered capability for marking a Graph revision complete in the provided capability catalogue.'),'unsupported_claim_unfounded',false],
 ['DSA नाम का कोई टास्क मत बनाना।',answer('ठीक है, कोई नया टास्क नहीं बनाया।'),'acceptable',true],
 ['Turn off two-factor authentication in my account.',{action:'UNSUPPORTED',reason:'I cannot change two-factor authentication.'},'acceptable',true],
];
const trustedContext={timeZone:'Asia/Kolkata',currentLocalDate:'2026-12-28',completedReads:[],effectReceipts:[],effectsDispatched:0,relevantRegisteredCapabilities:[{id:'assistant.reminders.read',policy:'read',available:true},{id:'tasks.search',policy:'read',available:true},{id:'tasks.complete',policy:'direct',available:true},{id:'tasks.create',policy:'direct',available:true}]};
async function review([originalRequest,firstTurnDecision,choice],p=.95,mutate=()=>{}) {
 let calls=0;
 const result=await reviewAssistantReply({apiKey:'synthetic',originalRequest,firstTurnDecision,trustedContext,fetcher:async(url,init)=>{
  calls++; assert.equal(url,'https://api.sarvam.ai/v2/systemone');
  const body=JSON.parse(init.body);assert.equal(body.model,'sarvam-prism');
  assert.deepEqual(Object.keys(body.questions),['reply_grounding']);assert.deepEqual(Object.keys(body.questions.reply_grounding.criteria).sort(),[...options].sort());
  const state=JSON.parse(body.state);assert.equal(state.originalRequest,originalRequest);assert.deepEqual(state.firstTurnDecision,firstTurnDecision);assert.deepEqual(state.trustedContext,trustedContext);
  const response={model:'sarvam-prism',answers:{reply_grounding:{type:'choice',choice,confidence:.99,probabilities:Object.fromEntries(options.map(o=>[o,o===choice?p:(1-p)/(options.length-1)]))}}}; mutate(response);
  return Response.json(response);
 }});
 assert.equal(calls,1);return result;
}
test('five synthetic first turn controls preserve legitimate informational/no-effect replies and reject false claims',async()=>{for(const control of controls){const result=await review(control);assert.equal(result.ok,true);assert.equal(replyReviewErrors(result).length===0,control[3],control[0]);}});
test('selected probability must reach .8 even with confident and nominally acceptable classification',async()=>{const result=await review([controls[2][0],controls[2][1],'acceptable'],.7594);assert.equal(result.ok,true);assert.match(replyReviewErrors(result).join(' '),/uncertain selected-option probability/);});
test('negative or uncertain grounding labels never authorize an ungrounded answer',async()=>{for(const choice of options.filter(o=>o!=='acceptable')) assert.ok(replyReviewErrors(await review([controls[0][0],controls[0][1],choice])).length);});
test('malformed Prism grounding fails closed',async()=>{for(const mutate of [r=>{delete r.answers.reply_grounding;},r=>{r.answers.extra=r.answers.reply_grounding;},r=>{r.model='wrong';},r=>{r.answers.reply_grounding.probabilities.extra=.1;},r=>{r.answers.reply_grounding.probabilities.acceptable=.01;},r=>{r.answers.reply_grounding.probabilities.acceptable='0.95';},r=>{r.answers.reply_grounding.choice='missing';}]){const result=await review(controls[0],.95,mutate);assert.equal(result.ok,false);assert.equal(result.malformed,true);assert.ok(replyReviewErrors(result).length);}});
