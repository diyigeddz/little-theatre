import { tagOf, fullMes } from './core.js?v=040';
// Local display names only. Never rewrite chat text or send a naming request.
function cleanLines(text) {
    const stripped = String(text ?? '')
        .replace(/<(think|thinking|reasoning|analysis|details|script|style|status|statusbar|meow_FM|时间线|网文元素|成就表|成就|thought|cot)(?=[\s>])[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '\n')
        .replace(/<!--[\s\S]*?(?:-->|$)/g, '\n')
        .replace(/<h([1-6])\b[^>]*>(.*?)<\/h\1>/gi, '\n# $2\n');
    const lines = [];
    let fence = '';
    for (const raw of stripped.split(/\r?\n/)) {
        const line = raw.trim();
        const match = /^(?:```|~~~)/.exec(line);
        if (match) {
            if (!fence) fence = match[0];
            else if (match[0] === fence) fence = '';
            continue;
        }
        if (line && !fence && !line.startsWith('>')) lines.push(line);
    }
    return lines;
}

export function usefulTitle(value) {
    const title = String(value || '').replace(/[ \t]+#+$/, '').replace(/^\*{1,2}|\*{1,2}$/g, '')
        .replace(/<[^>]+>/g, '').trim();
    if (!title || /^(?:状态栏?|角色状态|场景信息|时间线|今日总结|摘要|总结|思考过程|正文|标题|任务|规则|要求|注意事项|输出格式|系统提示|小剧场|番外|未命名小剧场|无标题)(?:\s|[：:|·｜]|$)/.test(title)) return '';
    if (/^(?:[\d#\s]+|[a-fA-F\d]{6})$/.test(title)) return '';
    return Array.from(title).slice(0, 64).join('');
}

function heading(text, allowBook = false) {
    let book = '';
    for (const line of cleanLines(text)) {
        const hash = line.match(/^[#＃]{1,6}(?![#＃])\s*(.+)$/u);
        if (hash) {
            const title = usefulTitle(hash[1].replace(/^(?:小剧场|番外|标题)[：:·]\s*/, ''));
            if (title) return title;
        }
        if (allowBook && !book) {
            const match = line.match(/^(?:\*{1,2})?(?:《([^》]{1,60})》|(?:标题|题目)[：:]\s*(.{1,60}))(?:\*{1,2})?$/u);
            if (match) book = usefulTitle(match[1] || match[2]);
        }
    }
    return book;
}

function excerpt(text, limit = 52) {
    for (const line of cleanLines(text)) {
        if (/^([#＃]|---|===|[|｜]|\{\{)/.test(line)) continue;
        const clean = line.replace(/<[^>]*>/g, '').replace(/\*{1,2}/g, '')
            .replace(/^(?:暂停(?:当前)?(?:正文|主线|剧情)+[，。！：、\s]*)?(?:(?:现在|请)?(?:为我)?(?:生成|撰写|写)(?:一[篇个段])?(?:独立于正文的?)?(?:小剧场|番外(?:故事)?)[，。！：、\s]*)?/, '').trim();
        if (!clean) continue;
        const chars = Array.from(clean.slice(0,limit*2+2));
        return chars.length > limit ? chars.slice(0,limit).join('') + '…' : clean;
    }
    return '';
}

// Pass messages in chronological order, scoped to one scene. A folded message
// can be marked is_system by the old extension, so the caller checks membership.
export function sceneTitle(messages, { manual, vault, fallback } = {}) {
    if (manual?.trim()) return manual.trim();
    let assistant = '', firstLine = '', userLine = '';
    // A character greeting before the user's first prompt is not a reply.
    let afterPrompt = !messages.some(m => m.is_user);
    for (const m of messages) {
        if (m.is_user) {
            afterPrompt = true;
            const title = heading(m.mes);
            if (title) return title;
            userLine ||= excerpt(m.mes, 18);
        } else if (afterPrompt) {
            assistant ||= heading(m.mes, true);
            firstLine ||= excerpt(m.mes, 18);
        }
    }
    return usefulTitle(vault) || assistant || firstLine || userLine || fallback || '新场';
}

function timeOf(value) {
    if (typeof value === 'number') return value;
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : 0;
}

export function entry(info, messages, active) {
    const last = messages.at(-1);
    const playable = messages.filter(m => !tagOf(m)?.originalSystem);
    const title = sceneTitle(playable, {
        manual: info.customTitle ? info.title : '',
        vault: info.vaultTitle,
        fallback: info.title,
    });
    return {
        id: info.id, messages, active, title, old: info.title, pinned: !!info.pinned,
        when: Math.max(timeOf(info.updatedAt), timeOf(info.resumedAt), timeOf(info.createdAt), timeOf(last?.send_date)),
        preview: excerpt(last?.mes),
    };
}

// One pass across the full native array, including paginated-out messages.
// A resumed scene can span many disjoint runs in that array.
export function collect(state, chat) {
    const groups = new Map(state.order.map(id => [id, []]));
    for (const m of chat) {
        const tag = tagOf(m);
        if (tag && !tag.boundary) groups.get(tag.sceneId)?.push(m);
    }
    return [...groups].reverse().filter(([,rows])=>rows.length)
        .map(([id, rows])=>entry(state.scenes[id],rows,id===state.activeId))
        .sort((a,b)=>Number(b.active)-Number(a.active) || Number(b.pinned)-Number(a.pinned) || b.when-a.when);
}

export function matchesScene(scene, query) {
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return terms.every(t => [scene.title,scene.old].some(x=>x.toLowerCase().includes(t)) ||
        scene.messages.some(m => fullMes(m).toLowerCase().includes(t)));
}

// Independent reader: no calls to the host chat loader and no changes to the
// generation context while browsing. Only the explicit resume action switches scenes.
export function openDirectory({ list, current, valid, rename, pin, resume, more, report }) {
    const node = (tag, cls, value) => {
        const el = document.createElement(tag);
        el.className = cls;
        if (value != null) el.textContent = value;
        return el;
    };
    const action = (title, click, cls = '') => {
        const b = node('button', cls, title);
        b.type = 'button';
        b.addEventListener('click', () => {
            if (!valid()) return dialog.close();
            Promise.resolve().then(click).catch(report);
        });
        return b;
    };
    document.getElementById('lt-history-dialog')?.close();
    const dialog = node('dialog', 'lt-history');
    dialog.id = 'lt-history-dialog';
    dialog.setAttribute('aria-label', '小剧场往期目录');
    const head = node('div', 'lt-h-head');
    const label = node('strong', '', '往期');
    const back = action('‹ 返回', showList);
    const close = action('关闭', () => dialog.close());
    head.append(back, label, close);
    const search = node('input', 'text_pole');
    search.type = 'search';
    search.placeholder = '搜索剧名或任意一楼的正文';
    search.setAttribute('aria-label', search.placeholder);
    const body = node('div', 'lt-h-body');
    const foot = node('div', 'lt-h-foot');
    dialog.append(head,search,body,foot);
    document.body.append(dialog);
    let timer, lastY = 0, shown = 30;
    let index = list();
    const refresh = () => { if (valid()) index = list(); };
    dialog.addEventListener('close', () => {
        clearTimeout(timer);
        dialog.remove();
    }, { once:true });
    dialog.addEventListener('click', e => {
        if (e.target !== dialog) return;
        const r = dialog.getBoundingClientRect();
        if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) dialog.close();
    });
    function continueScene(g) {
        if (!valid()) return dialog.close();
        return resume(g).then(() => dialog.close());
    }
    function addExtras(item,m) {
        if (m.extra?.reasoning) {
            const details = node('details'); details.append(node('summary', '', '推理内容'), node('div', 'sc-read-text', String(m.extra.reasoning))); item.append(details);
        }
        if (m.swipes?.length > 1) {
            const details = node('details'); details.append(node('summary', '', '其他回复版本'));
            m.swipes.forEach((text, i) => { if (i !== (m.swipe_id || 0)) details.append(node('div', 'sc-read-text sc-variant', text)); }); item.append(details);
        }
        const attachments = [...(m.extra?.media || []), ...(m.extra?.files || []), ...(m.extra?.image ? [{ url: m.extra.image, type: 'image' }] : [])];
        for (const attachment of attachments) {
            const src = attachment.url;
            if (typeof src !== 'string') continue;
            // Text remains readable; links are restricted to web/same-origin media, never javascript: URLs.
            try {
                const url = new URL(src, location.href);
                if (!['http:', 'https:'].includes(url.protocol)) continue;
                const a = node('a', 'sc-attachment', attachment.name || attachment.title || '查看图片 / 附件');
                a.href = url.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; item.append(a);
            } catch { /* Unsupported attachment URLs remain preserved in the underlying chat. */ }
        }
        if (m.extra?.tool_invocations) {
            const details = node('details'); details.append(node('summary', '', '工具数据'), node('div', 'sc-read-text', JSON.stringify(m.extra.tool_invocations, null, 2))); item.append(details);
        }
    }
    function read(g) {
        clearTimeout(timer);
        lastY = body.scrollTop;
        search.hidden = true;
        back.hidden = false;
        label.textContent = g.title;
        body.replaceChildren();
        foot.replaceChildren();
        const rows = g.messages;
        const term = search.value.trim().toLowerCase().split(/\s+/)[0];
        const match = !g.active && term ? rows.findIndex(m => fullMes(m).toLowerCase().includes(term)) : -1;
        let start = match >= 0 ? Math.max(0, match-4) : Math.max(0,rows.length-15);
        let end = Math.min(rows.length,start+15);
        const older = action('加载更早的楼层', () => {
            const h = body.scrollHeight, y = body.scrollTop;
            const from = Math.max(0,start-15);
            older.after(blocks(from,start));
            start = from;
            older.hidden = start === 0;
            body.scrollTop = y + body.scrollHeight - h;
        });
        const newer = action('加载后续楼层', () => {
            const to = Math.min(end+15,rows.length);
            newer.before(blocks(end,to));
            end = to;
            newer.hidden = end === rows.length;
        });
        function blocks(from, to) {
            const frag = document.createDocumentFragment();
            for (let i=from; i<to; i++) {
                const m = rows[i];
                const block = node('section', 'lt-h-msg');
                block.append(node('small','', (i===match?'匹配 · ':'') + (m.name || (m.is_user ? '我' : '角色')) + ' · 第 ' + (i+1) + ' 楼'),
                    node('div','lt-h-text',fullMes(m)));
                addExtras(block,m);
                frag.append(block);
            }
            return frag;
        }
        older.hidden = start === 0;
        newer.hidden = end === rows.length;
        body.append(older,blocks(start,end),newer);
        if (match>=0) body.querySelectorAll('.lt-h-msg')[match-start]?.scrollIntoView?.({block:'start'});
        else body.scrollTop = body.scrollHeight;
        foot.replaceChildren(action('改名', async () => {
            if (await rename(g) && dialog.open && valid()) {
                refresh();
                label.textContent = index.find(x=>x.id===g.id)?.title || g.title;
            }
        }));
        if (!g.active) foot.append(action('继续此场', () => continueScene(g)));
        else foot.append(action('回到聊天', () => dialog.close()));
    }
    function showList() {
        if (!valid()) return dialog.close();
        search.hidden = false;
        back.hidden = true;
        const all = index;
        const past = all.filter(g=>!g.active);
        const hits = past.filter(g=>matchesScene(g, search.value));
        label.textContent = '往期 · ' + hits.length + ' 场';
        body.replaceChildren();
        if (!hits.length) body.append(node('div','lt-h-empty',past.length ? '没有匹配的场次' : '还没有收起的小剧场'));
        for (const g of hits.slice(0,shown)) {
            const row = node('section','lt-h-row');
            const star = action(g.pinned?'★':'☆', async () => {
                const y = body.scrollTop;
                if(await pin(g) && dialog.open) { refresh(); lastY = g.pinned ? y : 0; showList(); }
            }, 'lt-h-star');
            star.setAttribute('aria-label', (g.pinned?'取消置顶 ':'收藏置顶 ') + g.title);
            star.setAttribute('aria-pressed',String(g.pinned));
            let longPressed = false;
            const title = action('', () => {
                if (!longPressed) read(g);
                longPressed = false;
            }, 'lt-h-entry');
            const meta = (g.when ? new Date(g.when).toLocaleDateString('zh-CN') + ' · ' : '') + g.messages.length + ' 楼';
            title.append(node('strong','',g.title),node('small','',meta),node('span','',g.preview));
            let hold;
            title.addEventListener('pointerdown', e => {
                if (e.button !== 0) return;
                clearTimeout(hold);
                longPressed = false;
                hold = setTimeout(async () => {
                    if (!dialog.open || !title.isConnected || !valid()) return;
                    longPressed = true;
                    lastY = body.scrollTop;
                    try { if (await rename(g) && dialog.open) { refresh(); showList(); } } catch (error) { report(error); }
                }, 600);
            });
            for (const type of ['pointerup','pointerleave','pointercancel','lostpointercapture']) {
                title.addEventListener(type,()=>clearTimeout(hold));
            }
            title.addEventListener('contextmenu', e=>e.preventDefault());
            row.append(star,title,action('继续',()=>continueScene(g)));
            body.append(row);
        }
        if (hits.length>shown) body.append(action('再显示 30 场',()=>{ lastY=body.scrollTop; shown+=30; showList(); }));
        const active = all.find(g=>g.active && g.messages.length);
        foot.replaceChildren();
        foot.append(action('其他操作',more));
        if (active) foot.append(action('查看本场全部 ' + active.messages.length + ' 楼',()=>read(active)));
        body.scrollTop=lastY;
    }
    search.addEventListener('input', () => {
        clearTimeout(timer);
        lastY=0;
        shown=30;
        timer=setTimeout(showList,140);
    });
    dialog.showModal();
    showList();
    if (current) {
        const g = index.find(g=>g.active);
        if (g) read(g);
    } else close.focus({preventScroll:true});
    return dialog;
}
