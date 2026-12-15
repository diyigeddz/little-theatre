import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY, TAG, LEGACY, BLUEPRINT_COMPAT, clone, tagOf, members, fullMes, transition, reconcile, filterPromptCopy, issues, exportChat } from '../core.js';
const original = () => [
 {name:'角色',is_user:false,is_system:false,mes:'OLD_A',swipe_id:1,swipes:['A0','OLD_A'],swipe_info:[{extra:{}},{extra:{reasoning:'reason'}}],extra:{reasoning:'reason',media:[{url:'/image.png'}],files:[{url:'/file.txt'}],custom:{untouched:9}}},
 {name:'你',is_user:true,is_system:false,mes:'REPLY_A',extra:{bias:'old bias'}},
 {name:'角色',is_user:false,is_system:true,mes:'TOOL_A',extra:{tool_invocations:[{id:'tool1',name:'x',result:'ARCHIVED_TOOL_SECRET'}],memory:'OLD_SUMMARY'}},
];
const metadata=()=>({integrity:'preserve',note_prompt:'NOTE_A',variables:{score:7},world_info:'Shared book',timedWorldInfo:{sticky:{old:1}}});
const enable=()=>transition(metadata(),original(),{type:'enable'});
test('numbered titles survive edits, resume and upgrade; manual names persist and can reset',()=>{
 let x=enable();const first=x.metadata[KEY].activeId;
 assert.equal(x.metadata[KEY].scenes[first].title,'剧场1');
 x=next(x);const second=x.metadata[KEY].activeId;add(x);
 assert.equal(x.metadata[KEY].scenes[second].title,'剧场2');
 x.metadata[KEY].scenes[first].title='旧的截取标题';reconcile(x.metadata,x.messages);
 assert.equal(x.metadata[KEY].scenes[first].title,'剧场1');
 x=transition(x.metadata,x.messages,{type:'rename',id:first,title:'雨夜'});
 x.messages[1].mes='修改发言';reconcile(x.metadata,x.messages);
 assert.equal(x.metadata[KEY].scenes[first].title,'雨夜');
 x=transition(x.metadata,x.messages,{type:'resume',id:first});
 assert.equal(x.metadata[KEY].scenes[second].title,'剧场2');
 x=transition(x.metadata,x.messages,{type:'rename',id:first,title:''});
 assert.equal(x.metadata[KEY].scenes[first].title,'剧场1');
 x=next(x);assert.equal(x.metadata[KEY].scenes[x.metadata[KEY].activeId].title,'剧场3');
});
const next=x=>transition(x.metadata,x.messages,{type:'next'});
function add(x,text='SCENE_B') { x.messages.push({name:'你',is_user:true,is_system:false,mes:text,extra:{}}); reconcile(x.metadata,x.messages); }
function plain(message) { const m=clone(message);delete m.extra?.[TAG];for(const i of m.swipe_info||[])delete i.extra?.[TAG];return m; }
test('soft archive retains original messages, order, swipes, media, reasoning and tool fields',()=>{
 const a=enable(),b=next(a);
 assert.equal(b.messages.length,4);
 assert.deepEqual(b.messages.slice(0,3).map(fullMes),original().map(m=>m.mes));
 assert.ok(b.messages.slice(0,3).every(m=>m.is_system));
 assert.ok(b.messages.slice(0,3).every(m=>m.extra?.type));
 for(let i=0;i<3;i++){
   assert.deepEqual(b.messages[i].swipes,original()[i].swipes);
   assert.deepEqual(b.messages[i].extra?.reasoning,original()[i].extra?.reasoning);
   assert.deepEqual(b.messages[i].extra?.media,original()[i].extra?.media);
   assert.deepEqual(b.messages[i].extra?.files,original()[i].extra?.files);
 }
 assert.equal(b.metadata.integrity,'preserve');assert.equal(b.metadata.world_info,'Shared book');
 assert.deepEqual(b.metadata.variables,{});assert.equal(b.metadata.note_prompt,'');assert.deepEqual(b.metadata.timedWorldInfo,{});
 assert.equal(a.messages[0].is_system,false);
});
test('new messages automatically belong to active scene; title requires no AI',()=>{
 const b=next(enable());add(b);
 const active=b.metadata[KEY].activeId;
 assert.equal(tagOf(b.messages.at(-1)).sceneId,active);
 assert.equal(b.metadata[KEY].scenes[active].title,'剧场2');
 assert.equal(b.messages.at(-1).is_system,false);
});
test('resume permits noncontiguous scene membership without reordering history',()=>{
 const a=enable(),id=a.metadata[KEY].activeId;let b=next(a);add(b);
 const before=b.messages.filter(m=>!tagOf(m).boundary).map(m=>m.mes);
 b=transition(b.metadata,b.messages,{type:'resume',id});add(b,'A_CONTINUED');
 assert.deepEqual(b.messages.filter(m=>!tagOf(m).boundary).map(m=>m.mes),[...before,'A_CONTINUED']);
 assert.equal(members(b.messages,id).length,4);
 assert.equal(b.metadata.variables.score,7);assert.equal(b.metadata.note_prompt,'NOTE_A');
 assert.equal(b.messages.find(m=>m.mes==='SCENE_B').is_system,true);
 assert.equal(b.messages[0].is_system,false);assert.equal(b.messages[2].is_system,true);
});
test('stable UUID membership survives floor deletion, edit and changing swipe extras',()=>{
 const a=enable(),oldId=tagOf(a.messages[0]).id;
 a.messages[0].extra=clone(a.messages[0].swipe_info[0].extra);a.messages[0].mes='edited alternate';
 a.messages.splice(1,1);reconcile(a.metadata,a.messages);
 assert.equal(tagOf(a.messages[0]).id,oldId);
 assert.equal(a.metadata[KEY].scenes[a.metadata[KEY].activeId].messageIds.length,2);
 assert.equal(a.metadata[KEY].scenes[a.metadata[KEY].activeId].title,'剧场1');
});
test('accidental duplicate UUID is replaced; new copied message belongs to current scene',()=>{
 const b=next(enable());b.messages.push(clone(b.messages[0]));reconcile(b.metadata,b.messages);
 assert.notEqual(tagOf(b.messages.at(-1)).id,tagOf(b.messages[0]).id);
 assert.equal(tagOf(b.messages.at(-1)).sceneId,b.metadata[KEY].activeId);
});
test('archived unhide is repaired and native tool-call exception is filtered from prompt copy',()=>{
 const b=next(enable());add(b);b.messages[0].is_system=false;reconcile(b.metadata,b.messages);
 assert.equal(b.messages[0].is_system,true);
 // Mirrors the verified 1.19.0 native coreChat filter, including its tool exception.
 const prompt=b.messages.filter(x=>!x.is_system||Array.isArray(x.extra?.tool_invocations)).map(x=>({...x}));
 assert.ok(JSON.stringify(prompt).includes('ARCHIVED_TOOL_SECRET'));
 filterPromptCopy(prompt,b.messages,b.metadata[KEY]);
 assert.deepEqual(prompt.map(x=>x.mes),['SCENE_B']);assert.equal(b.messages[2].mes,'TOOL_A');
 assert.throws(()=>filterPromptCopy(b.messages,b.messages,b.metadata[KEY]));
});
test('repeat Next on a blank scene creates no empty archive pile',()=>{
 let b=next(enable());const count=b.metadata[KEY].order.length;
 for(let i=0;i<5;i++)b=next(b);
 assert.equal(b.metadata[KEY].order.length,count);
});
test('shelve then ordinary sending creates a new scene and preserves original history',()=>{
 let b=transition(metadata(),original(),{type:'enable'});b=transition(b.metadata,b.messages,{type:'archive'});
 assert.equal(b.metadata[KEY].activeId,null);assert.ok(tagOf(b.messages.at(-1)).boundary);
 add(b,'NEXT_AFTER_PAUSE');assert.ok(b.metadata[KEY].activeId);assert.equal(b.messages[0].is_system,true);
});
test('uninstall recovery restores original native exclusion flags without losing any original message',()=>{
 const b=next(enable());const d=transition(b.metadata,b.messages,{type:'disable'});
 assert.deepEqual(d.messages,original());assert.equal(d.metadata[KEY],undefined);
});
test('serialized export preserves full ordinary message history and scene index',()=>{
 const b=next(enable());add(b);
 const rows=exportChat(b.metadata,b.messages).split('\n').map(JSON.parse);
 assert.equal(rows[1].mes,'OLD_A');assert.ok(rows[0].chat_metadata[KEY]);
 const ids=b.messages.map(m=>tagOf(m).id);reconcile(rows[0].chat_metadata,rows.slice(1));assert.deepEqual(rows.slice(1).map(m=>tagOf(m).id),ids);
});
test('v0.1 migration restores archived messages to native history with a legacy rescue copy',()=>{
 const old={version:1,archives:[{id:'old',title:'过去',messages:original(),metadata:metadata()}],active:{id:'current',title:'现在'}};
 const metadataOld={integrity:'same', [LEGACY]:old};
 const b=transition(metadataOld,[{name:'你',is_user:true,is_system:false,mes:'CURRENT'}],{type:'migrate'});
 assert.equal(b.messages.length,4);assert.equal(b.messages[0].mes,'OLD_A');assert.equal(b.messages[3].mes,'CURRENT');
 assert.equal(b.messages[0].is_system,true);assert.equal(b.messages[3].is_system,false);
 assert.equal(b.metadata[LEGACY],undefined);assert.deepEqual(b.metadata.dio_legacy_rescue,old);
 assert.deepEqual(metadataOld[LEGACY],old);
});
test('rename never changes message content or isolation state',()=>{
 const b=next(enable()),id=b.metadata[KEY].order[0];
 const r=transition(b.metadata,b.messages,{type:'rename',id,title:'一个名字'});
 assert.equal(r.metadata[KEY].scenes[id].title,'一个名字');assert.equal(r.messages[0].is_system,true);assert.equal(r.messages[0].mes,'OLD_A');
});
test('blueprint V1.4.1 hidden memory blocks are sealed while archived and restored on resume',()=>{
 const source='正文前<meow_FM>serial:🌌No.007\nplot:旧场秘密</meow_FM>正文中<时间线>今天|2026-11-25|夜\n+2026-11-25|旧场事件</时间线><网文元素>旧场远景</网文元素><成就表>1|x</成就表><成就>1</成就>正文后';
 const meta={note_prompt:'',variables:{'网文远景':'旧场路线','时间线数据':'旧场时间线'}};
 let x=transition(meta,[{name:'角色',is_user:false,is_system:false,mes:source,extra:{}}],{type:'enable'});
 const id=x.metadata[KEY].activeId;
 x=next(x);
 const archived=x.messages.find(m=>tagOf(m)?.sceneId===id && !tagOf(m)?.boundary);
 assert.equal(archived.is_system,true);
 assert.equal(archived.extra.type,'dio_scene_archived');
 assert.ok(archived.extra[BLUEPRINT_COMPAT]);
 assert.equal(archived.mes,'正文前正文中正文后');
 assert.equal(/<meow_FM>|<时间线>|<网文元素>|<成就表>|<成就>/.test(archived.mes),false);
 // Mirrors Blueprint narrative/achievement skip: archived system floors with extra.type are not story floors.
 assert.equal(!!(archived.is_system && archived.extra?.type),true);
 // Per-scene chat variables were already isolated by 0.3.2 and stay empty in a fresh scene.
 assert.deepEqual(x.metadata.variables,{});
 x=transition(x.metadata,x.messages,{type:'resume',id});
 const resumed=x.messages.find(m=>tagOf(m)?.sceneId===id && !tagOf(m)?.boundary);
 assert.equal(resumed.mes,source);
 assert.equal(Object.hasOwn(resumed.extra,'type'),false);
 assert.equal(resumed.extra[BLUEPRINT_COMPAT],undefined);
 assert.equal(x.metadata.variables['网文远景'],'旧场路线');
 assert.equal(x.metadata.variables['时间线数据'],'旧场时间线');
});

test('known chat and attachment recall sources are blocked; disabled modules do not block',()=>{
 assert.equal(issues({vectors:{enabled_chats:true,enabled_files:true}}).length,2);
 assert.equal(issues({memory:{source:'main',memoryFrozen:false}}).length,1);
 assert.equal(issues({memory:{source:'extras',memoryFrozen:false}},[]).length,0);
 assert.equal(issues({memory:{source:'extras',memoryFrozen:false}},['summarize']).length,1);
 assert.equal(issues({disabledExtensions:['vectors'],vectors:{enabled_chats:true}}).length,0);
});

 test('repeated resume and Next reuse the next number without accumulating empty drafts or markers',()=>{
  let x=enable();const id=x.metadata[KEY].activeId;const originalReal=clone(x.messages);
  for(let i=0;i<20;i++){
   x=next(x);assert.equal(x.metadata[KEY].scenes[x.metadata[KEY].activeId].title,'剧场2');
   assert.equal(x.metadata[KEY].order.length,2);assert.equal(x.messages.length,4);
   x=transition(x.metadata,x.messages,{type:'resume',id});
   assert.deepEqual(x.metadata[KEY].order,[id]);assert.equal(x.messages.length,3);
   assert.equal(x.metadata[KEY].lastArchivedId,null);
  }
  assert.deepEqual(x.messages,originalReal);
  assert.equal(x.metadata.dio_empty_draft_recovery,undefined);
  x=next(x);add(x,'真正的新内容');x=next(x);
  assert.equal(x.metadata[KEY].scenes[x.metadata[KEY].activeId].title,'剧场3');
 });
 test('repairs legacy empty drafts, preserves real empty-text messages, names, and failure isolation',()=>{
  let x=next(enable());let state=x.metadata[KEY];const first=state.order[0];
  state.scenes[first].title='保留我的名字';state.scenes[first].customTitle=true;
  const template=clone(state.scenes[state.activeId]);
  for(let i=0;i<6;i++){
   const id='legacy-empty-'+i;state.scenes[id]={...clone(template),id,messageIds:[]};state.order.push(id);
   x.messages.push({mes:'',is_system:true,extra:{[TAG]:{id:'marker-'+i,sceneId:id,boundary:true,originalSystem:true,excludedByScene:true}}});
  }
  state.activeId=state.order.at(-1);reconcile(x.metadata,x.messages);
  assert.equal(state.scenes[state.activeId].title,'剧场8');
  const before=clone(x);x=next(x);state=x.metadata[KEY];
  assert.equal(before.metadata[KEY].order.length,8); // source untouched until save succeeds
  assert.equal(state.order.length,2);assert.equal(state.scenes[state.activeId].title,'剧场2');
  assert.equal(state.scenes[first].title,'保留我的名字');assert.equal(x.messages.length,4);
  x.messages.push({mes:'',is_user:true,is_system:false,extra:{files:[{url:'/attachment.txt'}]}});
  reconcile(x.metadata,x.messages);const attachedScene=state.activeId;x=next(x);
  assert.equal(x.metadata[KEY].scenes[attachedScene].messageCount,1);
  assert.equal(x.messages.find(m=>m.extra?.files?.[0]?.url==='/attachment.txt').mes,'');
  assert.equal(x.metadata[KEY].scenes[x.metadata[KEY].activeId].title,'剧场3');
 });
