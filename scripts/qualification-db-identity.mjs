/** Disposable qualification database guard. Never creates the identity marker:
 * an independent container owner (docker exec in the wrapper/CI) creates it
 * before this process can connect. The probe reads identity only. */
import { isIP } from "node:net";

const markerPattern=/^[a-f0-9]{64}$/;
const identityQuery="SELECT current_database() AS name, inet_server_addr()::text AS addr";
const markerQuery="SELECT current_database() AS name, inet_server_addr()::text AS addr, count(*)::int AS marker_count, count(*) FILTER (WHERE token=$1)::int AS marker_matches FROM public.karma_qualification_identity";
const identityError=()=>Object.assign(new Error("Disposable qualification database identity verification failed."),{code:"QUALIFICATION_DB_IDENTITY"});

export function qualificationDatabaseUrl(raw){
  let url;
  try{url=new URL(raw??"");}catch{throw identityError();}
  if(url.protocol!=="postgresql:"||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||
     url.pathname!=="/karma_test"||url.search!==""||url.hash!=="")throw identityError();
  return url;
}

export async function verifyQualificationDatabase(pool,marker){
  // A supplied marker (including an empty/malformed value) is never ignored,
  // even for a loopback-only server. Bridge mode cannot validate by IP alone.
  if(marker!==undefined&&(typeof marker!=="string"||!markerPattern.test(marker)))throw identityError();
  let rows;
  try{
    const result=marker===undefined?await pool.query(identityQuery):await pool.query(markerQuery,[marker]);
    rows=result.rows;
  }catch{throw identityError();}
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:null;
  const addr=typeof row?.addr==="string"?row.addr.split("/")[0]:"";
  if(row?.name!=="karma_test"||!isIP(addr))throw identityError();
  if(marker===undefined){
    if(!["127.0.0.1","::1"].includes(addr))throw identityError();
  }else if(row.marker_count!==1||row.marker_matches!==1)throw identityError();
}
