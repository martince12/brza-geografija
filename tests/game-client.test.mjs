import test from 'node:test';
import assert from 'node:assert/strict';
import { AnswerDraft } from '../src/features/game/answer-draft.ts';
import { remainingSeconds, answersFilled } from '../src/features/game/model.ts';

test('STOP waits for autosave and atomically submits the latest draft',async t=>{
 const calls=[];let release,closed=0;
 const draft=new AnswerDraft(undefined,async(revision,answers,stop)=>{
  calls.push({revision,answers,stop});
  if(calls.length===1)await new Promise(resolve=>{release=resolve;});
  return {ok:true,revision:revision+1,answers};
 },()=>closed++);
 t.after(()=>draft.dispose());
 draft.change('city','С');const first=draft.flush();
 draft.change('city','Скопје');draft.change('country','Србија');
 const stop=draft.flush(true);assert.equal(draft.getSnapshot().stopping,true);
 draft.change('city','should not be accepted');release();await Promise.all([first,stop]);
 assert.deepEqual(calls.map(c=>c.revision),[0,1]);assert.equal(calls[1].stop,true);
 assert.equal(calls[1].answers.city,'Скопје');assert.equal(closed,1);assert.equal(draft.getSnapshot().status,'closed');
});
test('lost response preserves local text and retries the same revision',async t=>{
 let attempts=0;const calls=[];
 const draft=new AnswerDraft(undefined,async(revision,answers)=>{calls.push(revision);if(attempts++===0)throw Error('offline');return {ok:true,revision:1,answers};},()=>{});
 t.after(()=>draft.dispose());draft.change('city','Охрид');await draft.flush();assert.equal(draft.getSnapshot().status,'error');assert.equal(draft.getSnapshot().answers.city,'Охрид');await draft.flush();
 assert.deepEqual(calls,[0,0]);assert.equal(draft.getSnapshot().status,'saved');
});
test('duplicate-tab conflict requires explicit reconciliation and does not overwrite local draft',async t=>{
 let calls=0;const draft=new AnswerDraft(undefined,async()=>{calls++;return {ok:false,error:'REVISION_CONFLICT',revision:2,answers:{city:'Битола'}};},()=>{});
 t.after(()=>draft.dispose());draft.change('city','Охрид');await draft.flush();assert.equal(draft.getSnapshot().status,'conflict');assert.equal(draft.getSnapshot().answers.city,'Охрид');await draft.flush(true);assert.equal(calls,1);assert.equal(draft.getSnapshot().stopping,false);
 draft.acceptRemote();assert.equal(draft.getSnapshot().answers.city,'Битола');assert.equal(draft.getSnapshot().revision,2);
 draft.change('city','Скопје');draft.reconcile({revision:3,answers:{city:'Прилеп'}});assert.equal(draft.getSnapshot().status,'conflict');assert.equal(draft.getSnapshot().answers.city,'Скопје');
});
test('closed round freezes draft and triggers state recovery',async t=>{
 let closed=0;const draft=new AnswerDraft(undefined,async()=>({ok:false,error:'ROUND_CLOSED'}),()=>closed++);
 t.after(()=>draft.dispose());draft.change('city','Скопје');await draft.flush();draft.change('city','changed');assert.equal(draft.getSnapshot().answers.city,'Скопје');assert.equal(closed,1);assert.equal(draft.getSnapshot().status,'closed');
});
test('deadline uses synchronized server time plus monotonic elapsed time, and STOP rejects whitespace',()=>{
 const base=Date.parse('2026-12-29T12:00:00Z');const clock={serverTime:base,receivedAt:100};
 assert.equal(remainingSeconds('2026-12-29T12:00:30Z',clock,10100),20);
 assert.equal(remainingSeconds('2026-12-29T12:00:30Z',clock,40100),0);
 assert.equal(answersFilled([{id:'a'}],{a:' \n\t '}),false);assert.equal(answersFilled([{id:'a'}],{a:'Охрид'}),true);
});
