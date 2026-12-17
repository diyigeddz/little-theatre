import * as tavern from '../../../../script.js';
import * as extensions from '../../../extensions.js';
import { KEY, TAG, LEGACY, clone, stateOf, tagOf, members, fullMes, reconcile, transition, filterPromptCopy, issues, exportChat } from './core.js?v=040';
import { openDirectory, entry, collect, usefulTitle } from './directory.js?v=040';

const context = () => SillyTavern.getContext();
const types = () => context().eventTypes || context().event_types;
const chatKey = () => `${context().characters[context().characterId]?.avatar || ''}/${context().chatId || ''}`;
const notify = (text, level = 'info') => globalThis.toastr?.[level](text, '小剧场');
let busy = false, initialized = false, rendering = false, observer, renderTimer, saveTimer, unsafeTail = false;
let toolbar, drawer, drawerKey = '', currentKey = '';
const e = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
};
function button(text, action, cls = '') {
    const b = e('button', `sc-button ${cls}`, text); b.type = 'button';
    b.addEventListener('click', () => Promise.resolve().then(action).catch(error => {
        console.error('[Scene Container]', error); notify(error.message || String(error), 'error');
    }));
    return b;
}
function usable() {
    const c = context();
    if (c.groupId || c.characterId === undefined || !c.characters[c.characterId] || !c.chatId) throw Error('请先打开单角色聊天。');
    for (const key of ['saveChat', 'clearChat', 'printMessages', 'updateChatMetadata', 'getRequestHeaders']) if (typeof c[key] !== 'function') throw Error(`酒馆缺少 ${key} 接口；本版按 1.19.0 源码开发。`);
    return c;
}
function idle() {
    if (busy || paging || tavern.isGenerating?.() || tavern.is_send_press || (context().streamingProcessor && !context().streamingProcessor.isFinished)) throw Error('等这条回复结束，再收起或继续小剧场。');
    if (document.querySelector('#chat .edit_textarea')) throw Error('先保存或取消正在编辑的消息。');
    const swipe = context().swipe?.state?.();
    if (swipe && swipe !== 'none') throw Error('先完成当前回复的切换。');
}
function isolationCheck() {
    const problems = issues(context().extensionSettings, extensions.modules);
    if (problems.length) throw Error(problems.join('\n'));
}
function silenceSummary() {
    const c = context();
    if (stateOf(c.chatMetadata)) {
        // Freeze alone does not prevent Summarize from re-inserting old message.extra.memory on chat change.
        c.setExtensionPrompt?.('1_memory', '', 0, 0, false);
    }
}
function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        if (!busy && stateOf(context().chatMetadata) && !tavern.isGenerating?.()) context().saveChat();
    }, 400);
}
function heal(save = true) {
    if (busy || context().groupId) return;
    const c = context();
    try {
        const changed = reconcile(c.chatMetadata, c.chat);
        silenceSummary();
        if (changed && save) scheduleSave();
        requestRender();
    } catch (error) { notify(error.message, 'error'); }
}
function downloadBackup() {
    const c = usable();
    const url = URL.createObjectURL(new Blob([exportChat(c.chatMetadata, c.chat)], { type: 'application/json;charset=utf-8' }));
    const a = e('a'); a.href = url; a.download = `scene-container-${new Date().toISOString().replaceAll(':', '-')}.jsonl`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function modal(title) {
    const d = e('dialog', 'sc-dialog');
    const header = e('header', 'sc-dialog-header'); header.append(e('h2', '', title), button('关闭', () => d.close(), 'sc-subtle')); d.append(header);
    d.addEventListener('close', () => d.remove()); d.addEventListener('cancel', ev => { if (busy) ev.preventDefault(); });
    document.body.append(d); return d;
}
async function post(url, data) {
    const response = await fetch(url, { method: 'POST', headers: context().getRequestHeaders(), body: JSON.stringify(data), cache: 'no-store', signal: AbortSignal.timeout(20000) });
    if (!response.ok) { const error = Error(`保存未完成（HTTP ${response.status}），当前记录没有被替换。`); error.rejected = true; throw error; }
    return response.json();
}
async function commit(action) {
    const c = usable(); idle();
    if (!['disable', 'rename', 'pin'].includes(action.type)) isolationCheck();
    const identity = chatKey();
    if (action.type === 'migrate' || action.type === 'disable') downloadBackup();
    busy = true; clearTimeout(saveTimer);
    const shield = e('dialog', 'sc-saving'); shield.setAttribute('aria-label', '正在保存小剧场');
    shield.append(e('p', '', '正在保存…')); shield.addEventListener('cancel', ev => ev.preventDefault()); document.body.append(shield); shield.showModal();
    let persisted = false;
    try {
        await c.saveChat();
        if (identity !== chatKey()) throw Error('聊天已经切换，本次操作取消。');
        tavern.cancelDebouncedChatSave?.(); extensions.cancelDebouncedMetadataSave?.();
        const live = context();
        const draft = transition(live.chatMetadata, live.chat, action);
        const character = live.characters[live.characterId];
        const address = { ch_name: character.name, avatar_url: character.avatar, file_name: live.chatId };
        const data = { ...address, force: false, chat: [{ user_name: 'unused', character_name: 'unused', chat_metadata: draft.metadata }, ...draft.messages] };
        if (new Blob([JSON.stringify(data)]).size > 40 * 1024 * 1024) throw Error('本版支持 40 MB 以内的聊天；请先导出备份。');
        try {
            const result = await post('/api/chats/save', data);
            if (result.ok !== true) throw Error('服务器没有确认保存。');
        } catch (error) {
            if (error.rejected) throw error;
            const saved = await post('/api/chats/get', address).catch(() => null);
            const matched = saved && (action.type === 'disable'
                ? JSON.stringify(saved) === JSON.stringify(data.chat)
                : saved[0]?.chat_metadata?.[KEY]?.revision === draft.metadata[KEY]?.revision);
            if (!matched) {
                // Unknown save result: prevent further edits until the user reloads the authoritative file.
                if (!saved) {
                    shield.dataset.locked = 'true';
                    shield.replaceChildren(e('p', '', '连接中断，无法确认保存结果。请导出当前内容，再刷新。'), button('导出当前内容', downloadBackup), button('刷新', () => location.reload()));
                }
                throw error;
            }
        }
        persisted = true;
        if (identity !== chatKey()) { notify('原聊天已保存；页面已切到别处，没有改动当前聊天。'); return; }
        if (action.type === 'rename' || action.type === 'pin') {
            live.updateChatMetadata(draft.metadata, true);
            renderToolbar();
            return;
        }
        // Replace array contents without spread (large chats can exceed the function argument limit).
        live.chat.length = 0; for (const message of draft.messages) live.chat.push(message);
        live.updateChatMetadata(draft.metadata, true);
        hint = null;
        await live.clearChat(); await context().printMessages();
        await context().eventSource.emit(types().CHAT_CHANGED, context().chatId);
        silenceSummary();
        renderAll();
        if (['next', 'greeting', 'resume', 'enable', 'migrate'].includes(action.type)) {
            context().scrollChatToBottom?.(); document.querySelector('#send_textarea')?.focus();
        }
    } catch (error) {
        if (persisted) notify('内容已保存，但页面刷新遇到问题。请刷新酒馆页面。', 'warning');
        throw error;
    } finally {
        if (shield.dataset.locked !== 'true') { busy = false; shield.close(); shield.remove(); }
    }
}
function requestRender() {
    clearTimeout(renderTimer); renderTimer = setTimeout(renderAll, 30);
}

// Load enough native floors to reach earlier turns of this scene. Never walk
// through thousands of unrelated messages to bridge a long gap on a phone.
let paging = false, lastAuto = '';
function earlier(c, state, first) {
    const indices = [];
    if (!state?.activeId || first <= 0) return indices;
    for (let i=first-1; i>=0 && indices.length<5; i--) {
        const tag = tagOf(c.chat[i]);
        if (tag && !tag.boundary && tag.sceneId === state.activeId) indices.push(i);
    }
    return indices;
}
async function loadPrevious(auto = false) {
    if (paging || busy || tavern.isGenerating?.() || tavern.is_send_press) return;
    const root = document.querySelector('#chat');
    const c = context(), state = stateOf(c.chatMetadata);
    if (!state || c.groupId || !root) return;
    const first = Number(root.querySelector(':scope > .mes[mesid]')?.getAttribute('mesid'));
    const ids = earlier(c,state,first);
    if (!ids.length) return;
    if (first - ids[0] > 80 || typeof tavern.showMoreMessages !== 'function') {
        if (!auto) openHistory(true);
        return;
    }
    const identity = chatKey(), active = state.activeId;
    const anchor = root.querySelector(':scope > .mes:not(.sc-archived-node):not(.sc-boundary-node)');
    const y = anchor?.getBoundingClientRect().top;
    paging = true;
    try {
        await tavern.showMoreMessages(Math.min(80, first - ids.at(-1)));
        if (identity !== chatKey() || active !== stateOf(context().chatMetadata)?.activeId) return;
        renderAll();
        if (anchor?.isConnected) root.scrollTop += anchor.getBoundingClientRect().top - y;
        else context().scrollChatToBottom?.();
    } catch (error) {
        notify('加载早先楼层失败，可以点本场标题回看全文。','warning');
    } finally { paging = false; }
}
function renderAll() {
    if (rendering) return;
    rendering = true; observer?.disconnect();
    try {
        const c = context(); const root = document.querySelector('#chat');
        renderToolbar(); if (!root) return;
        const state = !c.groupId && stateOf(c.chatMetadata);
        root.classList.toggle('sc-managed-chat', !!state);
        root.querySelectorAll(':scope > .sc-empty, :scope > .sc-load-earlier').forEach(n => n.remove());
        const nodes = root.querySelectorAll(':scope > .mes[mesid]');
        let visible = 0;
        for (const node of nodes) {
            const message = c.chat[Number(node.getAttribute('mesid'))];
            const tag = state && tagOf(message);
            node.classList.toggle('sc-boundary-node', !!tag?.boundary);
            node.classList.toggle('sc-archived-node', !!tag && !tag.boundary && tag.sceneId !== state.activeId);
            if (tag) node.setAttribute('is_system', String(!!message.is_system));
            if (tag && !tag.boundary && tag.sceneId === state.activeId) visible++;
        }
        if (!state) return;
        if (!state.activeId || !state.scenes[state.activeId]?.messageCount) {
            root.append(e('div', 'sc-empty', '直接输入新情境，开始下一场。'));
            return;
        }
        const first = Number(nodes[0]?.getAttribute('mesid'));
        const ids = earlier(c,state,first);
        if (ids.length) {
            const near = first - ids[0] <= 80 && typeof tavern.showMoreMessages === 'function';
            const load = button(near ? '加载本场更早消息' : '查看本场早先楼层',
                () => loadPrevious(false), 'sc-load-earlier');
            nodes[0].before(load);
            const identity = chatKey() + ':' + state.activeId + ':' + first;
            if (near && !visible && !paging && lastAuto !== identity) {
                lastAuto = identity;
                setTimeout(() => {
                    if (load.isConnected && lastAuto === identity) void loadPrevious(true);
                }, 0);
            }
        } else if (!visible) {
            root.append(button('查看本场全部楼层',()=>openHistory(true),'sc-load-earlier'));
        }
    } catch (error) { console.error('[Little Theatre render]', error.message); }
    finally {
        rendering = false;
        const root = document.querySelector('#chat'); if (root && observer) observer.observe(root, { childList: true });
    }
}
function renderToolbar() {
    const host = document.querySelector('#send_form'); if (!host) return;
    const c = context();
    if (!toolbar) { toolbar = e('div', 'sc-toolbar'); toolbar.id = 'scene-container-toolbar'; host.before(toolbar); }
    toolbar.hidden = !!c.groupId || c.characterId === undefined;
    toolbar.replaceChildren();
    const state = stateOf(c.chatMetadata);
    toolbar.classList.toggle('sc-compact', Boolean(state));
    if (!state) {
        toolbar.append(button(c.chatMetadata[LEGACY] ? '转换旧版小剧场' : '开启小剧场', async () => {
            await commit({ type: c.chatMetadata[LEGACY] ? 'migrate' : 'enable' });
            notify('已开启。聊完点「下一场」，旧内容会收进往期。');
        }, 'sc-primary'), e('span', 'sc-toolbar-hint', '同一聊天，一直往下玩'));
        return;
    }
    const next = button('下一场', () => commit({ type: 'next' }), 'sc-primary');
    next.title = '收起当前场，直接在下面开始新场';
    next.setAttribute('aria-label', '下一场，收起当前场并开始新场');
    const scene = state.scenes[state.activeId];
    const count = state.order.filter(id => id !== state.activeId && state.scenes[id]?.messageCount).length;
    const history = button('往期 ', () => openHistory(false), 'sc-history-bar');
    history.append(e('span', 'sc-count', String(count)));
    history.setAttribute('aria-label', '查看往期，共 ' + count + ' 场');
    history.setAttribute('aria-haspopup', 'dialog');
    toolbar.append(next, history);
    if (scene?.messageCount) {
        const g = entry(scene, members(c.chat, scene.id), true);
        const current = button(g.title, () => openHistory(true), 'sc-current');
        current.title = '回看本场全部 ' + g.messages.length + ' 楼';
        current.setAttribute('aria-label',current.title + ' · ' + g.title);
        toolbar.append(current);
    }
}
function rename(g) {
    const identity = chatKey();
    const d = modal('给这场改个名字');
    const input = e('input'); input.value = g.title; input.maxLength = 80;
    input.setAttribute('aria-label', '小剧场名字');
    let saved = false;
    d.append(input, e('p', 'sc-muted', '清空后保存可恢复自动标题。'), button('保存', async () => {
        if (identity !== chatKey()) throw Error('聊天已切换。');
        await commit({ type:'rename', id:g.id, title:input.value });
        saved = true;
        d.close();
    }));
    d.showModal();
    return new Promise(resolve=>d.addEventListener('close',()=>resolve(saved),{once:true}));
}
function openHistory(current = false) {
    usable(); if (drawer?.open) return;
    const identity = drawerKey = chatKey();
    const valid = () => identity === chatKey() && !!stateOf(context().chatMetadata);
    drawer = openDirectory({
        current, valid, rename,
        list: () => collect(stateOf(context().chatMetadata), context().chat),
        resume: g => commit({type:'resume',id:g.id}),
        pin: async g => {
            await commit({type:'pin',id:g.id,pinned:!g.pinned});
            return valid();
        },
        more: otherActions,
        report: error => notify(error.message || String(error),'error'),
    });
}
function otherActions() {
    const identity = chatKey(), state = stateOf(context().chatMetadata);
    const box = modal('其他操作');
    const more = e('div', 'sc-more');
    const run = async action => {
        if (identity !== chatKey()) throw Error('聊天已切换。');
        await commit(action); box.close(); drawer?.close();
    };
    more.append(button('只收场，暂时不玩', () => run({type:'archive'})), button('导出整份聊天备份', downloadBackup));
    if (state.lastArchivedId && state.lastArchivedId !== state.activeId && state.scenes[state.lastArchivedId]?.messageCount > 0)
        more.append(button('恢复上一场', () => run({type:'resume',id:state.lastArchivedId})));
    more.append(e('p','sc-muted','新场会清空局部变量与作者注释，继续旧场会恢复它们。'));
    more.append(button('恢复为普通聊天…', () => {
        const d = modal('恢复为普通聊天');
        d.append(e('p', '', '会先下载备份，然后取消分组并还原隐藏状态。旧剧情将重新参与普通聊天。'),
            button('导出备份并恢复', async () => { await run({type:'disable'}); d.close(); }));
        d.showModal();
    }, 'sc-subtle'));
    box.append(more); box.showModal();
}

// One-use local bridge. An edited or abandoned prompt cannot rename a different scene.
let hint;
function acceptHint(event) {
    const text = event.target?.value?.trim();
    const title = usefulTitle(event.detail?.title);
    const active = stateOf(context().chatMetadata)?.activeId;
    hint = title && text && event.target?.id === 'send_textarea' && stateOf(context().chatMetadata)
        ? { key: chatKey(), active, text, title, at: Date.now() } : null;
}
function applyHint(index) {
    const h = hint; hint = null;
    if (!h || busy || h.key !== chatKey() || Date.now()-h.at > 900000) return;
    const c = context(), state = stateOf(c.chatMetadata);
    const m = c.chat[index], id = tagOf(m)?.sceneId;
    if (!m?.is_user || !state || !id || id !== state.activeId || (h.active && h.active !== id)) return;
    if (m.mes?.trim() !== h.text || members(c.chat,id).find(x=>x.is_user) !== m) return;
    state.scenes[id].vaultTitle = h.title;
    scheduleSave(); requestRender();
}
// The normal exclusion flag is persisted at archive time. This only checks/filters the prompt copy.
globalThis.littleTheatreGuard = async (prompt, _size, abort, type) => {
    try {
        if (busy) throw Error('正在保存小剧场，请稍候。');
        const c = context(); const state = stateOf(c.chatMetadata);
        if (!state || c.groupId) return;
        reconcile(c.chatMetadata, c.chat); silenceSummary();
        if (unsafeTail && ['regenerate', 'continue', 'swipe'].includes(type)) throw Error('当前末尾是新场分隔位置，请先发送这一场的新消息，再重新生成或续写。');
        if (!state.activeId || !members(c.chat, state.activeId).length) throw Error('这一场还没有内容，先在输入框写一句新情境吧。');
        isolationCheck();
        filterPromptCopy(prompt, c.chat, state);
    } catch (error) { abort(true); notify(error.message, 'warning'); }
    finally { unsafeTail = false; requestRender(); }
};
function mountSettings(settings) {
    const box = e('div', 'sc-settings extension_container');
    const drawer = e('div', 'inline-drawer');
    const header = e('div', 'inline-drawer-toggle inline-drawer-header');
    header.setAttribute('role', 'button');
    header.tabIndex = 0;
    header.setAttribute('aria-controls', 'sc-settings-body');
    const icon = e('div', 'inline-drawer-icon fa-solid fa-circle-chevron-down down');
    icon.setAttribute('aria-hidden', 'true');
    header.append(e('b', '', '小剧场 · 原位折叠'), icon);
    const body = e('div', 'inline-drawer-content');
    body.id = 'sc-settings-body';
    body.append(e('p', 'sc-muted', 'v0.4.3 · 点往期查找旧场，点本场标题回看全部楼层。长按往期标题可改名。'),
        button('导出聊天备份', downloadBackup));

    function setOpen(open) {
        header.setAttribute('aria-expanded', String(open));
        body.hidden = !open;
        body.style.display = open ? 'block' : 'none';
        icon.className = 'inline-drawer-icon fa-solid fa-circle-chevron-' + (open ? 'up up' : 'down down');
    }
    // Keep the native theme classes without triggering a second delegated toggle.
    header.addEventListener('click', event => {
        event.stopImmediatePropagation();
        setOpen(body.hidden);
    });
    header.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) setOpen(body.hidden);
    });
    setOpen(false);
    drawer.append(header, body);
    box.append(drawer);
    settings.append(box);
}

function init() {
    if (initialized) return; initialized = true;
    const c = context(), events = types();
    observer = new MutationObserver(requestRender);
    const onChat = () => {
        lastAuto = '';
        if (currentKey !== chatKey()) { hint = null; currentKey = chatKey(); }
        if (drawer?.open && drawerKey !== chatKey()) drawer.close();
        heal(); renderAll();
    };
    document.addEventListener('theatre-vault:inserted', acceptHint);
    const chatRoot = document.querySelector('#chat');
    let armed = true;
    chatRoot?.addEventListener('scroll', () => {
        if (chatRoot.scrollTop > 72) armed = true;
        if (armed && chatRoot.scrollTop <= 12 && chatRoot.querySelector(':scope > .sc-load-earlier')) {
            armed = false;
            void loadPrevious(true);
        }
    }, {passive:true});
    c.eventSource.on(events.CHAT_CHANGED, onChat);
    for (const key of ['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED', 'MESSAGE_SWIPE_DELETED', 'MESSAGE_UPDATED', 'MESSAGE_FILE_EMBEDDED', 'GENERATION_ENDED', 'GENERATION_STOPPED']) {
        if (events[key]) c.eventSource.on(events[key], index => {
            heal();
            if (key === 'MESSAGE_SENT') applyHint(index);
        });
    }
    for (const key of ['USER_MESSAGE_RENDERED', 'CHARACTER_MESSAGE_RENDERED', 'MORE_MESSAGES_LOADED']) if (events[key]) c.eventSource.on(events[key], () => { heal(); requestRender(); });
    if (events.GENERATION_STARTED) c.eventSource.on(events.GENERATION_STARTED, (type, _options, dryRun) => {
        if (dryRun || busy) return;
        heal();
        unsafeTail = !!stateOf(context().chatMetadata) && !!tagOf(context().chat.at(-1))?.boundary && ['regenerate', 'continue', 'swipe'].includes(type);
    });
    if (events.GENERATION_AFTER_COMMANDS) c.eventSource.on(events.GENERATION_AFTER_COMMANDS, () => heal(false));
    // Prevent native UI regeneration from operating on a hidden scene-boundary marker.
    document.addEventListener('click', ev => {
        if (!stateOf(context().chatMetadata) || !tagOf(context().chat.at(-1))?.boundary) return;
        if (ev.target.closest('#option_regenerate,#option_continue,#mes_continue')) {
            ev.preventDefault(); ev.stopImmediatePropagation(); notify('先发送这一场的新消息，再重新生成或续写。');
        }
    }, true);
    document.addEventListener('keydown', ev => { if (busy && !ev.target.closest('.sc-saving')) { ev.preventDefault(); ev.stopImmediatePropagation(); } }, true);
    const settings = document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings');
    if (settings) mountSettings(settings);
    onChat();
}
const ready = types().APP_READY || types().APP_INITIALIZED;
if (ready) context().eventSource.on(ready, init); else globalThis.jQuery(init);
