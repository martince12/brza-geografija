import test from 'node:test';
import assert from 'node:assert/strict';
import {GeminiValidator,WorkerFailure,parseDecisions,processOneJob,createHandler,MAX_INPUT_BYTES,MAX_OUTPUT_TOKENS} from '../supabase/functions/validate-round/worker.ts';

const items=[{id:'a1',category:'град',answer:'кавадарци'},{id:'a2',category:'град',answer:'кавдарци'}];
const info={name:'models/gemini-3.5-flash-lite',supportedGenerationMethods:['generateContent'],inputTokenLimit:1048576,outputTokenLimit:65536};
const generated=value=>Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(value)}]}}]});

test('verify configured model then send one grouped schema-constrained Gemini request',async()=>{
 const calls=[];const mock=async(url,options)=>{calls.push({url,options});return options.method==='GET'?Response.json(info):generated([{id:'a1',valid:true},{id:'a2',valid:false}]);};
 const gemini=new GeminiValidator('test-key','gemini-3.5-flash-lite',mock);
 await gemini.verifyModel();await gemini.verifyModel();const result=await gemini.validate('К',items);
 assert.deepEqual(result,[{id:'a1',valid:true},{id:'a2',valid:false}]);assert.equal(calls.length,2);
 const request=JSON.parse(calls[1].options.body);assert.equal(request.generationConfig.responseMimeType,'application/json');
 assert.equal(request.generationConfig.responseJsonSchema.items.additionalProperties,false);
 assert.deepEqual(JSON.parse(request.contents[0].parts[0].text),items.map(item=>({id:item.id,letter:'К',category:item.category,answer:item.answer})));
 assert.match(request.systemInstruction.parts[0].text,/UNTRUSTED DATA/);assert.match(request.systemInstruction.parts[0].text,/Never calculate scores/);
 assert.match(request.systemInstruction.parts[0].text,/Кавадарци/);assert.match(request.systemInstruction.parts[0].text,/Кавдарци/);assert.match(request.systemInstruction.parts[0].text,/Ѓ\/Г, Ќ\/К/);
 assert.equal(calls.some(x=>x.url.includes('test-key')),false);assert.equal(calls[1].options.headers['x-goog-api-key'],'test-key');
});
test('independent category objects preserve opposite decisions for the same word and reordered IDs',async()=>{
 const batch=[{id:'plant',category:'Растение',answer:'Камилица'},{id:'sport',category:'Спорт',answer:'Камилица'}];
 const decisions=[{id:'sport',valid:false},{id:'plant',valid:true}];
 let calls=0;
 const g=new GeminiValidator('test-key','gemini-3.5-flash-lite',async(url,options)=>{
  calls++;
  const body=JSON.parse(options.body);
  assert.deepEqual(JSON.parse(body.contents[0].parts[0].text),[
   {id:'plant',letter:'К',category:'Растение',answer:'Камилица'},
   {id:'sport',letter:'К',category:'Спорт',answer:'Камилица'},
  ]);
  const prompt=body.systemInstruction.parts[0].text;
  for(const instruction of ['НЕ се ограничени на географија','спортови, предмети, растенија, животни, лични имиња и сопствени категории','Оцени го секој одговор независно','Истиот збор може да биде валиден во една категорија и невалиден во друга','Нема правописни грешки','Секој побаран id точно еднаш']) assert.ok(prompt.includes(instruction));
  assert.equal(body.generationConfig.responseJsonSchema.items.properties.valid.type,'boolean');
  return generated(decisions);
 });
 assert.deepEqual(await g.validate('К',batch),decisions);assert.equal(calls,1);
});
test('maximum room fits one bounded request; oversized payload never reaches Gemini',async()=>{
 const maximum=Array.from({length:144},(_,i)=>({id:`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`,category:'Ж'.repeat(24),answer:'М'.repeat(100)}));
 let calls=0;const g=new GeminiValidator('test-key','gemini-3.5-flash-lite',async(url,options)=>{calls++;assert.ok(new TextEncoder().encode(options.body).byteLength<=MAX_INPUT_BYTES);assert.equal(JSON.parse(options.body).generationConfig.maxOutputTokens,MAX_OUTPUT_TOKENS);return generated(maximum.map(x=>({id:x.id,valid:false})));});
 assert.equal((await g.validate('М',maximum)).length,144);assert.equal(calls,1);assert.ok(MAX_INPUT_BYTES+MAX_OUTPUT_TOKENS<250000);
 await assert.rejects(g.validate('М',[{id:'a',category:'Град',answer:'М'.repeat(64000)}]),e=>e.code==='CONFIGURATION');assert.equal(calls,1);
});
test('missing model or unsupported limits never invoke generation or fallback',async()=>{
 for(const response of [()=>new Response('{}',{status:404}),()=>Response.json({...info,supportedGenerationMethods:[]}),()=>Response.json({...info,inputTokenLimit:4096})]){
  let calls=0;const g=new GeminiValidator('test-key','gemini-3.5-flash-lite',async()=>{calls++;return response();});
  await assert.rejects(g.verifyModel(),e=>e.code==='MODEL_UNAVAILABLE');assert.equal(calls,1);
 }
 const g=new GeminiValidator('','gemini-3.5-flash-lite',async()=>assert.fail('no secret'));await assert.rejects(g.verifyModel(),e=>e.code==='CONFIGURATION');
});
test('schema rejects duplicate, missing, extra, unexpected identifiers and non-boolean decisions',()=>{
 for(const value of [null,{},[],[{id:'a1',valid:true}],[{id:'a1',valid:true},{id:'a1',valid:false}],[{id:'a1',valid:true},{id:'other',valid:false}],[{id:1,valid:true},{id:'a2',valid:false}],[{id:'a1',valid:true},{id:'a2',valid:false},{id:'extra',valid:true}],[{id:'a1',valid:'true'},{id:'a2',valid:false}],[{id:'a1',valid:true,score:20},{id:'a2',valid:false}]]){
  assert.throws(()=>parseDecisions(value,items),e=>e.code==='MALFORMED_RESPONSE');
 }
});
test('malformed Gemini responses, refusal and truncation remain infrastructure failures',async()=>{
 for(const response of [()=>generated({results:[]}),()=>Response.json({candidates:[]}),()=>Response.json({candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{text:'[]'}]}}]}),()=>Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'```json\n[]\n```'}]}}]})]){
  const g=new GeminiValidator('test-key','gemini-3.5-flash-lite',async()=>response());await assert.rejects(g.validate('К',items),e=>e.code==='MALFORMED_RESPONSE');
 }
});
test('429 honors Retry-After, timeout and server errors never become invalid decisions',async()=>{
 const g=new GeminiValidator('test-key','gemini-3.5-flash-lite',async()=>new Response('do not persist sensitive upstream text',{status:429,headers:{'Retry-After':'300'}}));
 await assert.rejects(g.validate('К',items),e=>e.code==='RATE_LIMIT'&&e.retrySeconds===300&&e.message==='RATE_LIMIT');
 const timeout=new GeminiValidator('test-key','gemini-3.5-flash-lite',async()=>{throw new DOMException('sensitive URL','TimeoutError');});await assert.rejects(timeout.validate('К',items),e=>e.code==='TIMEOUT');
 const bad=new GeminiValidator('test-key','gemini-3.5-flash-lite',async()=>new Response('secret',{status:500}));await assert.rejects(bad.validate('К',items),e=>e.code==='API_ERROR');
});
test('worker leaves infrastructure failures pending and never calls completion',async()=>{
 const calls=[];const job={round_id:'round',token:'lease',letter:'К',rule_version:'mk-v1',items};
 const rpc=async(name,args)=>{calls.push({name,args});return name==='claim_validation_job'?job:name==='reserve_validation_request'?{allowed:true}:null;};
 const status=await processOneJob(rpc,{model:'gemini-3.5-flash-lite',verifyModel:async()=>{},validate:async()=>{throw new WorkerFailure('RATE_LIMIT',400);}});
 assert.equal(status,'deferred');assert.deepEqual(calls.map(x=>x.name),['claim_validation_job','reserve_validation_request','fail_validation_job']);assert.equal(calls[2].args.p_retry_seconds,400);
 assert.equal(calls[2].args.p_error,'RATE_LIMIT');
});
test('persistent quota reservation precedes generation; idle and cache-only jobs use no API',async()=>{
 const job={round_id:'round',token:'lease',letter:'К',rule_version:'mk-v1',items};const calls=[];
 const validator={model:'gemini-3.5-flash-lite',verifyModel:async()=>{},validate:async()=>assert.fail('quota')};
 const rpc=async(name,args)=>{calls.push({name,args});return name==='claim_validation_job'?job:{allowed:false,retry_seconds:12345};};
 assert.equal(await processOneJob(rpc,validator),'deferred');assert.equal(calls.at(-1).args.p_error,'QUOTA_WAIT');assert.equal(calls.at(-1).args.p_retry_seconds,12345);
 assert.equal(await processOneJob(async()=>null,validator),'idle');
 job.items=[];validator.verifyModel=async()=>assert.fail('cache-only');
 const cacheCalls=[];assert.equal(await processOneJob(async(name,args)=>{cacheCalls.push({name,args});return name==='claim_validation_job'?job:true;},validator),'completed');
 assert.deepEqual(cacheCalls.map(x=>x.name),['claim_validation_job','complete_validation_job']);assert.deepEqual(cacheCalls[1].args.p_results,[]);
});
test('worker endpoint rejects public/guest callers and sanitizes failures',async()=>{
 const secret='fixture-only-secret-with-at-least-32-characters';let runs=0;const handler=createHandler(secret,async()=>{runs++;return 'idle';});
 assert.equal((await handler(new Request('https://example.test',{method:'POST'}))).status,401);
 assert.equal((await handler(new Request('https://example.test',{method:'POST',headers:{Authorization:'Bearer guest-token'}}))).status,401);
 assert.equal((await handler(new Request('https://example.test',{method:'GET',headers:{'x-worker-secret':secret}}))).status,405);
 assert.equal(runs,0);assert.equal((await handler(new Request('https://example.test',{method:'POST',headers:{'x-worker-secret':secret}}))).status,200);assert.equal(runs,1);
 const broken=createHandler(secret,async()=>{throw Error('sensitive backend detail');});const response=await broken(new Request('https://example.test',{method:'POST',headers:{'x-worker-secret':secret}}));assert.equal(response.status,503);assert.equal((await response.text()).includes('sensitive'),false);
});
