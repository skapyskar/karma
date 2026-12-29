/** Privacy-safe summaries of provider wire shape and local route outcomes.
 * No provider response body, prompt, title, free-text error, ID, arbitrary
 * property name, proposal argument value or credential is emitted. */
const actions=new Set(["ANSWER","CLARIFY","UNSUPPORTED","PLAN","READ"]);
const finishReasons=new Set(["stop","length","content_filter","tool_calls","function_call"]);
const inputFields=new Set(["title","description","venue","type","tier","category","query","list","status","sortBy","limit","offset","taskId","expectedVersion","allocatedDuration","frequency","plannedDate","scheduledDate","plannedStartTime","plannedEndTime","deadline","deadlineTime","repeatDays","onlyIfAbsent","skipped","days","minutes","taskSelection","channel","action","value","name","famName","sessionId"]);
const issueCodes=new Set(["invalid-planner-decision","invalid-tool-json","invalid-action-plan","invalid-intent-ledger","entity-resolution-required","provider-model-mismatch","semantic-review-rejected","semantic-review-unavailable","semantic-reply-review-rejected","semantic-reply-review-unavailable","task-state-unverified","clarification-required","clarification-unavailable","pending-context-unavailable","device-action-pending","provider-timeout","cancelled","workflow-exists","outcome-unknown","action-failed","unsupported-v2-model","unsupported-condition","unverified-action","tool-budget","not-configured","provider-error","provider-400","provider-401","provider-403","provider-404","provider-429","provider-500","provider-502","provider-503","provider-504","request-expired","server-error","sensitive-action-blocked","truncated-reply","entity-resolution-required","clarification-required","capability-discovery-unavailable","categorical-intent-unresolved","categorical-intent-review-unavailable","categorical-intent-mismatch","categorical-clarification-choice-required","scope-confirmation-choice-required","scope-confirmation-unavailable","scope-confirmation-mismatch"]);
const plannerStages=new Set(["provider","decision","ledger","binding","admission","review","execution"]);
const workflowStates=new Set(["RECEIVED","VALIDATING","EXECUTING","AWAITING_APPROVAL","WAITING_DEVICE","AUTHORIZED","COMMITTED","COMPLETED","FAILED","CONFLICT","CANCELLED","CANCEL_REQUESTED","OUTCOME_UNKNOWN"]);
const reviewDimensions=new Set(["completeness","entities","arguments","negation","timing","effects","ambiguity","reply_grounding","read_scope"]);
const acceptedReviewChoices=new Set(["complete","omission","extra_effect","ambiguous","grounded_or_not_applicable","mismatch","unresolved","faithful","unsupported","uncertain","preserved_or_absent","violated","requested_only","unwanted","clear","clarify","acceptable","fabricated_state_or_effect","evaded_supported_request","unsupported_claim_unfounded","authorization_violation","requested_scoped_read","omitted_requested_read","unrequested_or_overbroad_read","target_or_filter_mismatch","ambiguous_scope_or_unverified","corroborated","not_corroborated"]);
const knownTools=new Set(["create_task","search_tasks","get_task_details","update_task","complete_task","uncomplete_task","set_habit_occurrence","delete_task","duplicate_task","list_reminders","get_productivity","get_fam_info","list_routines","start_focus_session","get_scene"]);
const safePaths=new Set(["tasks.0.id","tasks.0.version","task.id","task.version","task.title","task.isCompleted","sessionId","pendingDeviceAction.id"]);
const record=value=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value:null;
const kind=value=>value===undefined?"missing":value===null?"null":Array.isArray(value)?"array":typeof value;
const safe=(value,allowlist)=>typeof value==="string"&&allowlist.has(value)?value:value==null?null:"other";
const count=value=>Array.isArray(value)?Math.min(value.length,1000):null;
const tokenCount=value=>Number.isSafeInteger(value)&&value>=0&&value<=10_000_000?value:null;
export function correctionCategory(body){
  const last=body.messages?.findLast(message=>message.role==="system"&&typeof message.content==="string"&&message.content.includes("The prior V2 decision was rejected before any action ran."));
  if(!last)return null;
  const feedback=last.content.match(/<planner_validation_error_untrusted>([\s\S]*?)<\/planner_validation_error_untrusted>/)?.[1]??"";
  if(/Missing, malformed or incomplete strict JSON-schema|malformed decision|strict JSON|structured decision/i.test(feedback))return "strict-wire";
  if(/intent ledger|literal quote|requested operation|prerequisite/i.test(feedback))return "intent-ledger";
  if(/account-scoped|bind.*task ID|bind.*Fam|declared.*result|exact search result/i.test(feedback))return "entity-binding";
  if(/categorical (intent|field|value)|categorical-intent/i.test(feedback))return "categorical-intent";
  if(/Prism|semantic reply review|semantic plan review/i.test(feedback))return "semantic-review";
  if(/READ decisions|read-only|read policy/i.test(feedback))return "read-policy";
  if(/schema|unsupported field|invalid argument|required field|argument.*invalid/i.test(feedback))return "registry-schema";
  if(/workflow plan|plan version|bounded step|dependency|step ID|duplicate step/i.test(feedback))return "plan-shape";
  if(/date|time|recurrence|tier|title|literal request evidence/i.test(feedback))return "argument-grounding";
  return "other-validation";
}
const exactKeys=(value,expected)=>record(value)&&Object.keys(value).length===expected.length&&expected.every(key=>Object.hasOwn(value,key));
function shapeFields(value){
  const input=record(value);if(!input)return {type:kind(value),fields:[],unknownFields:0};
  return {type:"object",fields:Object.keys(input).filter(key=>inputFields.has(key)).sort().map(key=>{
    const ref=record(input[key])?.$result;
    return {field:key,type:kind(input[key]),...(ref&&{reference:record(ref)?safe(ref.path,safePaths):"malformed"})};
  }),unknownFields:Object.keys(input).filter(key=>!inputFields.has(key)).length};
}
export function summarizePlannerWire(responseBody,requestBody,{priorRequest,allowedCapabilities=[]}={}){
  const env=record(responseBody),choice=record(env?.choices?.[0]),message=record(choice?.message),content=message?.content;
  const usage=record(env?.usage),details=record(usage?.completion_tokens_details),summary={schemaBytes:Buffer.byteLength(JSON.stringify(requestBody.response_format?.json_schema?.schema??{}),"utf8"),
    correctionCategory:correctionCategory(requestBody),promptTokens:tokenCount(usage?.prompt_tokens),completionTokens:tokenCount(usage?.completion_tokens),reasoningTokens:tokenCount(details?.reasoning_tokens??usage?.reasoning_tokens),
    modelMatch:typeof env?.model==="string"?env.model===requestBody.model:null,choiceCount:count(env?.choices),
    finishReason:safe(choice?.finish_reason,finishReasons),contentType:kind(content),nativeCallCount:count(message?.tool_calls)??0};
  if(typeof content!=="string"){summary.parseKind="not-text";return summary;}
  summary.contentBytes=Math.min(Buffer.byteLength(content,"utf8"),1_000_000);
  let decision;try{decision=JSON.parse(content);}catch{summary.parseKind="invalid-json";return summary;}
  if(!record(decision)){summary.parseKind="not-object";return summary;}
  const plan=record(decision.plan),ledger=record(decision.intentLedger),allowed=new Set(allowedCapabilities);
  const steps=Array.isArray(plan?.steps)?plan.steps:[],requested=Array.isArray(ledger?.requested)?ledger.requested:[];
  const planFields=["version","objective","userConstraints","constraints","steps"];
  const stepFields=["id","capabilityId","input","dependsOn","when"];
  return {...summary,parseKind:"object",action:safe(decision.action,actions),exactTopKeys:!!exactKeys(decision,["action","message","plan","intentLedger"]),
    topUnknownFields:Object.keys(decision).filter(key=>!["action","message","plan","intentLedger"].includes(key)).length,
    messageType:kind(decision.message),planType:kind(decision.plan),ledgerType:kind(decision.intentLedger),
    ...(plan&&{planShape:{missingFields:planFields.filter(key=>!Object.hasOwn(plan,key)),unknownFields:Object.keys(plan).filter(key=>!planFields.includes(key)).length,
      versionOne:plan.version===1,stepCount:count(plan.steps),constraintsExact:!!exactKeys(plan.constraints,["maxSteps","validateAllBeforeExecution"])&&plan.constraints.maxSteps===8&&plan.constraints.validateAllBeforeExecution===true,
      steps:steps.slice(0,8).map(raw=>{const step=record(raw);return {type:kind(raw),capabilityId:safe(step?.capabilityId,allowed),unknownFields:step?Object.keys(step).filter(key=>!stepFields.includes(key)).length:0,
        missingFields:step?stepFields.slice(0,4).filter(key=>!Object.hasOwn(step,key)):stepFields.slice(0,4),dependsOnCount:count(step?.dependsOn),conditional:step?Object.hasOwn(step,"when"):false,input:shapeFields(step?.input)};}),
      uniqueStepIds:new Set(steps.map(step=>record(step)?.id)).size===steps.length}}),
    ...(ledger&&{ledgerShape:{requestedCount:count(ledger.requested),prerequisiteCount:count(ledger.prerequisites),
      currentSourceMatchCount:requested.filter(entry=>record(entry)?.evidenceSource==="current").length,
      priorSourceCount:requested.filter(entry=>Object.hasOwn(record(entry)??{},"priorEvidenceSource")).length,
      priorSourceMatchCount:requested.filter(entry=>priorRequest&&record(entry)?.priorEvidenceSource==="prior").length,
      requestedEntryShapeCount:requested.filter(entry=>exactKeys(entry,["id","capabilityId","evidenceSource","stepId",...(priorRequest?["priorEvidenceSource"]:[])])).length,
      prerequisiteShapeCount:(Array.isArray(ledger.prerequisites)?ledger.prerequisites:[]).filter(entry=>exactKeys(entry,["stepId","forRequestedId"])).length}})};
}
export function summarizeReviewWire(responseBody,requestBody){
  const env=record(responseBody),answers=record(env?.answers),questions=record(requestBody.questions)??{};
  let state;try{state=JSON.parse(requestBody.state??"{}");}catch{state={};}
  const phase=["post-read","read-plan","clarification","targeted-corroboration","categorical-intent"].includes(state?.reviewPhase)?state.reviewPhase:state?.plan?"plan":"first-turn";
  const accepted={completeness:"complete",entities:"grounded_or_not_applicable",arguments:"faithful",negation:"preserved_or_absent",timing:"preserved_or_absent",effects:"requested_only",ambiguity:"clear",reply_grounding:"acceptable",read_scope:"requested_scoped_read"};
  let stage=!env?"invalid-json":env.model!=="sarvam-prism"?"model-mismatch":!answers?"missing-answers":!exactKeys(answers,Object.keys(questions))?"unexpected-dimensions":"typed-review";
  const dimensionKeys=phase==="categorical-intent"?Object.keys(questions).filter(key=>/^categorical_[0-9]{1,2}$/.test(key)).slice(0,64):[...reviewDimensions].filter(key=>Object.hasOwn(questions,key));
  const dimensions=dimensionKeys.map(key=>{
    const answer=record(answers?.[key]),criteria=record(questions[key]?.criteria)??{},choices=Object.keys(criteria);
    const choice=choices.includes(answer?.choice)?phase==="categorical-intent"?(/^option_[0-9]{1,2}$/.test(answer.choice)||["ambiguous","unspecified"].includes(answer.choice)?answer.choice:null):safe(answer.choice,acceptedReviewChoices):null;
    const probabilities=record(answer?.probabilities);
    const exact=!!exactKeys(probabilities,choices);
    const numeric=exact&&Object.values(probabilities).every(value=>typeof value==="number"&&Number.isFinite(value)&&value>=0&&value<=1);
    const consistent=numeric&&Math.abs(Object.values(probabilities).reduce((sum,v)=>sum+v,0)-1)<=.02;
    const probability=choice&&probabilities?.[choice];
    const selectedMax=consistent&&Number.isFinite(probability)&&probability===Math.max(...Object.values(probabilities));
    const confidence=typeof answer?.confidence==="number"&&Number.isFinite(answer.confidence)&&answer.confidence>=0&&answer.confidence<=1;
    if(stage==="typed-review"&&(!choice||answer?.type!=="choice"||!confidence))stage="invalid-answer";
    if(stage==="typed-review"&&!numeric)stage="invalid-probabilities";
    if(stage==="typed-review"&&(!consistent||!selectedMax))stage="inconsistent-probabilities";
    return {dimension:key,choice,confidence:confidence?Math.round(answer.confidence*100)/100:null,
      selectedProbability:Number.isFinite(probability)&&probability>=0&&probability<=1?Math.round(probability*100)/100:null,
      aboveThreshold:Number.isFinite(probability)&&probability>=.8,acceptedChoice:phase==="categorical-intent"?typeof choice==="string"&&(/^option_[0-9]{1,2}$/.test(choice)||choice==="unspecified"):choice===(phase==="targeted-corroboration"?"corroborated":accepted[key])};
  });
  return {reviewPhase:phase,...(phase==="targeted-corroboration"&&{reviewKind:safe(state?.reviewKind,new Set(["read-plan","mutation-plan","clarification"]))}),modelMatch:typeof env?.model==="string"?env.model==="sarvam-prism":null,
    answerCount:answers?Object.keys(answers).length:null,stage,dimensions,
    ...(phase==="categorical-intent"&&{comparisonPerformedByApp:true}),
    gatePassed:stage==="typed-review"&&dimensions.length>0&&dimensions.every(item=>item.aboveThreshold&&item.acceptedChoice)};
}
export function summarizeRoute(data,status,phase,turn){
  const row=record(data)??{},results=Array.isArray(row.toolResults)?row.toolResults:[];
  return {phase,turn,status,issue:safe(row.issue,issueCodes),plannerStage:safe(row.plannerStage,plannerStages),plannerProvenance:safe(row.plannerProvenance,new Set(["bound-categorical-compiler","bound-scope-compiler"])),workflowStatus:safe(row.workflowStatus,workflowStates),
    toolResultCount:count(row.toolResults),clarificationIssued:typeof row.clarificationId==="string",clarificationKind:safe(row.clarificationKind,new Set(["scope-confirmation"])),
    tools:results.slice(0,8).map(item=>({tool:safe(record(item)?.tool,knownTools),ok:record(item)?.ok===true,
      receipt:typeof record(item)?.logId==="string",approval:record(item?.result)?.requiresConfirmation===true,deviceHandoff:!!record(item?.result)?.pendingDeviceAction}))};
}
export function fieldParity(actual,expected){
  const observed=record(actual)??{},spec=record(expected)??{};
  return {fields:Object.keys(spec).filter(key=>inputFields.has(key)).sort().map(field=>{
    const want=spec[field],got=observed[field];
    const match=["plannedStartTime","plannedEndTime"].includes(field)?Date.parse(want)===Date.parse(got):
      ["plannedDate","scheduledDate"].includes(field)?typeof got==="string"&&got.slice(0,10)===String(want).slice(0,10):got===want;
    return {field,present:Object.hasOwn(observed,field),expectedType:kind(want),observedType:kind(got),match};
  }),unexpectedFieldCount:Object.keys(observed).filter(key=>!Object.hasOwn(spec,key)).length};
}
