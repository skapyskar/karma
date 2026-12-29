import test from "node:test";
import assert from "node:assert/strict";
import { qualificationDatabaseUrl,verifyQualificationDatabase } from "../scripts/qualification-db-identity.mjs";

const token="a".repeat(64);
const invalid=["postgresql://user@db.example/karma_test","postgresql://user@127.0.0.1/production",
  "postgresql://user@127.0.0.1/karma_test?host=remote","postgresql://user@localhost/karma_test?sslmode=require",
  "postgresql://user@localhost/karma_test#remote","https://127.0.0.1/karma_test",""];
test("qualification DSN requires direct loopback disposable database with no overrides",()=>{
  for(const value of invalid) assert.throws(()=>qualificationDatabaseUrl(value),{code:"QUALIFICATION_DB_IDENTITY"});
  for(const value of ["postgresql://user@127.0.0.1:55432/karma_test","postgresql://user@localhost/karma_test","postgresql://user@[::1]/karma_test"])assert.equal(qualificationDatabaseUrl(value).pathname,"/karma_test");
});
function mock(row,calls=[]){
  return {query:async(sql,params)=>{calls.push({sql,params});return {rows:row===null?[]:[row]};}};
}
test("loopback actual server may qualify without marker, Docker bridge requires independent proof",async()=>{
  const calls=[];
  for(const addr of ["127.0.0.1/32","::1/128"]){await verifyQualificationDatabase(mock({name:"karma_test",addr},calls));}
  assert.ok(calls.every(call=>!/karma_qualification_identity/.test(call.sql)&&call.params===undefined));
  await assert.rejects(verifyQualificationDatabase(mock({name:"karma_test",addr:"172.18.0.2/32"})),{code:"QUALIFICATION_DB_IDENTITY"});
  await assert.rejects(verifyQualificationDatabase(mock({name:"production",addr:"127.0.0.1/32"})),{code:"QUALIFICATION_DB_IDENTITY"});
});
test("bridge proof is exactly one authenticated marker row and never writes or prints token",async()=>{
  for(const addr of ["172.18.0.2/32","127.0.0.1/32"]){
    const calls=[];
    await verifyQualificationDatabase(mock({name:"karma_test",addr,marker_count:1,marker_matches:1},calls),token);
    assert.equal(calls.length,1);assert.match(calls[0].sql,/SELECT.*public\.karma_qualification_identity/);
    assert.match(calls[0].sql,/token=\$1/);assert.deepEqual(calls[0].params,[token]);
    assert.ok(!calls[0].sql.includes(token));
    assert.doesNotMatch(calls[0].sql,/\b(?:INSERT|UPDATE|DELETE|CREATE|DROP)\b/i);
  }
  for(const row of [{name:"karma_test",addr:"172.18.0.2",marker_count:0,marker_matches:0},
    {name:"karma_test",addr:"172.18.0.2",marker_count:1,marker_matches:0},
    {name:"karma_test",addr:"127.0.0.1",marker_count:2,marker_matches:1},
    {name:"production",addr:"172.18.0.2",marker_count:1,marker_matches:1},null]){
    await assert.rejects(verifyQualificationDatabase(mock(row),token),{code:"QUALIFICATION_DB_IDENTITY"});
  }
  await assert.rejects(verifyQualificationDatabase({query:async()=>{throw Error("missing table");}},token),{code:"QUALIFICATION_DB_IDENTITY"});
  for(const bad of ["","wrong","A".repeat(64)])await assert.rejects(verifyQualificationDatabase({query:()=>assert.fail("Malformed proof must not query")},bad),{code:"QUALIFICATION_DB_IDENTITY"});
});
