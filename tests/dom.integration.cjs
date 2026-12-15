/* Tests delivered UI code with a DOM and simulated SillyTavern modules/HTTP.
   Not a real-browser or real-model end-to-end test. */
const {JSDOM}=require('jsdom');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'..');
const clone=x=>JSON.parse(JSON.stringify(x));
(async()=>{
 const dom=new JSDOM('<body><div id="chat"></div><div id="send_form"><textarea id="send_textarea"></textarea></div><div id="extensions_settings2"></div><button id="option_regenerate">regenerate</button></body>',{url:'http://localhost/'});
 global.document=dom.window.document;global.MutationObserver=dom.window.MutationObserver;global.location=dom.window.location;
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true};
 dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new dom.window.Event('close'))};
 const notices=[];global.toastr=Object.fromEntries(['info','warning','error'].map(k=>[k,m=>notices.push([k,m])]));
 const handlers={},events=Object.fromEntries(['APP_READY','CHAT_CHANGED','MESSAGE_SENT','MESSAGE_RECEIVED','MESSAGE_DELETED','MESSAGE_SWIPED','MESSAGE_EDITED','MORE_MESSAGES_LOADED','GENERATION_STARTED','GENERATION_ENDED','GENERATION_STOPPED','GENERATION_AFTER_COMMANDS'].map(x=>[x,x]));
 let server=[],reject=false,loseReply=false;
 const c={characterId:0,groupId:null,chatId:'one-chat',name1:'你',name2:'角色',characters:[{name:'角色',avatar:'a.png',first_mes:'角色原开场',data:{alternate_greetings:['备选开场']}}],
 chat:[{name:'角色',is_user:false,is_system:false,mes:'A-OLD-SECRET',extra:{}},{name:'你',is_user:true,is_system:false,mes:'A-USER',extra:{}}],
 chatMetadata:{integrity:'original',note_prompt:'NOTE A',variables:{n:3}},extensionSettings:{memory:{source:'extras',memoryFrozen:false},vectors:{enabled_chats:false}},extensionPrompts:{'1_memory':{value:'OLD SUMMARY'}},
 eventTypes:events,eventSource:{on(t,f){(handlers[t]??=[]).push(f);if(t==='APP_READY')queueMicrotask(f)},async emit(t,...args){for(const f of handlers[t]||[])await f(...args)}},
 setExtensionPrompt(k,value){this.extensionPrompts[k]={value}},getRequestHeaders:()=>({'Content-Type':'application/json'}),substituteParams:s=>s,
 updateChatMetadata(x){this.chatMetadata=clone(x)},
 async saveChat(){server=[{chat_metadata:clone(this.chatMetadata),user_name:'unused',character_name:'unused'},...clone(this.chat)]},
 async clearChat(){document.querySelector('#chat').replaceChildren()},
 async printMessages(){const host=document.querySelector('#chat');host.replaceChildren();this.chat.forEach((m,i)=>{const n=document.createElement('div');n.className='mes';n.setAttribute('mesid',i);n.textContent=m.mes;host.append(n)})},swipe:{state:()=> 'none'},scrollChatToBottom(){}};
 global.SillyTavern={getContext:()=>c};
 global.fetch=async(url,options)=>{
  if(url==='/api/chats/save'){
   if(reject)return {ok:false,status:500};
   const body=JSON.parse(options.body);assert.equal(body.force,false);server=clone(body.chat);
   if(loseReply){loseReply=false;throw Error('response lost')}
   return {ok:true,json:async()=>({ok:true})};
  }
  if(url==='/api/chats/get')return {ok:true,json:async()=>clone(server)};
  throw Error('Unexpected network: '+url);
 };
 const dataURL=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
 let code=await fs.readFile(path.join(root,'index.js'),'utf8');
 code=code.replace("'../../../../script.js'",JSON.stringify(dataURL('export function isGenerating(){return false}export const is_send_press=false;export function cancelDebouncedChatSave(){} export async function showMoreMessages(n){await globalThis.__ltLoad(n)}')))
 .replace("'../../../extensions.js'",JSON.stringify(dataURL('export const modules=[];export function cancelDebouncedMetadataSave(){}')))
 .replace("'./core.js?v=040'",JSON.stringify(pathToFileURL(path.join(root,'core.js')).href))
 .replace("'./directory.js?v=040'",JSON.stringify(pathToFileURL(path.join(root,'directory.js')).href));
 await c.printMessages();await import(dataURL(code));await delay(0);
 const key='dio_scene_container_v2',tag='dio_scene';
 const until=async(fn)=>{for(let i=0;i<200;i++){if(fn())return;await delay(5)}throw Error('Timed out '+notices.map(x=>x[1]).join('|'))};
 const click=async(text,scope=document)=>{const b=[...scope.querySelectorAll('button')].find(x=>x.textContent===text);assert.ok(b,'button '+text);b.click();await delay(0)};
 const done=()=>until(()=>!document.querySelector('.sc-saving'));
 await click('开启小剧场');await done();assert.ok(c.chatMetadata[key]);
 const aId=c.chatMetadata[key].activeId;
 assert.equal(c.chatMetadata[key].scenes[aId].title,'剧场1');
 assert.ok(document.querySelector('.sc-history-bar'));
 const header=document.querySelector('.sc-settings .inline-drawer > .inline-drawer-toggle.inline-drawer-header');
 const settingsBody=document.querySelector('#sc-settings-body');
 assert.equal(settingsBody.hidden,true);
 assert.equal(header.getAttribute('aria-expanded'),'false');
 header.querySelector('b').click();
 assert.equal(settingsBody.hidden,false);
 assert.equal(header.getAttribute('aria-expanded'),'true');
 assert.ok(settingsBody.querySelector('button').textContent.includes('导出聊天备份'));
 header.querySelector('.inline-drawer-icon').click();
 assert.equal(settingsBody.hidden,true);
 const show=async()=>{document.querySelector('.sc-history-bar').click();await delay(0)};
 const resumeFirst=async()=>{await show();await click('继续',document.querySelector('.lt-h-row'));await done()};
 await click('收起，下一场');await done();
 assert.equal(document.querySelector('.sc-dialog'),null); // no setup form
 assert.equal(c.chat[0].mes,'A-OLD-SECRET');assert.equal(c.chat[0].is_system,true);
 assert.equal(document.querySelectorAll('#chat > .sc-card').length,0);
 assert.equal(document.querySelectorAll('#chat > .sc-archived-node').length,2);
 assert.equal(document.querySelectorAll('#chat > .mes').length,c.chat.length); // native nodes not removed
 assert.equal(c.extensionPrompts['1_memory'].value,'');
 assert.equal(document.querySelector('.sc-history-bar').textContent,'▸ 往期 · 1 场');
 const stateBefore=JSON.stringify(c.chatMetadata),chatBefore=JSON.stringify(c.chat);
 await show();
 document.querySelector('.lt-h-entry').click();await delay(0);
 assert.ok(document.querySelector('.lt-h-body').textContent.includes('A-OLD-SECRET'));
 assert.equal(JSON.stringify(c.chatMetadata),stateBefore);assert.equal(JSON.stringify(c.chat),chatBefore);
 assert.equal(c.chat[0].is_system,true);
 await click('‹ 返回');
 await click('关闭',document.querySelector('#lt-history-dialog'));
 for(let i=0;i<6;i++){
  await resumeFirst();
  assert.equal(c.chatMetadata[key].order.length,1);
  await click('收起，下一场');await done();
  assert.equal(c.chatMetadata[key].scenes[c.chatMetadata[key].activeId].title,'剧场2');
  assert.equal(c.chat.length,3);
  assert.equal(server[0].chat_metadata[key].order.length,2);
 }
 console.log('PASS read-only directory, repeated resume and next');
 c.chat.push({name:'你',is_user:true,is_system:false,mes:'B-NEW',extra:{}});await c.eventSource.emit('MESSAGE_SENT',c.chat.length-1);await c.printMessages();await delay(50);
 assert.equal(c.chat.at(-1).extra[tag].sceneId,c.chatMetadata[key].activeId);
 let prompt=c.chat.filter(m=>!m.is_system).map(m=>({...m})),aborted=false;
 await global.littleTheatreGuard(prompt,1000,()=>aborted=true,'normal');
 assert.equal(aborted,false);assert.deepEqual(prompt.map(m=>m.mes),['B-NEW']);
 console.log('PASS normal input auto-membership and current-scene-only prompt copy');
 await resumeFirst();
 assert.equal(c.chatMetadata[key].activeId,aId);assert.equal(c.chatMetadata.note_prompt,'NOTE A');
 assert.equal(c.chat.find(m=>m.mes==='B-NEW').is_system,true);
 const beforeRegen=c.chat.filter(m=>!m.extra?.[tag]?.boundary).map(m=>m.mes);
 await c.eventSource.emit('GENERATION_STARTED','regenerate',{},false);
 // The verified native regenerate path removes one tail message before interceptors run.
 assert.ok(c.chat.at(-1).extra[tag].boundary);c.chat.pop();await c.eventSource.emit('MESSAGE_DELETED',c.chat.length);
 prompt=c.chat.filter(m=>!m.is_system).map(m=>({...m}));aborted=false;
 await global.littleTheatreGuard(prompt,1000,()=>aborted=true,'regenerate');assert.equal(aborted,true);
 assert.deepEqual(c.chat.filter(m=>!m.extra?.[tag]?.boundary).map(m=>m.mes),beforeRegen);
 console.log('PASS resume local state and boundary protects archived tail during regenerate');
 c.chat.push({name:'你',is_user:true,is_system:false,mes:'A-AGAIN',extra:{}});await c.eventSource.emit('MESSAGE_SENT',c.chat.length-1);
 assert.equal(c.chat.at(-1).extra[tag].sceneId,aId);
 await c.saveChat();c.chatMetadata=clone(server[0].chat_metadata);c.chat=clone(server.slice(1));await c.printMessages();await c.eventSource.emit('CHAT_CHANGED','one-chat');await delay(50);
 assert.equal(c.chatMetadata[key].activeId,aId);assert.ok(document.querySelector('.sc-history-bar'));
 console.log('PASS noncontiguous resumed scene persists through serialized reload');
 c.extensionSettings.vectors.enabled_chats=true;aborted=false;await global.littleTheatreGuard([],1000,()=>aborted=true,'normal');assert.equal(aborted,true);c.extensionSettings.vectors.enabled_chats=false;
 const err=console.error;console.error=(...args)=>{if(args[0]==='[Scene Container]'&&String(args[1]?.message).includes('HTTP 500'))return;err(...args)};
 reject=true;const previous=JSON.stringify(c.chat),prevMeta=JSON.stringify(c.chatMetadata);
 await click('收起，下一场');await until(()=>notices.some(x=>x[1].includes('HTTP 500')));
 assert.equal(JSON.stringify(c.chat),previous);assert.equal(JSON.stringify(c.chatMetadata),prevMeta);reject=false;
 console.log('PASS recall conflict abort; rejected save leaves native messages and index intact');
 loseReply=true;await click('收起，下一场');await done();assert.notEqual(c.chatMetadata[key].activeId,aId);
 console.log('PASS lost save response recovered with persisted revision');
 // Old unmounted scene still reachable using history, without any original chat node removal.
 document.querySelectorAll('#chat > .mes').forEach((node,i)=>{if(i<2)node.remove()});await c.eventSource.emit('MORE_MESSAGES_LOADED');await delay(50);
 await show();
 assert.ok([...document.querySelectorAll('.lt-h-entry')].some(n=>n.textContent.includes('A-USER')));
 const row=[...document.querySelectorAll('.lt-h-entry')].find(n=>n.textContent.includes('A-USER'));
 row.click();await delay(0);
 assert.ok(document.querySelector('.lt-h-body').textContent.includes('A-OLD-SECRET'));
 await click('关闭',document.querySelector('#lt-history-dialog'));
 const ta=document.getElementById('send_textarea');
 ta.value='手输的情境';
 ta.dispatchEvent(new dom.window.CustomEvent('theatre-vault:inserted',{bubbles:true,detail:{title:'旧书店'}}));
 for(let i=0;i<46;i++){
   c.chat.push({is_user:i===0,mes:i===0?ta.value:'楼层'+i,extra:{}});
   await c.eventSource.emit(i===0?'MESSAGE_SENT':'MESSAGE_RECEIVED',c.chat.length-1);
 }
 await c.printMessages();
 [...document.querySelectorAll('#chat > .mes')].slice(0,-5).forEach(n=>n.remove());
 await c.eventSource.emit('MORE_MESSAGES_LOADED');await delay(55);
 assert.equal(document.querySelectorAll('#chat > .mes').length,5);
 assert.equal(document.querySelector('.sc-current').textContent,'旧书店');
 document.querySelector('.sc-current').click();await delay(0);
 assert.equal(document.querySelectorAll('.lt-h-msg').length,15);
 for(let n=0;n<3;n++)await click('加载更早的楼层');
 assert.equal(document.querySelectorAll('.lt-h-msg').length,46);
 assert.ok(document.querySelector('.lt-h-body').textContent.includes('手输的情境'));
 await click('关闭',document.querySelector('#lt-history-dialog'));
 assert.equal(document.querySelectorAll('#chat > .mes').length,5);
 global.__ltLoad=async n=>{
    const host=document.querySelector('#chat'), first=host.querySelector('.mes');
    let end=Number(first.getAttribute('mesid'));
    for(let j=Math.max(0,end-n);j<end;j++){
        const el=document.createElement('div');el.className='mes';el.setAttribute('mesid',j);first.before(el);
    }
    await c.eventSource.emit('MORE_MESSAGES_LOADED');
 };
 await click('加载本场更早消息');
 await delay(50);
 assert.equal(document.querySelectorAll('#chat > .mes').length,10);
 await click('收起，下一场');await done();
 await show();
 const search=document.querySelector('#lt-history-dialog input');
 search.value='楼层21';
 search.dispatchEvent(new dom.window.CustomEvent('input',{}));await delay(180);
 assert.equal(document.querySelectorAll('.lt-h-row').length,1);
 await click('☆',document.querySelector('.lt-h-row'));await done();
 assert.ok(document.querySelector('.lt-h-star').textContent==='★');
 document.querySelector('.lt-h-entry').click();await delay(0);
 assert.ok(document.querySelector('.lt-h-body').textContent.includes('楼层21'));
 await click('继续此场');await done();
 assert.ok(c.chatMetadata[key].scenes[c.chatMetadata[key].activeId].pinned);
 assert.equal(c.chat.filter(m=>!m.is_system).length,46);
 console.log('PASS native next page, title bridge, search, pin, resume');
 console.log('All DOM integration scenarios passed. No real browser/model was used.');
})().catch(e=>{console.error(e.message);process.exitCode=1});
