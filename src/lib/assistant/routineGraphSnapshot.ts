/** Compile only fully supported device routine snapshots, never a partial routine.
 * Execution uses existing graph authorities, not the server routine-run endpoint. */
export type RoutineGraphSnapshot = { id:string; name:string; version:number };
const object=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==='object' && !Array.isArray(v);
const nameOK=(v:unknown):v is string=>typeof v==='string' && v.length>=1 && v.length<=120 && v===v.trim() && v.normalize('NFKC')===v && !/["\r\n\u0000-\u001f\u007f\u2028\u2029]/.test(v);
export function validRoutineGraphSnapshot(v:unknown):v is RoutineGraphSnapshot {
  return object(v) && Object.keys(v).sort().join(',')==='id,name,version' && typeof v.id==='string' && /^[A-Za-z0-9_-]{1,100}$/.test(v.id) && nameOK(v.name) && typeof v.version==='number' && Number.isSafeInteger(v.version) && v.version>=1;
}
export function splitRoutineGraphExpansion(text:string):{base:string;name:string}|null {
  const raw=text.trim();
  if(raw.length>700 || raw.normalize('NFKC')!==raw || /[\r\n\u0000-\u001f\u007f\u2028\u2029]/.test(raw)) return null;
  const m=raw.match(/^(review (?:automatic )?task graph .+) then expand routine "([^"\r\n]+)"$/i);
  return m && nameOK(m[2]) && !/\bexpand routine\b/i.test(m[1]) ? {base:m[1],name:m[2]} : null;
}
export function compileRoutineGraphSnapshot(data:unknown,name:string):{snapshot:RoutineGraphSnapshot;minutes?:number;pause:boolean}|null {
  if(!nameOK(name) || !object(data) || !Array.isArray(data.routines) || data.routines.length>50) return null;
  const matches=data.routines.filter(r=>object(r) && r.name===name);
  if(matches.length!==1) return null;
  const r=matches[0];
  const snapshot={id:r.id,name:r.name,version:r.version};
  if(!validRoutineGraphSnapshot(snapshot) || r.enabled!==true || !Array.isArray(r.steps) || r.steps.length<1 || r.steps.length>2) return null;
  let minutes:number|undefined,pause=false;
  for(const step of r.steps) {
    if(!object(step) || Object.keys(step).sort().join(',')!=='capabilityId,input' || !object(step.input)) return null;
    const p=step.input,keys=Object.keys(p).sort().join(',');
    if(step.capabilityId==='focus.start' && minutes===undefined && !pause && keys==='minutes,taskSelection' && p.taskSelection==='none' && typeof p.minutes==='number' && Number.isInteger(p.minutes) && p.minutes>=1 && p.minutes<=180) minutes=p.minutes;
    else if(step.capabilityId==='audio.music.control' && !pause && keys==='action,channel' && p.channel==='music' && p.action==='pause') pause=true;
    else return null;
  }
  return {snapshot,minutes,pause};
}
export async function fetchRoutineGraphSnapshot(account:string,name:string,current:()=>boolean,request:typeof fetch) {
  if(!current()) return null;
  const response=await request('/api/assistant/routines',{method:'GET',headers:{'X-Karma-Account':account},cache:'no-store'});
  if(!current() || !response.ok) return null;
  const data:unknown=await response.json();
  return current()?compileRoutineGraphSnapshot(data,name):null;
}
