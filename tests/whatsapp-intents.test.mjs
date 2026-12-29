import test from 'node:test';
import assert from 'node:assert/strict';
import {createWhatsAppIntentAssistant, publicSignals} from '../apps/web/whatsapp-intents.mjs';

function fixture(extra={}) {
  const contexts=new Map(),counts=new Map(),requests=[];
  const store={async previous(from){return contexts.get(from)||'unknown';},async remember(from,intent){contexts.set(from,intent);},async take(bucket,limit){const count=counts.get(bucket)||0;if(count>=limit)return false;counts.set(bucket,count+1);return true;}};
  const env={OPENAI_API_KEY:'test-only',SWAGAT_OPENAI_MODEL:'gpt-4.1-mini',SWAGAT_WHATSAPP_LLM_DAILY_LIMIT:'2',...extra};
  const bot=createWhatsAppIntentAssistant({env,store,fetcher:async(url,options)=>{requests.push(JSON.parse(options.body));return Response.json({choices:[{message:{content:'reschedule'}}]});}});
  return {bot,requests,store,env};
}
test('OpenAI sees only approved administrative words and never private/free-text context',async()=>{
  const {bot,requests}=fixture();
  const reply=await bot.respond('I am Alice Smith at Secret Street, please change my existing appointment','phone-private','https://hospital.example');
  assert.match(reply,/change an appointment/);
  const payload=JSON.stringify(requests);
  for(const secret of ['Alice','Smith','Secret','Street','phone-private'])assert(!payload.includes(secret));
  assert.equal(requests[0].store,false);assert.equal(requests[0].max_completion_tokens,32);
  assert.equal(requests[0].model,'gpt-4.1-mini');
  assert.deepEqual(publicSignals('book for alice@example.test at 10:30 patient 123456'),['book']);
});
test('credentials, medical requests and oversized messages never invoke OpenAI',async()=>{
  const {bot,requests}=fixture();
  for(const text of ['my PIN is secretword','book patient १२३४५६','password private','my name is Alice book','book alice@example.test','medicine for pain','heart pain','book '.repeat(800)])await bot.respond(text,'sender','https://hospital.example');
  assert.equal(requests.length,0);
});
test('daily cap and zero-budget mode fall back locally, with sender-isolated context',async()=>{
  const {bot,requests}=fixture();
  await bot.respond('change appointment','sender','https://hospital.example');
  await bot.respond('later','sender','https://hospital.example');
  const third=await bot.respond('book appointment','sender','https://hospital.example');
  assert.equal(requests.length,2);assert.match(third,/book an appointment/);
  const off=fixture({SWAGAT_WHATSAPP_LLM_DAILY_LIMIT:'0'});
  assert.match(await off.bot.respond('reschedule appointment','a','https://hospital.example'),/change an appointment/);
  assert.match(await off.bot.respond('tomorrow','a','https://hospital.example'),/change an appointment/);
  assert.match(await off.bot.respond('tomorrow','b','https://hospital.example'),/Namaste/);
  assert.equal(off.requests.length,0);
  assert.match(await off.bot.respond('mujhe appointment badalna chahiye','b','https://hospital.example'),/समय बदलने/);
});
test('invalid model output and provider errors cannot produce invented booking claims',async()=>{
  const {store,env}=fixture();
  for(const fetcher of [async()=>{throw Error('timeout');},async()=>new Response('{}',{status:429}),async()=>Response.json({choices:[{message:{content:'Your appointment is booked'}}]})]){
    const bot=createWhatsAppIntentAssistant({env,store,fetcher});
    assert.match(await bot.respond('book appointment','sender'+Math.random(),'https://hospital.example'),/Nothing has been booked/);
  }
});
