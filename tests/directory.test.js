import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY, transition, reconcile } from '../core.js';
import { collect, matchesScene, sceneTitle } from '../directory.js';

const u = mes => ({is_user:true,mes});
const a = mes => ({is_user:false,mes});
test('manual, user, vault and reply priority and local fallbacks', () => {
    const cases = [
        [[a('# 开场白'),u('一起看星星'),a('# 海边')],{},'海边'],
        [[u('# 纸船'),a('# 水')],{},'纸船'],
        [[u('暂停正文\n #纸船'),a('# 海')],{},'纸船'],
        [[a('# 夜晚'),u('### 星空 ###')],{},'星空'],
        [[u('开始'),a('<think>\n# 对话\n</think>\n## 雨夜')],{},'雨夜'],
        [[u('开始'),a('普通对白\n# 状态栏')],{},'普通对白'],
        [[u('测试'),a('《风声》')],{},'风声'],
        [[u('＃海风'),a('# 标题')],{manual:'手动'},'手动'],
        [[u('测试'),a('# 晚安')],{vault:'微风'},'微风'],
        [[u('测试'),a('# 晚安')],{vault:'未命名小剧场'},'晚安'],
        [[u('测试'),a('~~~\n# 错误\n~~~\n# 正确')],{},'正确'],
        [[u('今晚看月亮。')],{},'今晚看月亮。'],
        [[a('<details>\n# 身份\n</details>\n<h2>明天</h2>')],{},'明天'],
        [[],{fallback:'剧场8'},'剧场8'],
        [[u('# 街道'),a('测试')],{vault:'车站'},'街道'],
        [[u('普通文字 #不算标题'),a('# 电影')],{},'电影'],
    ];
    for (const [rows,opts,expected] of cases) assert.equal(sceneTitle(rows,opts),expected);
});

test('full history groups disjoint runs, excludes fences and never changes isolation', () => {
    let x=transition({},[u('# 车站'),a('等车')],{type:'enable'});
    const move=(type,params={})=>{ x=transition(x.metadata,x.messages,{type,...params}); };
    const list=()=>collect(x.metadata[KEY],x.messages);
    const id=x.metadata[KEY].activeId;
    move('next');
    x.messages.push(u('新的开头'),a('## 河边\n柳树'));
    reconcile(x.metadata,x.messages);
    move('resume',{id});
    x.messages.push(a('回到了车站'));
    reconcile(x.metadata,x.messages);
    move('next');
    const before=JSON.stringify(x);
    const group=list().find(g=>g.id===id);
    assert.equal(list().length,2);
    assert.equal(group.messages.length,3);
    assert.ok(matchesScene(group,'等车 回到了'));
    assert.equal(group.title,'车站');
    assert.equal(group.preview,'回到了车站');
    assert.equal(JSON.stringify(x),before);
    const other=list().find(g=>g.id!==id);
    assert.equal(other.title,'河边');
    move('pin',{id:other.id,pinned:true});
    assert.equal(list()[0].id,other.id);
    move('rename',{id:other.id,title:'自定义'});
    assert.equal(list()[0].title,'自定义');
    move('rename',{id:other.id,title:''});
    assert.equal(list()[0].title,'河边');
    assert.deepEqual(x.messages,JSON.parse(before).messages);
});
