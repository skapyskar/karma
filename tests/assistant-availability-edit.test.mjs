import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL?.startsWith('file:')&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {replaceAvailabilityDays,prepareAvailabilityProfileUpdate,validateAvailabilityProfileUpdateProposal,explicitAvailabilityProfileUpdateIntent}=await import('../src/lib/assistant/availabilityEdit.ts');
const now=new Date('2026-12-27T00:00:00Z');
const saved={version:1,timeZone:'Asia/Kolkata',weeklyWindows:[{days:[1,2],start:'09:00',end:'10:00'},{days:[3],start:'14:00',end:'15:00'}],dateOverrides:[{date:'2026-12-30',windows:[]}]};
test('weekday replacement preserves unrelated weekdays timezone and date overrides without mutating input',()=>{
 const snapshot=JSON.stringify(saved);const next=replaceAvailabilityDays(saved,[1],[{start:'11:00',end:'12:00'}],now);
 assert.equal(JSON.stringify(saved),snapshot);assert.equal(next.timeZone,saved.timeZone);assert.deepEqual(next.dateOverrides,saved.dateOverrides);
 assert.deepEqual(next.weeklyWindows,[{days:[2],start:'09:00',end:'10:00'},{days:[3],start:'14:00',end:'15:00'},{days:[1],start:'11:00',end:'12:00'}]);
 assert.deepEqual(replaceAvailabilityDays(saved,[1],[],now).weeklyWindows[0].days,[2]);
});
test('profile preview changes timezone/date overrides while preserving weekly windows and exact CAS baseline',()=>{
 const update=prepareAvailabilityProfileUpdate(saved,{timeZone:'Asia/Kolkata',dateOverrides:[{date:'2026-12-31',windows:[]}]});
 assert.deepEqual(update.expectedProfile,saved);assert.deepEqual(update.currentProfile,saved);
 assert.deepEqual(update.proposedProfile,{...saved,timeZone:'Asia/Kolkata',dateOverrides:[{date:'2026-12-31',windows:[]}]});
 assert.deepEqual(validateAvailabilityProfileUpdateProposal(update),update);
 assert.equal(validateAvailabilityProfileUpdateProposal({...update,proposedProfile:{...update.proposedProfile,weeklyWindows:[]}}),null);
 assert.throws(()=>prepareAvailabilityProfileUpdate(saved,{timeZone:'No/Such_Zone'}),/timezone/i);
 assert.throws(()=>prepareAvailabilityProfileUpdate(saved,{dateOverrides:[{date:'2026-12-31',windows:[{start:'09:00',end:'09:00'}]}]}));
 const empty=prepareAvailabilityProfileUpdate(null,{timeZone:'Asia/Kolkata'},'UTC');
 assert.equal(empty.expectedProfile,null);assert.equal(empty.proposedProfile.timeZone,'Asia/Kolkata');
});
test('availability profile intent recognizes settings changes in English, Hindi, and Hinglish',()=>{
 assert.equal(explicitAvailabilityProfileUpdateIntent('Change my availability timezone to Asia/Kolkata'),true);
 assert.equal(explicitAvailabilityProfileUpdateIntent('availability date override ko update kar do'),true);
 assert.equal(explicitAvailabilityProfileUpdateIntent('मेरी उपलब्धता का समय क्षेत्र बदल दो'),true);
 assert.equal(explicitAvailabilityProfileUpdateIntent('What timezone is my availability using?'),false);
 assert.equal(explicitAvailabilityProfileUpdateIntent('Start Focus and schedule my tasks'),false);
});
test('availability editing rejects missing timezone invalid weekdays malformed times and overlap',()=>{
 assert.throws(()=>replaceAvailabilityDays(null,[1],[],now),/timezone/);
 for(const days of [[],[1,1],[7],[-1]])assert.throws(()=>replaceAvailabilityDays(saved,days,[],now));
 assert.throws(()=>replaceAvailabilityDays(saved,[1],[{start:'bad',end:'12:00'}],now));
 assert.throws(()=>replaceAvailabilityDays(saved,[1],[{start:'11:00',end:'13:00'},{start:'12:00',end:'14:00'}],now),/overlap/);
});

test('proposal validation rejects hidden changes to timezone and exceptions',async()=>{
 const {validateAvailabilityDaysProposal}=await import('../src/lib/assistant/availabilityEdit.ts');
 const days=[1],windows=[{start:'11:00',end:'12:00'}];
 const profile=replaceAvailabilityDays(saved,days,windows);
 const p={previousProfile:saved,profile,days,windows};assert.ok(validateAvailabilityDaysProposal(p));
 assert.equal(validateAvailabilityDaysProposal({...p,profile:{...profile,timeZone:'UTC'}}),null);
 assert.equal(validateAvailabilityDaysProposal({...p,profile:{...profile,dateOverrides:[]}}),null);
 assert.equal(validateAvailabilityDaysProposal({...p,days:[1,1]}),null);
});

test('historical proposal restoration does not depend on current overlap validation date',async()=>{
 const {validateAvailabilityDaysProposal}=await import('../src/lib/assistant/availabilityEdit.ts');
 const previousProfile={version:1,timeZone:'UTC',weeklyWindows:[],dateOverrides:[]};
 const days=[1],windows=[{start:'09:00',end:'11:00'},{start:'10:00',end:'12:00'}];
 const profile=replaceAvailabilityDays(previousProfile,days,windows,null);
 assert.ok(validateAvailabilityDaysProposal({previousProfile,profile,days,windows}));
 assert.throws(()=>replaceAvailabilityDays(previousProfile,days,windows,new Date('2026-12-27T00:00:00Z')),/overlap/);
});

test('recurring overlaps cannot be hidden by date overrides including the week boundary',()=>{
 const base={version:1,timeZone:'UTC',weeklyWindows:[{days:[0],start:'00:30',end:'02:00'}],dateOverrides:[{date:'2026-12-27',windows:[]},{date:'2027-01-03',windows:[]}]};
 assert.throws(()=>replaceAvailabilityDays(base,[6],[{start:'23:00',end:'01:00'}],new Date('2026-12-27T00:00:00Z')),/overlap/);
 const adjacent=replaceAvailabilityDays(base,[6],[{start:'23:00',end:'00:30'}],new Date('2026-12-27T00:00:00Z'));
 assert.equal(adjacent.weeklyWindows.length,2);
});
