/** Soft archive: original messages stay in the native chat array, in their original order. */
export const KEY = 'dio_scene_container_v2';
export const TAG = 'dio_scene';
export const LEGACY = 'dio_little_theatre_v1';
export const BLUEPRINT_COMPAT = 'dio_scene_blueprint_v1';
const BLUEPRINT_ARCHIVED_TYPE = 'dio_scene_archived';
export const clone = x => JSON.parse(JSON.stringify(x));
export const uuid = () => crypto.randomUUID();
const time = () => new Date().toISOString();
const localKeys = ['note_prompt', 'note_interval', 'note_depth', 'note_position', 'note_role', 'variables'];
export function stateOf(metadata) {
    const state = metadata?.[KEY];
    if (state && (state.version !== 2 || !Array.isArray(state.order) || !state.scenes)) throw Error('小剧场数据版本不匹配，请先导出聊天备份。');
    return state || null;
}
export const tagOf = message => message?.extra?.[TAG];
export const real = message => !tagOf(message)?.boundary;
export const members = (messages, sceneId) => messages.filter(m => tagOf(m)?.sceneId === sceneId && real(m));
const BLUEPRINT_BLOCK_RE = /<(meow_FM|时间线|网文元素|成就表|成就)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
function stripBlueprintBlocks(value) {
    const source = String(value ?? '');
    const blocks = [];
    let clean = '', cursor = 0;
    for (const hit of source.matchAll(BLUEPRINT_BLOCK_RE)) {
        clean += source.slice(cursor, hit.index);
        blocks.push({ at: clean.length, text: hit[0] });
        cursor = hit.index + hit[0].length;
    }
    clean += source.slice(cursor);
    return { clean, blocks };
}
function restoreBlueprintBlocks(value, blocks = []) {
    const clean = String(value ?? '');
    let out = '', cursor = 0;
    for (const block of blocks) {
        const at = Math.max(cursor, Math.min(clean.length, Number(block?.at) || 0));
        out += clean.slice(cursor, at) + String(block?.text || '');
        cursor = at;
    }
    return out + clean.slice(cursor);
}
function sealBlueprint(message) {
    if (!message || !tagOf(message)) return false;
    message.extra ||= {};
    if (message.extra[BLUEPRINT_COMPAT]) return false;
    const { clean, blocks } = stripBlueprintBlocks(message.mes);
    const hadType = Object.hasOwn(message.extra, 'type');
    const typeValue = hadType ? clone(message.extra.type) : null;
    const injectType = !message.extra.type;
    if (blocks.length) message.mes = clean;
    if (injectType) message.extra.type = BLUEPRINT_ARCHIVED_TYPE;
    if (!blocks.length && !injectType) return false;
    message.extra[BLUEPRINT_COMPAT] = { version: 1, blocks, injectType, hadType, typeValue };
    return true;
}
function unsealBlueprint(message) {
    const box = message?.extra?.[BLUEPRINT_COMPAT];
    if (!box) return false;
    if (Array.isArray(box.blocks) && box.blocks.length) message.mes = restoreBlueprintBlocks(message.mes, box.blocks);
    if (box.injectType) {
        if (box.hadType) message.extra.type = clone(box.typeValue);
        else delete message.extra.type;
    }
    delete message.extra[BLUEPRINT_COMPAT];
    return true;
}
export function fullMes(message) {
    const box = message?.extra?.[BLUEPRINT_COMPAT];
    return box?.blocks?.length ? restoreBlueprintBlocks(message.mes, box.blocks) : String(message?.mes ?? '');
}
function localState(metadata) {
    const result = {};
    for (const key of localKeys) if (Object.hasOwn(metadata, key)) result[key] = clone(metadata[key]);
    return result;
}
function applyLocal(metadata, value = {}) {
    for (const key of localKeys) delete metadata[key];
    Object.assign(metadata, { note_prompt: '', variables: {} }, clone(value));
    // Timed effects carry chat-relative counters. Reset on a scene switch rather than revive stale counters.
    metadata.timedWorldInfo = {};
}
function createScene(state) {
    const scene = { id: uuid(), title: `剧场${state.order.length + 1}`, customTitle: false, createdAt: time(), status: 'active', messageIds: [], local: {} };
    state.order.push(scene.id); state.scenes[scene.id] = scene; state.activeId = scene.id;
    return scene;
}
function tagMessage(message, sceneId, boundary = false) {
    message.extra ||= {};
    message.extra[TAG] = { id: uuid(), sceneId, originalSystem: !!message.is_system, excludedByScene: false, boundary };
    syncSwipes(message);
}
function syncSwipes(message) {
    const tag = tagOf(message);
    if (!tag || !Array.isArray(message.swipe_info)) return;
    for (const info of message.swipe_info) {
        if (!info || typeof info !== 'object') continue;
        info.extra ||= {};
        info.extra[TAG] = clone(tag);
    }
}
function fence(state, messages) {
    const targetId = state.activeId || state.lastArchivedId;
    if (!targetId) return;
    const tail = tagOf(messages.at(-1));
    if (state.activeId ? tail?.sceneId === state.activeId : tail?.boundary) return;
    const marker = { name: '小剧场', is_user: false, is_system: true, mes: '', send_date: time(), extra: {} };
    tagMessage(marker, targetId, true);
    messages.push(marker);
}
/** Repairs ownership after normal send/edit/swipe/delete. Uses UUIDs, never floor ranges. */
export function reconcile(metadata, messages) {
    const state = stateOf(metadata); if (!state) return false;
    let changed = false;
    const seen = new Set();
    const membership = Object.fromEntries(state.order.map(id => [id, []]));
    const counts = new Map();
    for (const message of messages) {
        let tag = tagOf(message);
        if (!tag) {
            const saved = message.swipe_info?.find(x => x?.extra?.[TAG])?.extra?.[TAG];
            if (saved) { message.extra ||= {}; message.extra[TAG] = clone(saved); tag = tagOf(message); changed = true; }
        }
        if (!tag || !state.scenes[tag.sceneId] || !tag.id || seen.has(tag.id)) {
            if (!state.activeId) { createScene(state); changed = true; }
            if (tag?.excludedByScene) message.is_system = !!tag.originalSystem;
            if (unsealBlueprint(message)) changed = true;
            tagMessage(message, state.activeId); tag = tagOf(message); changed = true;
        }
        seen.add(tag.id);
        (membership[tag.sceneId] ||= []).push(tag.id);
        if (!tag.boundary) {
            counts.set(tag.sceneId, (counts.get(tag.sceneId) || 0) + 1);
        }
        const exclude = tag.boundary || tag.sceneId !== state.activeId;
        if (exclude) {
            if (!tag.excludedByScene) { tag.originalSystem = !!message.is_system; tag.excludedByScene = true; changed = true; }
            if (message.is_system !== true) { message.is_system = true; changed = true; }
            if (sealBlueprint(message)) changed = true;
        } else if (tag.excludedByScene) {
            message.is_system = tag.originalSystem; tag.excludedByScene = false; changed = true;
            if (unsealBlueprint(message)) changed = true;
        } else {
            if (unsealBlueprint(message)) changed = true;
            if (tag.originalSystem !== !!message.is_system) { tag.originalSystem = !!message.is_system; changed = true; }
        }
        syncSwipes(message);
    }
    for (const [index, id] of state.order.entries()) {
        const scene = state.scenes[id];
        const list = membership[id] || [];
        if (JSON.stringify(scene.messageIds) !== JSON.stringify(list)) { scene.messageIds = list; changed = true; }
        scene.status = id === state.activeId ? 'active' : 'archived';
        if (scene.messageCount !== (counts.get(id) || 0)) { scene.messageCount = counts.get(id) || 0; changed = true; }
        if (!scene.customTitle) {
            const title = `剧场${index + 1}`;
            if (title !== scene.title) { scene.title = title; changed = true; }
        }
    }
    const before = messages.length;
    fence(state, messages);
    if (before !== messages.length) {
        state.scenes[tagOf(messages.at(-1)).sceneId].messageIds.push(tagOf(messages.at(-1)).id); changed = true;
    }
    return changed;
}
function archiveCurrent(state, metadata) {
    const current = state.scenes[state.activeId];
    if (!current) return;
    current.local = localState(metadata);
    current.status = 'archived'; current.updatedAt = time();
    state.lastArchivedId = current.id; state.activeId = null;
}
/** Only runs on a transaction copy, never on the live chat during generation/rendering.
 * Drop abandoned drafts, retaining any real message (even an empty text message with attachments).
 * Keep the one current draft so repeated Next clicks remain a no-op.
 */
function discardEmptyDrafts(metadata, messages) {
    const state = stateOf(metadata);
    const occupied = new Set(messages.filter(real).map(m => tagOf(m)?.sceneId));
    const removed = new Set(state.order.filter(id => id !== state.activeId && !occupied.has(id)));
    if (!removed.size) return;
    // Preserve discarded draft settings/names for recovery; these are never injected into prompts.
    for (const id of removed) {
        const scene = state.scenes[id];
        const hasSettings = Object.entries(scene.local || {}).some(([key, value]) =>
            key === 'variables' ? Object.keys(value || {}).length > 0 : value !== '' && value !== undefined);
        if (scene.customTitle || hasSettings) {
            metadata.dio_empty_draft_recovery ||= {};
            metadata.dio_empty_draft_recovery[id] = clone(scene);
        }
        delete state.scenes[id];
    }
    state.order = state.order.filter(id => !removed.has(id));
    for (let i = messages.length - 1; i >= 0; i--) {
        if (!real(messages[i]) && removed.has(tagOf(messages[i])?.sceneId)) messages.splice(i, 1);
    }
    if (removed.has(state.lastArchivedId)) {
        state.lastArchivedId = state.order.findLast(id => id !== state.activeId && occupied.has(id)) || null;
    }
}
export function transition(sourceMetadata, sourceMessages, action) {
    const metadata = clone(sourceMetadata), messages = clone(sourceMessages);
    let state = stateOf(metadata);
    if (action.type === 'enable' && !state) {
        if (metadata[LEGACY]) throw Error('检测到旧版合集，请用「转换旧版」保留已有小剧场。');
        state = metadata[KEY] = { version: 2, revision: uuid(), activeId: null, lastArchivedId: null, scenes: {}, order: [] };
        createScene(state);
    } else if (action.type === 'migrate' && !state) {
        const old = metadata[LEGACY];
        if (!old || old.version !== 1 || !Array.isArray(old.archives)) throw Error('没有可以转换的旧版合集。');
        state = metadata[KEY] = { version: 2, revision: uuid(), activeId: null, lastArchivedId: null, scenes: {}, order: [] };
        const oldMessages = clone(messages); messages.length = 0;
        // Old archives are stored most-recent-first. Restore them before the current scene.
        for (const archive of [...old.archives].reverse()) {
            if (!Array.isArray(archive.messages) || archive.messages.some(m => typeof m?.mes !== 'string')) throw Error('旧版场次数据不完整，转换已取消。');
            const scene = createScene(state); scene.title = archive.title || '旧小剧场'; scene.customTitle = true;
            scene.createdAt = archive.createdAt || time(); scene.local = localState(archive.metadata || {}); scene.status = 'archived';
            for (const m of clone(archive.messages)) { tagMessage(m, scene.id); messages.push(m); }
        }
        state.activeId = null;
        const scene = createScene(state);
        scene.title = old.active?.title || '新小剧场'; scene.customTitle = !!old.active;
        const content = old.active ? oldMessages : oldMessages.slice(1);
        for (const m of content) { tagMessage(m, scene.id); messages.push(m); }
        // Retain a rescue copy of the v0.1 archive data; only explicit recovery tools should remove it.
        metadata.dio_legacy_rescue = clone(old);
        delete metadata[LEGACY];
    } else if (!state) throw Error('请先开启小剧场模式。');
    // Directory preferences must not discard drafts, retag or re-render chat.
    if (action.type === 'pin' || action.type === 'rename') {
        if (action.type === 'pin') {
            const scene = state.scenes[action.id];
            if (!scene) throw Error('找不到这一场。');
            scene.pinned = Boolean(action.pinned);
        } else {
            const scene = state.scenes[action.id];
            if (!scene) throw Error('找不到这一场。');
            scene.title = String(action.title).trim().slice(0, 80) || `剧场${state.order.indexOf(action.id) + 1}`;
            scene.customTitle = !!String(action.title).trim();
        }
        state.revision = uuid();
        return {metadata,messages};
    }
    reconcile(metadata, messages);
    state = stateOf(metadata);
    if (action.type === 'next' || action.type === 'archive') {
        if (state.activeId && members(messages, state.activeId).length === 0) {
            if (action.type === 'archive') state.activeId = null;
        } else {
            archiveCurrent(state, metadata); applyLocal(metadata);
            if (action.type === 'next') createScene(state);
        }
    } else if (action.type === 'resume') {
        if (!state.scenes[action.id]) throw Error('找不到这一场。');
        if (state.activeId !== action.id) {
            archiveCurrent(state, metadata);
            state.activeId = action.id; state.scenes[action.id].status = 'active';
            state.scenes[action.id].resumedAt = time();
            applyLocal(metadata, state.scenes[action.id].local);
        }
    } else if (action.type === 'disable') {
        const restored = messages.filter(real);
        for (const m of restored) {
            const tag = tagOf(m);
            unsealBlueprint(m);
            if (tag?.excludedByScene) m.is_system = tag.originalSystem;
            if (m.extra) delete m.extra[TAG];
            for (const info of m.swipe_info || []) if (info?.extra) delete info.extra[TAG];
        }
        delete metadata[KEY];
        return { metadata, messages: restored };
    }
    discardEmptyDrafts(metadata, messages);
    state.revision = uuid();
    reconcile(metadata, messages);
    return { metadata, messages };
}
/** Filters only the separate prompt copy handed to an extension interceptor. Never the native chat. */
export function filterPromptCopy(prompt, nativeChat, state) {
    if (prompt === nativeChat) throw Error('酒馆传入了原始聊天数组，已停止生成以保护记录。');
    const allowed = new Set(members(nativeChat, state.activeId).map(m => tagOf(m).id));
    for (let i = prompt.length - 1; i >= 0; i--) {
        const tag = tagOf(prompt[i]);
        if (!tag || !allowed.has(tag.id) || tag.sceneId !== state.activeId || tag.boundary) prompt.splice(i, 1);
    }
}
export function issues(settings, modules = []) {
    const disabled = settings?.disabledExtensions || [];
    const result = [];
    if (!disabled.includes('vectors') && settings?.vectors?.enabled_chats) result.push('请关闭「向量存储 → 聊天向量化」，避免旧场被重新检索。');
    if (!disabled.includes('vectors') && settings?.vectors?.enabled_files) result.push('请关闭「向量存储 → 文件向量化」，它可能扫描旧场附件。');
    const memory = settings?.memory;
    if (!disabled.includes('memory') && memory && !memory.memoryFrozen && (memory.source !== 'extras' || modules.includes('summarize'))) result.push('请暂停自动总结（Freeze），并等正在执行的总结完成。');
    return result;
}
export function exportChat(metadata, messages) {
    const safeMessages = clone(messages);
    for (const message of safeMessages) unsealBlueprint(message);
    return [{ user_name: 'unused', character_name: 'unused', chat_metadata: clone(metadata) }, ...safeMessages].map(x => JSON.stringify(x)).join('\n');
}
