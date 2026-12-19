import { fresh, plan, uid, writeEntries } from './archive.js';

export const ctx = () => SillyTavern.getContext();
export const prefs = () => ctx().extensionSettings.bloomArchive ??= { templates: [] };
let session = { address: '', token: '' };

export function keyFor(address) {
    return session.address === address ? session.token : '';
}

export function remember(address, token, model) {
    session = { address, token };
    Object.assign(prefs(), { address, model });
    ctx().saveSettingsDebounced();
}

export function baseUrl(value) {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw Error('请填写不含密钥和查询参数的 HTTP(S) 基础地址。');
    }
    return url.href.replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/, '');
}

async function post(path, body, signal) {
    const response = await fetch('/api/' + path, {
        method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify(body), signal,
    });
    if (!response.ok) throw Error('酒馆请求失败（HTTP ' + response.status + '）');
    return response.json();
}

export async function api(address, token, model, messages, signal) {
    if (!token) throw Error('请在设置中填写独立 API Key，刷新后需重新填写。');
    const body = {
        chat_completion_source: 'custom', custom_url: baseUrl(address),
        secret_id: 'bloom-session-only',
        custom_include_headers: JSON.stringify({ Authorization: 'Bearer ' + token }),
    };
    if (messages) Object.assign(body, { model, messages, stream: false });
    const result = await post('backends/chat-completions/' + (messages ? 'generate' : 'status'), body, signal);
    if (result.error) throw Error('接口请求失败，请检查密钥、模型和扫描范围。');
    if (!messages) {
        if (!Array.isArray(result.data)) throw Error('获取失败，可手填模型名。');
        return result.data.map(m => m.id).filter(id => typeof id === 'string').sort();
    }
    const answer = result.choices?.[0]?.message?.content;
    if (typeof answer !== 'string' || !answer.trim()) throw Error('模型没有返回文字，请换模型或缩短扫描范围。');
    return answer;
}

export function owner() {
    const c = ctx();
    const id = c.getCurrentChatId();
    return id ? JSON.stringify([c.groupId ?? c.characters?.[c.characterId]?.avatar, id]) : '';
}

export function archive() {
    const current = owner();
    if (!current) return null;
    const meta = ctx().chatMetadata;
    const state = meta.bloomArchive ??= fresh(current);
    // SillyTavern copies metadata into branches. Give each branch its own publication identity.
    if (state.owner !== current) {
        if (state.target && meta.world_info === state.target && state.created) delete meta.world_info;
        Object.assign(state, { owner: current, id: uid(), target: '', created: false, published: [], history: [], auto: false, inject: false, bind: true });
        delete state.pendingName;
        ctx().saveMetadataDebounced?.();
    }
    return state;
}

export function setTarget(state, name) {
    if (name === state.target) return;
    const history = state.history ??= [];
    if (state.target) history.push({ name: state.target, id: state.id, created: state.created, published: state.published });
    const index = history.findIndex(book => book.name === name);
    const previous = index < 0 ? null : history.splice(index, 1)[0];
    state.target = name;
    state.published = previous?.published ?? [];
    state.created = previous?.created ?? false;
    state.id = previous?.id ?? uid();
    delete state.pendingName;
}

export function check(state) {
    if (owner() !== state.owner || ctx().chatMetadata.bloomArchive !== state) throw Error('聊天已切换，已停止本次操作。');
}

export async function save(state) {
    check(state);
    await ctx().saveMetadata();
    check(state);
}

function sameEntries(actual, expected) {
    return JSON.stringify(actual?.entries) === JSON.stringify(expected.entries);
}

export async function publish(state, ids, automatic) {
    check(state);
    const wi = await import('/scripts/world-info.js');
    check(state);
    const c = ctx();
    const bound = c.chatMetadata.world_info;
    let name = state.target;
    if (state.bind && bound && bound !== name) {
        if (automatic) throw Error('当前聊天已有绑定，请在设置里选择目标，再手动注入一次。');
        if (!confirm('当前聊天绑定了「' + bound + '」。改绑到「' + (name || '新专属世界书') + '」？原书会保留。')) return false;
    }
    const change = plan(state, ids);
    if (!change.affected.size) throw Error('没有需要注入的档案。');
    const creating = !name;
    if (creating) {
        name = state.pendingName || '开花啦-' + String(c.name2 || '聊天').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 16) + '-' + state.id;
        state.pendingName = name;
        await save(state);
    }
    const names = c.getWorldInfoNames?.() ?? wi.world_names;
    if (!creating && !names.includes(name)) throw Error('目标世界书已改名或被移除，请重新选择。');
    const data = await post('worldinfo/get', { name });
    check(state);
    if (!data?.entries || typeof data.entries !== 'object') throw Error('无法读取目标世界书。');
    if (creating && Object.keys(data.entries).length && !Object.values(data.entries).some(e => e.bloomId?.startsWith(state.id + '/'))) {
        throw Error('专属书名已被占用，请在设置里选择目标。');
    }
    const cached = wi.worldInfoCache?.get(name);
    if (cached && !sameEntries(cached, data)) throw Error('世界书有未同步修改，请保存世界书后刷新再试。');
    writeEntries(data, state, change, () => wi.createWorldInfoEntry(name, data));
    try {
        await wi.saveWorldInfo(name, data, true);
        const stored = await post('worldinfo/get', { name });
        if (!sameEntries(stored, data)) throw Error('世界书写入未通过核对，请重试。');
    } catch (err) {
        wi.worldInfoCache?.delete(name);
        throw err;
    }
    if (creating) await wi.updateWorldInfoList();
    check(state);
    if (state.bind && c.chatMetadata.world_info !== bound) throw Error('聊天绑定有变动，请检查后重新注入。');
    if (state.bind) {
        c.chatMetadata.world_info = name;
        document.querySelectorAll('.chat_lorebook_button').forEach(button => button.classList.add('world_set'));
    }
    state.target = name;
    if (creating) state.created = true;
    delete state.pendingName;
    state.published = change.published;
    for (const r of state.records) if (ids.includes(r.id)) delete r.previous;
    await save(state);
    wi.reloadEditor?.(name);
    return true;
}
