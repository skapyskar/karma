import { createHash } from "node:crypto";
import type { ValidatedWorkflowPlan, WorkflowPlan } from "./workflowPlan";
import type { BoundV2Clarification } from "./v2Clarification";
import { validateV2IntentLedger } from "./intentLedger";
import { SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH } from "./chatLimits";
import { deriveBacklogTimedScheduleDate } from "./taskScheduleUpdate";

const CHOICE = "CONFIRM SCOPE";
const MAX_DRAFT_BYTES = 16 * 1024;
const PERSONAL_DOMAINS = new Set(["application","tasks","schedule","reminders","productivity"]);
const PROTECTED = new Set(["__proto__","prototype","constructor","password","secret","apikey","credentials","authorization","cookie","token","email","phone","accountid","userid","deviceid","sessionid"]);
const identifier = (v:unknown):v is string => typeof v==="string"&&/^[a-zA-Z0-9_-]{1,64}$/.test(v);
const capabilityId = (v:unknown):v is string => typeof v==="string"&&/^[a-zA-Z0-9_.-]{1,100}$/.test(v);
const keyName = (key:string) => key.toLowerCase().replace(/[-_]/g,"");
const safeKey = (key:string) => /^[a-zA-Z0-9_$.-]{1,120}$/.test(key)&&!PROTECTED.has(key.toLowerCase())&&!PROTECTED.has(keyName(key));
const safePath = (path:unknown):path is string => typeof path==="string"&&path.length<=120&&
  /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(path)&&path.split(".").every(safeKey);
type Action = "PLAN"|"READ";
type ScopeAnchor = {timeZone:string;localDate:string};
function validAnchor(value:unknown):value is ScopeAnchor{
  if(!exact(value,["timeZone","localDate"])||typeof value.timeZone!=="string"||value.timeZone.length>100||
    !/^[A-Za-z0-9_+\-/]+$/.test(value.timeZone)||typeof value.localDate!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value.localDate))return false;
  try{
    const day=new Date(value.localDate+"T00:00:00Z");
    if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==value.localDate)return false;
    new Intl.DateTimeFormat("en",{timeZone:value.timeZone}).format(day);return true;
  }catch{return false;}
}
type ScopePolicy = {
  capabilityId:string; version:1; toolName:string; risk:"read"|"low"|"significant"; policy:"read"|"direct"|"approval"|"preview";
  reversible:boolean; domains:string[]; defaults:Record<string,string>; note:string; formats:Record<string,"weekday-set">; scheduleDerivation:"backlog-timed-pair"|null; contractDigest:string;
};
type Ledger = {
  requested:Array<{id:string;capabilityId:string;stepId:string}>;
  prerequisites:Array<{stepId:string;forRequestedId:string}>;
};
export type ScopeConfirmation = {
  kind:"scope-confirmation-v1";action:Action;anchor:ScopeAnchor;
  draft:{plan:WorkflowPlan;ledger:Ledger};policy:ScopePolicy[];question:string;digest:string;
};
type ScopeDecision = {
  action:Action;message:"";plan:WorkflowPlan;
  intentLedger:{requested:Array<Ledger["requested"][number]&{evidenceSource:"current";priorEvidenceSource:"prior"}>;prerequisites:Ledger["prerequisites"]};
};

function object(value:unknown):Record<string,unknown>|undefined {
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
}
function exact(value:unknown,keys:string[]):value is Record<string,unknown>{
  const row=object(value);
  return !!row&&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
}
function canonical(value:unknown):unknown{
  if(Array.isArray(value))return value.map(canonical);
  const row=object(value);
  return row?Object.fromEntries(Object.keys(row).sort().map(k=>[k,canonical(row[k])])):value;
}
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
function boundedJson(value:unknown){
  let nodes=0;
  function visit(node:unknown,depth:number):boolean{
    if(++nodes>2048||depth>16)return false;
    if(node===null||typeof node==="boolean")return true;
    if(typeof node==="number")return Number.isFinite(node);
    if(typeof node==="string")return node.length<=5000;
    if(Array.isArray(node))return node.length<=100&&node.every(v=>visit(v,depth+1));
    const row=object(node);
    return !!row&&(Object.getPrototypeOf(row)===Object.prototype||Object.getPrototypeOf(row)===null)&&
      Object.keys(row).length<=64&&Object.entries(row).every(([k,v])=>safeKey(k)&&visit(v,depth+1));
  }
  try{return visit(value,0)&&Buffer.byteLength(JSON.stringify(value),"utf8")<=MAX_DRAFT_BYTES;}catch{return false;}
}

function eligiblePolicy(risk:unknown,policy:unknown,reversible:unknown):boolean {
  return risk==="read"&&policy==="read"||
    reversible===true&&(risk==="low"&&policy==="direct"||risk==="significant"&&(policy==="approval"||policy==="preview"));
}
function describePolicy(plan:ValidatedWorkflowPlan):ScopePolicy[]|null{
  const policies:ScopePolicy[]=[];
  for(const step of plan.steps){
    const c=step.capability;
    if(c.scopeConfirmable!==true||c.id!==step.capabilityId||c.version!==1||c.target!=="server"||c.outputSchemaStatus!=="declared"||
      !Array.isArray(c.requiredPermissions)||c.requiredPermissions.length!==0||
      !Array.isArray(c.contextDomains)||!c.contextDomains.length||c.contextDomains.some(d=>!PERSONAL_DOMAINS.has(d))||
      !eligiblePolicy(c.risk,c.policy,c.reversible)||!identifier(c.tool.name))return null;
    // No opaque/passthrough external behavior. A registry version change or
    // contract drift cannot be silently accepted on the confirmation turn.
    if(Object.entries(c.scopeConfirmationDisallowedValues??{}).some(([key,values])=>values.some(value=>step.input[key]===value)))return null;
    const defaults:Record<string,string>={};
    for(const key of Object.keys(c.tool.parameters.properties).sort()){
      if(Object.hasOwn(step.input,key))continue;
      const rule=c.scopeConfirmationDefaults?.[key];
      if(typeof rule!=="string"||!rule.trim()||rule.length>200)return null;
      defaults[key]=rule;
    }
    const note=c.scopeConfirmationPolicyNote;
    if(typeof note!=="string"||!note.trim()||note.length>300)return null;
    policies.push({capabilityId:c.id,version:1,toolName:c.tool.name,risk:c.risk as ScopePolicy["risk"],
      policy:c.policy as ScopePolicy["policy"],reversible:c.reversible,domains:[...new Set(c.contextDomains)].sort(),
      defaults,note,formats:{...c.scopeConfirmationFieldFormats},scheduleDerivation:c.scopeConfirmationScheduleDerivation??null,contractDigest:digest({parameters:c.tool.parameters,output:c.outputSchema,
        preconditions:c.preconditions,recovery:c.recovery,scopeConfirmable:c.scopeConfirmable,defaults:c.scopeConfirmationDefaults,note:c.scopeConfirmationPolicyNote,
        prohibited:c.scopeConfirmationDisallowedValues,formats:c.scopeConfirmationFieldFormats,scheduleDerivation:c.scopeConfirmationScheduleDerivation})});
  }
  return policies;
}
function safeMix(policies:ScopePolicy[],action:Action){
  const effects=policies.filter(p=>p.policy!=="read");
  // Pure READ never admits effects. PLAN must contain an effect. One
  // significant proposal may depend on scoped reads, never other effects.
  return action==="READ"?effects.length===0:effects.length>0&&
    (effects.every(p=>p.risk==="low"&&p.policy==="direct")||effects.length===1);
}
function graphValue(value:unknown,ids:Map<string,string>,allowed:ReadonlySet<string>):unknown{
  if(Array.isArray(value))return value.map(v=>graphValue(v,ids,allowed));
  const row=object(value);
  if(!row)return value;
  if(Object.hasOwn(row,"$result")){
    const reference=row.$result;
    if(!exact(row,["$result"])||!exact(reference,["stepId","path"])||!identifier(reference.stepId)||
      !safePath(reference.path)||!allowed.has(reference.stepId)||!ids.has(reference.stepId))throw Error("Unrenderable reference");
    return {$result:{stepId:ids.get(reference.stepId)!,path:reference.path}};
  }
  return Object.fromEntries(Object.keys(row).sort().map(k=>[k,graphValue(row[k],ids,allowed)]));
}
function canonicalPlan(plan:WorkflowPlan):WorkflowPlan|null{
  if(plan.version!==1||plan.constraints?.maxSteps!==8||plan.constraints?.validateAllBeforeExecution!==true||
    !Array.isArray(plan.steps)||!plan.steps.length||plan.steps.length>8)return null;
  const ids=new Map(plan.steps.map((s,i)=>[s.id,`s${i}`]));
  if(ids.size!==plan.steps.length)return null;
  try{
    const steps=plan.steps.map((s,i)=>{
      if(!identifier(s.id)||!capabilityId(s.capabilityId)||!object(s.input)||
        !Array.isArray(s.dependsOn)||new Set(s.dependsOn).size!==s.dependsOn.length||
        s.dependsOn.some(d=>!plan.steps.slice(0,i).some(p=>p.id===d)))throw Error("Invalid graph");
      const allowed=new Set(s.dependsOn);
      if(s.when!==undefined&&(!exact(s.when,["source","equals"])||
        !(typeof s.when.equals==="string"||typeof s.when.equals==="boolean"||typeof s.when.equals==="number"&&Number.isFinite(s.when.equals))))throw Error("Invalid condition");
      return {id:`s${i}`,capabilityId:s.capabilityId,input:graphValue(s.input,ids,allowed) as Record<string,unknown>,
        dependsOn:s.dependsOn.map(d=>ids.get(d)!).sort(),
        ...(s.when&&{when:graphValue(s.when,ids,allowed) as NonNullable<WorkflowPlan["steps"][number]["when"]>})};
    });
    const result:WorkflowPlan={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps};
    return boundedJson(result)?result:null;
  }catch{return null;}
}
function canonicalLedger(ledger:unknown,plan:WorkflowPlan,bound?:BoundV2Clarification):Ledger|null{
  if(!exact(ledger,["requested","prerequisites"])||!Array.isArray(ledger.requested)||!Array.isArray(ledger.prerequisites))return null;
  const steps=new Map(plan.steps.map((s,i)=>[s.id,`s${i}`]));
  const ids=new Map<string,string>();
  const requested:Ledger["requested"]=[],prerequisites:Ledger["prerequisites"]=[];
  for(const entry of ledger.requested){
    if(!exact(entry,["id","capabilityId","stepId","evidenceSource",...(bound?["priorEvidenceSource"]:[])])||
      !identifier(entry.id)||ids.has(entry.id)||!identifier(entry.stepId)||!capabilityId(entry.capabilityId)||entry.evidenceSource!=="current"||
      (bound&&entry.priorEvidenceSource!=="prior"))return null;
    const stepId=steps.get(entry.stepId);if(!stepId)return null;
    const id=`r${requested.length}`;ids.set(entry.id,id);
    requested.push({id,capabilityId:entry.capabilityId,stepId});
  }
  for(const entry of ledger.prerequisites){
    if(!exact(entry,["stepId","forRequestedId"])||!identifier(entry.stepId)||!identifier(entry.forRequestedId))return null;
    const stepId=steps.get(entry.stepId),forRequestedId=ids.get(entry.forRequestedId);
    if(!stepId||!forRequestedId)return null;
    prerequisites.push({stepId,forRequestedId});
  }
  return {requested,prerequisites};
}
function validLedger(value:unknown,plan:WorkflowPlan,policies:ScopePolicy[]):value is Ledger{
  if(!exact(value,["requested","prerequisites"])||!Array.isArray(value.requested)||!Array.isArray(value.prerequisites)||
    !value.requested.length||value.requested.length>8||value.prerequisites.length>8)return false;
  const covered=new Set<string>(),operations=new Map<string,string>();
  for(const [index,entry] of value.requested.entries()){
    if(!exact(entry,["id","capabilityId","stepId"])||entry.id!==`r${index}`||!identifier(entry.stepId)||
      covered.has(entry.stepId)||!plan.steps.some(s=>s.id===entry.stepId&&s.capabilityId===entry.capabilityId))return false;
    covered.add(entry.stepId);operations.set(entry.id,entry.stepId);
  }
  const byId=new Map(plan.steps.map(s=>[s.id,s]));
  function consumed(from:string,target:string,seen=new Set<string>()):boolean{
    if(from===target)return true;
    if(seen.has(from))return false;seen.add(from);
    const step=byId.get(from);if(!step)return false;
    const refs=[...Object.values(step.input),step.when?.source].flatMap(v=>{
      const row=object(v),ref=object(row?.$result);
      return typeof ref?.stepId==="string"&&step.dependsOn.includes(ref.stepId)?[ref.stepId]:[];
    });
    return refs.some(ref=>consumed(ref,target,seen));
  }
  for(const entry of value.prerequisites){
    if(!exact(entry,["stepId","forRequestedId"])||!identifier(entry.stepId)||!identifier(entry.forRequestedId)||covered.has(entry.stepId))return false;
    const from=operations.get(entry.forRequestedId),index=plan.steps.findIndex(s=>s.id===entry.stepId);
    if(!from||index<0||policies[index].policy!=="read"||policies[index].risk!=="read"||!consumed(from,entry.stepId))return false;
    covered.add(entry.stepId);
  }
  return covered.size===plan.steps.length;
}
function validPolicy(value:unknown,step:WorkflowPlan["steps"][number]):value is ScopePolicy{
  return exact(value,["capabilityId","version","toolName","risk","policy","reversible","domains","defaults","note","formats","scheduleDerivation","contractDigest"])&&
    value.capabilityId===step.capabilityId&&value.version===1&&identifier(value.toolName)&&typeof value.reversible==="boolean"&&
    eligiblePolicy(value.risk,value.policy,value.reversible)&&Array.isArray(value.domains)&&value.domains.length>0&&
    new Set(value.domains).size===value.domains.length&&value.domains.every(d=>typeof d==="string"&&PERSONAL_DOMAINS.has(d))&&
    !!object(value.defaults)&&Object.entries(value.defaults as Record<string,unknown>).every(([key,rule])=>safeKey(key)&&!Object.hasOwn(step.input,key)&&typeof rule==="string"&&!!rule.trim()&&rule.length<=200)&&
    typeof value.note==="string"&&!!value.note.trim()&&value.note.length<=300&&(value.scheduleDerivation===null||value.scheduleDerivation==="backlog-timed-pair")&&!!object(value.formats)&&Object.entries(value.formats as Record<string,unknown>).every(([key,format])=>safeKey(key)&&format==="weekday-set")&&
    typeof value.contractDigest==="string"&&/^[a-f0-9]{64}$/.test(value.contractDigest);
}
function literalString(value:string):string{
  // Do not render misleading markup, invisible controls, sensitive opaque
  // identifiers or an input pretending to be the scope confirmation button.
  if(/[\p{Cc}\p{Cf}\p{Cs}<>\x60*\[\]]/u.test(value)||/\bCONFIRM SCOPE\b/i.test(value)||
    /\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/.test(value)||
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(value)||
    /\b[A-Za-z0-9_-]{32,}\b/.test(value))throw Error("Unrenderable literal");
  return JSON.stringify(value);
}
function stepNumber(id:string):number{
  if(!/^s[0-7]$/.test(id))throw Error("Invalid step");return Number(id.slice(1))+1;
}
function renderValue(value:unknown,formats?:Record<string,"weekday-set">):string{
  if(typeof value==="string")return literalString(value);
  if(value===null||typeof value==="boolean"||typeof value==="number"&&Number.isFinite(value))return JSON.stringify(value);
  if(Array.isArray(value))return "["+value.map(item=>renderValue(item)).join(", ")+"]";
  const row=object(value);
  if(!row)throw Error("Unrenderable value");
  if(Object.hasOwn(row,"$result")){
    if(!exact(row,["$result"])||!exact(row.$result,["stepId","path"])||!identifier(row.$result.stepId)||!safePath(row.$result.path))throw Error("Invalid reference");
    return `result from step ${stepNumber(row.$result.stepId)}, field ${row.$result.path}`;
  }
  return "{"+Object.entries(row).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>{
    if(!safeKey(key))throw Error("Unsafe input key");
    if(/(?:^id$|id$)/i.test(key)&&typeof item==="string")throw Error("Opaque literal identifier");
    const rendered=renderValue(item);
    if(formats?.[key]==="weekday-set"&&typeof item==="string"&&item!==""){
      if(!/^[0-6](?:,[0-6])*$/.test(item))throw Error("Unrenderable weekdays");
      const weekdays=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
      return `${key}: ${rendered} (${item.split(",").map(day=>weekdays[Number(day)]).join(", ")})`;
    }
    return `${key}: ${rendered}`;
  }).join(", ")+"}";
}
function renderQuestion(plan:WorkflowPlan,policies:ScopePolicy[],anchor:ScopeAnchor):string|null{
  try{
    const lines=plan.steps.map((step,i)=>{
      const p=policies[i];
      const effect=p.policy==="read"?"read only":p.policy==="direct"?"reversible direct change":"reversible proposal; separate approval required";
      const args=Object.keys(step.input).length?renderValue(step.input,p.formats):"none supplied";
      const after=step.dependsOn.length?step.dependsOn.map(stepNumber).join(", "):"none";
      const condition=step.when?`${renderValue(step.when.source)} equals ${renderValue(step.when.equals)}`:"none";
      const groups=new Map<string,string[]>();
      for(const [key,rule] of Object.entries(p.defaults).sort(([a],[b])=>a<b?-1:a>b?1:0)){
        literalString(rule);groups.set(rule,[...(groups.get(rule)??[]),key]);
      }
      literalString(p.note);
      const defaults=groups.size?[...groups].map(([rule,keys])=>(rule==="unchanged"&&keys.length>3?"all other omitted fields":keys.join(", "))+" = "+rule).join("; "):"none";
      let derived="";
      if(p.scheduleDerivation==="backlog-timed-pair"&&["type","scheduledDate","plannedDate","repeatDays"].every(key=>!Object.hasOwn(step.input,key))&&
        ((step.input.plannedStartTime!==undefined&&step.input.plannedStartTime!=="")||(step.input.plannedEndTime!==undefined&&step.input.plannedEndTime!==""))){
        // The exact same pure timestamp rule used at actual preview creation.
        // Do not guess saved task type here, and do not mutate the raw graph.
        const day=deriveBacklogTimedScheduleDate({...step.input,timeZone:anchor.timeZone});
        if(!day)throw Error("Timed pair is not a uniquely renderable local day");
        derived=` Conditional derived schedule: only if the uniquely resolved task is an open standalone BACKLOG, set type to DAILY and scheduledDate and plannedDate to ${day} (account-local day); existing DAILY/WEEKLY types and dates are not implicitly converted. Ineligible BACKLOG is rejected. The actual version-bound change still requires separate approval.`;
      }
      return `${i+1}. ${p.toolName.replace(/_/g," ")} (${p.capabilityId}; ${effect}; data: ${p.domains.join(", ")}): inputs ${args}; omitted defaults: ${defaults}; after steps: ${after}; condition: ${condition}. ${p.note}${derived}`;
    });
    const question=["Confirm scope (nothing has run). Direct changes may run after this; proposals require separate approval.",
      `Date: ${anchor.localDate}; timezone: ${anchor.timeZone}.`,...lines,
      "Reply exactly CONFIRM SCOPE, or restate your request."].join("\n");
    return question.length<=SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH?question:null;
  }catch{return null;}
}

export function validScopeConfirmation(value:unknown):value is ScopeConfirmation{
  if(!boundedJson(value)||!exact(value,["kind","action","anchor","draft","policy","question","digest"])||
    value.kind!=="scope-confirmation-v1"||!(value.action==="PLAN"||value.action==="READ")||!validAnchor(value.anchor)||
    typeof value.question!=="string"||typeof value.digest!=="string"||!/^[a-f0-9]{64}$/.test(value.digest)||
    !exact(value.draft,["plan","ledger"])||!exact(value.draft.plan,["version","constraints","steps"])||
    !Array.isArray(value.draft.plan.steps)||!Array.isArray(value.policy))return false;
  const plan=value.draft.plan as unknown as WorkflowPlan;
  if(value.policy.length!==plan.steps.length||!value.policy.every((p,i)=>validPolicy(p,plan.steps[i])))return false;
  const canonicalGraph=canonicalPlan(plan);
  if(!canonicalGraph||digest(canonicalGraph)!==digest(plan))return false;
  const policies=value.policy as ScopePolicy[];
  if(!safeMix(policies,value.action)||!validLedger(value.draft.ledger,plan,policies))return false;
  const question=renderQuestion(plan,policies,value.anchor);
  if(!question||question!==value.question)return false;
  const {digest:stored,...rest}=value;
  return digest(rest)===stored;
}

/** Provider-owned policy must separately establish the two affirmative,
 * weak review outcomes before calling. This module is only the immutable
 * full-scope confirmation compiler, never execution or approval authority. */
export function createScopeConfirmation(plan:ValidatedWorkflowPlan,ledger:unknown,currentRequest:string,
  bound?:BoundV2Clarification,action:Action="PLAN",anchor?:ScopeAnchor):{metadata:ScopeConfirmation;question:string}|null{
  if(!validAnchor(anchor)||!validateV2IntentLedger(ledger,plan,currentRequest,bound).valid)return null;
  const graph=canonicalPlan(plan),coverage=canonicalLedger(ledger,plan,bound),policy=describePolicy(plan);
  if(!graph||!coverage||!policy||!safeMix(policy,action))return null;
  const question=renderQuestion(graph,policy,anchor);
  if(!question)return null;
  const partial:Omit<ScopeConfirmation,"digest">={kind:"scope-confirmation-v1",action,anchor:{...anchor},draft:{plan:graph,ledger:coverage},policy,question};
  const metadata={...partial,digest:digest(partial)};
  return validScopeConfirmation(metadata)?{metadata,question}:null;
}
export function parseScopeConfirmationChoice(metadata:ScopeConfirmation,message:string):boolean{
  return validScopeConfirmation(metadata)&&typeof message==="string"&&message.trim()===CHOICE;
}
export function compileScopeConfirmationDecision(metadata:ScopeConfirmation,message:string):ScopeDecision|null{
  if(!parseScopeConfirmationChoice(metadata,message))return null;
  const plan=structuredClone(metadata.draft.plan),ledger=structuredClone(metadata.draft.ledger);
  plan.objective="Continue the explicitly confirmed request scope.";plan.userConstraints=[];
  return {action:metadata.action,message:"",plan,intentLedger:{requested:ledger.requested.map(entry=>({
    ...entry,evidenceSource:"current",priorEvidenceSource:"prior",
  })),prerequisites:ledger.prerequisites}};
}
export function validateScopeConfirmationChoice(metadata:ScopeConfirmation,message:string,plan:ValidatedWorkflowPlan,anchor?:ScopeAnchor):boolean{
  if(!parseScopeConfirmationChoice(metadata,message)||!validAnchor(anchor)||digest(anchor)!==digest(metadata.anchor))return false;
  const graph=canonicalPlan(plan),policy=describePolicy(plan);
  return !!graph&&!!policy&&safeMix(policy,metadata.action)&&digest(graph)===digest(metadata.draft.plan)&&digest(policy)===digest(metadata.policy)&&renderQuestion(graph,policy,anchor)===metadata.question;
}
