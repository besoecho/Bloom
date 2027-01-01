import { fresh, migrate, uid, floors, sync, contextBlocks, insertBlocks } from './archive.js';

export const ctx = () => SillyTavern.getContext();
export const prefs = () => ctx().extensionSettings.bloomArchive ??= { templates: [] };
export const bloomEnabled = () => ctx().extensionSettings?.bloomArchive?.enabled !== false;
// Only a random account slot is saved in extensionSettings. The encrypted
// token and non-exportable CryptoKey stay in this browser's origin storage.
let session;
const encode = text => new TextEncoder().encode(text);
export function canRemember() {
    try { return Boolean(globalThis.crypto?.subtle && globalThis.indexedDB); }
    catch { return false; }
}

async function localKey(mode, operation) {
    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('bloom-api-keys', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('keys');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
    });
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction('keys', mode);
            const request = operation(tx.objectStore('keys'));
            tx.oncomplete = () => resolve(request.result);
            tx.onabort = () => reject(tx.error);
        });
    } finally { db.close(); }
}

function keyParams(slot, address, iv) {
    return { name: 'AES-GCM', iv, additionalData: encode(JSON.stringify([slot, address])) };
}

export const hasSessionKey = config => session?.config === config && session?.address === config?.address && !!session?.token;

export async function keyFor(address) {
    const config = prefs();
    if (!address || address !== config.address) return '';
    if (hasSessionKey(config)) return session.token;
    const slot = config.keySlot;
    if (!slot || !canRemember()) return '';
    try {
        const entry = await localKey('readonly', store => store.get(slot));
        if (entry?.address !== address) return '';
        const plain = await crypto.subtle.decrypt(keyParams(slot, address, entry.iv), entry.key, entry.cipher);
        if (prefs() !== config || config.address !== address || config.keySlot !== slot) return '';
        return new TextDecoder().decode(plain);
    } catch {
        throw Error('无法读取本机密钥，请重新填写 API Key 并保存。');
    }
}

export async function remember(address, token, model, persist = false) {
    const config = prefs();
    let slot = config.keySlot;
    if (token && !address) throw Error('请先填写基础地址。');
    if (persist && (!address || !token)) throw Error('请先填写基础地址和 API Key。');
    if (persist) {
        if (!canRemember()) throw Error('请用本机 localhost 或 HTTPS 打开酒馆，或取消记住密钥。');
        slot ||= uid();
        try {
            const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const cipher = await crypto.subtle.encrypt(keyParams(slot, address, iv), key, encode(token));
            await localKey('readwrite', store => store.put({ address, key, iv, cipher }, slot));
        } catch {
            throw Error('本机未能记住密钥，请允许网站存储，或取消勾选后仅本次使用。');
        }
    } else if (slot && canRemember()) {
        try { await localKey('readwrite', store => store.delete(slot)); }
        catch { throw Error('未能清除本机密钥，请检查浏览器的网站存储权限。'); }
    }
    if (prefs() !== config) throw Error('酒馆账号已变化，请重新打开设置。');
    if (persist) config.keySlot = slot;
    session = persist ? undefined : { config, address, token };
    Object.assign(config, { address, model });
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
    if (!bloomEnabled()) throw Error('开花啦已关闭');
    if (!token) throw Error('请在设置中填写独立 API Key。');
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

// Only a newly created, untouched placeholder may be replaced by a disk read.
const placeholders = new WeakSet();

export function archive() {
    if (!bloomEnabled()) return null;
    const current = owner();
    if (!current) return null;
    const meta = ctx().chatMetadata;
    if (!meta.bloomArchive) {
        meta.bloomArchive = fresh(current);
        placeholders.add(meta.bloomArchive);
    }
    const state = meta.bloomArchive;
    const upgrading = state.schema !== 3;
    migrate(state);
    if (state.owner !== current) {
        Object.assign(state, { owner: current, id: uid(), auto: false });
    }
    sync(state);
    if (upgrading) {
        if (typeof ctx().saveMetadataDebounced === 'function') ctx().saveMetadataDebounced();
        else save(state).catch(() => window.toastr?.warning('请重新打开聊天并保存分类设置。', '开花啦升级未保存'));
    }
    return state;
}

const sent = new WeakSet();
export function onPrompt(event) {
    if (!bloomEnabled() || event?.dryRun || !Array.isArray(event?.chat) || sent.has(event.chat)) return;
    try {
        const c = ctx();
        const s = c.chatMetadata?.bloomArchive;
        if (!s || !owner() || event.chat === c.chat) return;
        // Reading during a generation must never rewrite chat messages or their metadata.
        const view = s.schema === 3 ? { ...s } : migrate(structuredClone(s));
        if (!view.direct) return;
        const rows = floors(c.chat, view.plain);
        sync(view);
        const blocks = contextBlocks(view, rows);
        insertBlocks(event.chat, blocks);
        sent.add(event.chat);
    } catch (e) {
        console.warn('[Bloom] 跳过本次档案读取', e);
    }
}

export function check(state) {
    if (owner() !== state.owner || ctx().chatMetadata.bloomArchive !== state) throw Error('聊天已切换，已停止本次操作。');
}

// SillyTavern may resolve saveMetadata even if a save timed out. Read back the
// final revision from this chat, once per scan. Never force a chat overwrite.
async function readStored(state) {
    check(state);
    const c = ctx();
    const id = c.getCurrentChatId();
    const character = c.characters?.[c.characterId];
    const group = Boolean(c.groupId);
    const request = group ? { id } : {
        avatar_url: character.avatar, ch_name: character.name, file_name: id,
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
        const data = await post(group ? 'chats/group/get' : 'chats/get', request, controller.signal);
        check(state);
        const meta = data?.[0]?.chat_metadata;
        if (!meta || (c.chatMetadata.integrity && meta.integrity !== c.chatMetadata.integrity)) return null;
        return meta.bloomArchive;
    } finally {
        clearTimeout(timeout);
    }
}

async function confirmRevision(state) {
    const saved = await readStored(state);
    return saved?.id === state.id && saved.revision === state.revision &&
        saved.log?.length === state.log.length && saved.batches?.length === state.batches.length &&
        saved.records?.length === state.records.length &&
        (saved.completed?.length ?? 0) === (state.completed?.length ?? 0);
}

export const canReload = state => placeholders.has(state) && !state.revision &&
    !state.records.length && !state.log.length && !state.batches.length;

export async function reloadStored(state) {
    if (!canReload(state) || !bloomEnabled()) return null;
    const integrity = ctx().chatMetadata.integrity;
    if (!integrity) return null;
    const stored = await readStored(state);
    check(state);
    if (!bloomEnabled() || !canReload(state) || ctx().chatMetadata.integrity !== integrity ||
        stored?.owner !== state.owner || stored.schema !== 3) return null;
    sync(stored);
    ctx().chatMetadata.bloomArchive = stored;
    return stored;
}

const warnings = new WeakMap();
export const saveWarning = state => warnings.get(state) || '';

export async function save(state, verify = true) {
    check(state);
    state.revision = uid();
    const c = ctx();
    let saved = false;
    try {
        await c.saveMetadata();
        check(state);
        saved = !verify || await confirmRevision(state);
    } catch {
        check(state);
    }
    check(state);
    if (saved) warnings.delete(state);
    else warnings.set(state, '酒馆未确认保存。请勿刷新，点这里重试保存。');
}
