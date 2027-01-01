// node persistence.test.mjs
import assert from 'node:assert/strict';
import { fresh, sync, floors, jobs, applyScan, manual, versions, blank } from './archive.js';
import { archive, save, saveWarning, reloadStored, canReload, keyFor, remember } from './tavern.js';

const chat = Array.from({ length: 24 }, (_, i) => ({ name: 'A', mes: '<content>line ' + i + '</content>' }));
const rows = floors(chat);
let book = fresh('test');
sync(book, rows);
for (const i of [0, 12]) {
    const work = jobs(book, rows.slice(i, i + 12), book.categories, 'new');
    const record = { name: 'npc ' + i, floor: i, cat: book.categories[0].id, fixed: 'npc' };
    book = applyScan(book, rows, work, JSON.stringify({ records: [record] })).next;
}
book = JSON.parse(JSON.stringify(book));
sync(book, floors(chat));
assert.equal(book.records.length, 2);
// Hiding an unrelated message must not suppress records from that batch or later ones.
chat[1].is_system = true;
sync(book, floors(chat));
assert.equal(book.records.length, 2);
assert.equal(jobs(book, floors(chat), book.categories, 'new').length, 0);
chat[0].is_hidden = true;
sync(book, floors(chat));
assert.deepEqual(book.records.map(r => r.floor), [0, 12]);
chat[12].is_system = true;
sync(book);
const hidden = structuredClone(book.records);
assert.equal(hidden.length, 2);
manual(book, null, [hidden[0].id]);
sync(book);
assert.deepEqual(book.records, [hidden[1]]);
chat[1].is_system = false;
chat[0].is_hidden = false;
chat[12].is_system = false;
sync(book, floors(chat));
assert.equal(book.records.length, 1);

let stored, mode;
let requests = 0;
const ctx = {
    extensionSettings: {}, chat, getCurrentChatId: () => 'test',
    characters: [{ name: 'a', avatar: 'a.png' }], characterId: 0,
    getRequestHeaders: () => ({}),
    saveMetadata: async () => {
        if (mode === 'skip') return;
        if (mode === 'throw') throw Error('offline');
        stored = structuredClone(ctx.chatMetadata);
    },
};
globalThis.SillyTavern = { getContext: () => ctx };
globalThis.fetch = async (url, opts) => {
    requests++;
    assert.equal(url, ctx.groupId ? '/api/chats/group/get' : '/api/chats/get');
    assert.deepEqual(JSON.parse(opts.body), ctx.groupId ? { id: 'test' } :
        { ch_name: 'a', avatar_url: 'a.png', file_name: 'test' });
    return { ok: true, json: async () => [{ chat_metadata: stored }] };
};
for (const group of [null, 'group']) {
    ctx.groupId = group;
    ctx.chatMetadata = { integrity: 'test123' };
    const state = archive();
    for (const action of ['normal', 'skip', 'throw', 'normal']) {
        mode = action;
        await save(state);
        assert.equal(Boolean(saveWarning(state)), action !== 'normal');
    }
}
assert.equal(requests, 6);
const previous = ctx.chatMetadata.bloomArchive;
manual(previous, { ...hidden[1], cat: previous.categories[0].id });
sync(previous, rows);
await save(previous);
const id = previous.id;
ctx.extensionSettings.bloomArchive = { enabled: false };
assert.equal(archive(), null);
assert.equal(ctx.chatMetadata.bloomArchive.records.length, 1);
ctx.extensionSettings.bloomArchive.enabled = true;
assert.equal(archive().records.length, 1);
ctx.chatMetadata = { integrity: 'different-chat' };
assert.equal(await reloadStored(archive()), null);
ctx.chatMetadata = { integrity: 'test123' };
const placeholder = archive();
assert(canReload(placeholder));
assert.equal((await reloadStored(placeholder)).id, id);
assert.equal(archive().records.length, 1);
assert(!canReload(archive()));
assert.equal(await reloadStored(archive()), null);
console.log('PASS reload, recovery, deletion, server verification, retry, group chat');

const { category, contextBlocks, messages, setFinished } = await import('./archive.js');
for (const type of ['重要约定', '物品', '逻辑', 'NPC']) {
    let s = fresh('test');
    s.categories.push(category('逻辑', '记录线索', 'always'));
    const cat = s.categories.find(c => c.name === type);
    cat.read = 'always';
    const story = floors([{ is_user: true, mes: '提到上周的广场剪彩。' }]);
    sync(s, story);
    const work = jobs(s, story, [cat], 'all');
    const item = { name: '广场剪彩', cat: cat.id, floor: 0, fixed: 'old detail', keys: ['旧广场剪彩'] };
    const output = list => JSON.stringify({ records: list });
    s = applyScan(s, story, work, output([item])).next;
    const id = s.records[0].id;
    setFinished(s, id, true, story);
    s = JSON.parse(JSON.stringify(s));
    sync(s, story);
    assert.equal(s.records[0].finished, true);
    assert.deepEqual(contextBlocks(s, story), []);
    const data = JSON.parse(messages(s, [cat], work, {})[1].content);
    assert.deepEqual(data.archive, []);
    assert(!JSON.stringify(data).includes('old detail'));
    assert.equal(data.finished[0].name, item.name);
    const other = { ...item, name: '下月广场签售', fixed: 'new detail' };
    const result = applyScan(s, story, work, output([item, { ...item, id, name: '另一个标题' },
        { ...item, name: '《广场 剪彩》' }, { ...item, name: '旧广场剪彩' }, other]));
    assert.equal(result.changed.length, 1);
    s = result.next;
    sync(s, story);
    assert.equal(s.records.length, 2);
    assert(!JSON.stringify(contextBlocks(s, story)).includes('old detail'));
    assert(JSON.stringify(contextBlocks(s, story)).includes('new detail'));
    sync(s, []);
    assert.equal(s.records[0].finished, true);
    assert.equal(s.records.length, 2);
    sync(s, story);
    const history = s.log.length;
    setFinished(s, id, false, story);
    assert(JSON.stringify(contextBlocks(s, story)).includes('old detail'));
    assert.equal(s.log.length, history);
}
console.log('PASS completed records, rescan, new events, prompt exclusion, restore');


// A chat from 2.0.4 may load with only the two completed items in records.
// Rebuild from its saved log alone, then edit a source or change a swipe.
const testChat = Array.from({length: 36}, (_, n) => ({mes: 'story ' + n}));
const all = floors(testChat);
let history = fresh('test');
const events = history.categories[2];
sync(history, all);
for (const start of [0, 12, 24]) {
    const part = jobs(history, all.slice(start, start + 12), [events], 'new');
    const records = [start, start + 6].map(floor => ({
        floor, cat: events.id, name: 'event-' + floor, fixed: 'detail-' + floor + '!',
    }));
    history = applyScan(history, all, part, JSON.stringify({records})).next;
}
for (const r of history.records.slice(-2)) setFinished(history, r.id, true, all);
history.records = history.records.filter(r => r.finished);
history = JSON.parse(JSON.stringify(history));
testChat[1].is_system = true;
sync(history, floors(testChat));
assert.equal(history.records.filter(r => !r.finished).length, 4);
assert.equal(history.records.filter(r => r.finished).length, 2);
testChat[6].mes = 'another reply';
const edited = floors(testChat);
sync(history, edited);
assert.equal(history.records.filter(r => !r.finished).length, 4);
const pending = jobs(history, edited, [events], 'new');
assert.deepEqual(pending.map(r => r.n), [6]);
const injected = JSON.stringify(contextBlocks(history, edited));
const extracted = JSON.stringify(messages(history, [events], pending, {}));
for (const result of [injected, extracted]) {
    assert(result.includes('detail-6!'));
    assert(!result.includes('detail-24!'));
    assert(result.includes('detail-12!'));
}
history = applyScan(history, edited, pending, '{"records":[]}').next;
sync(history, edited);
assert.equal(history.records.length, 6);
const original = history.records.find(r => r.floor === 6);
const update = { ...original, fixed: 'updated', summary: 'updated' };
const rescan = (state, item) => applyScan(state, edited, pending, JSON.stringify({records: [item]})).next;
history = rescan(history, update);
history.log.push({lockId: original.id, locked: true});
sync(history);
history = rescan(history, original);
history = JSON.parse(JSON.stringify(history));
sync(history);
assert.equal(history.records.length, 6);
assert.equal(history.records.filter(r => r.finished).length, 2);
assert.equal(history.records.find(r => r.id === original.id).fixed, 'updated');
assert.deepEqual(versions(history, original.id).map(r => r.fixed), ['updated', 'detail-6!']);
assert.deepEqual(jobs(history, all, [events], 'new').map(r => r.n), [6]);
assert.equal(jobs(history, edited, [events], 'new').length, 0);
const snapshot = structuredClone(history.records);
for (const rows of [[], all.slice(8), all, edited]) {
    history = JSON.parse(JSON.stringify(history));
    sync(history, rows);
    assert.deepEqual(history.records, snapshot);
}
console.log('PASS retention, hidden sources, swipe, changed floors, rescan, locks and history');

// Old swipes could produce two IDs for one event. Its explicit deletion
// must not reveal a prior copy. Merged-away entries also stay removed.
const duplicate = { ...snapshot[0], id: 'new-id', fixed: 'new version' };
history.log.push({ batch: history.batches[0].id, record: duplicate });
sync(history);
assert.equal(history.records.filter(r => r.name === duplicate.name).length, 1);
manual(history, null, [duplicate.id]);
manual(history, { ...snapshot[2], name: 'merged' }, [snapshot[3].id]);
sync(history);
assert(!history.records.some(r => r.name === duplicate.name || r.id === snapshot[3].id));
assert.equal(history.records.filter(r => r.finished).length, 2);
console.log('PASS legacy duplicates, deletion and merge');

const locked = history.records.find(r => r.locked);
history.log.push({ batch: history.batches[0].id, record: { ...locked, id: 'other', locked: false } });
manual(history, { ...locked, id: 'manual', name: locked.name.toUpperCase() });
sync(history);
assert.deepEqual(history.records.find(r => r.id === locked.id), locked);
assert(history.records.some(r => r.id === 'manual'));
assert(!history.records.some(r => r.id === 'other'));
console.log('PASS locked and manually named entries');

// A single bulk deletion can span categories. It leaves the other entries
// and completed snapshots intact after the chat is saved and reopened.
const bulk = fresh('bulk');
sync(bulk);
for (const [i, name] of ['甲', '乙', '丙', '丁'].entries()) {
    manual(bulk, { ...blank(bulk.categories[i % 3].id), id: name, name, fixed: name, locked: i === 0 });
}
sync(bulk);
setFinished(bulk, '丙', true);
manual(bulk, null, ['甲', '乙']);
sync(bulk);
const reopened = JSON.parse(JSON.stringify(bulk));
sync(reopened);
assert.deepEqual(reopened.records.map(r => r.name), ['丙', '丁']);
assert.equal(reopened.records[0].finished, true);
console.log('PASS bulk deletion across categories and reload');

// A session-only credential must stay out of settings, templates and chats.
// No browser storage in Node. Opting into persistence must fail explicitly.
const endpoint = 'https://example.invalid/v1';
const testToken = 'session-only-test-value';
ctx.saveSettingsDebounced = () => {};
await remember(endpoint, testToken, 'test-model');
assert.equal(await keyFor(endpoint), testToken);
assert.equal(await keyFor(endpoint + '/other'), '');
assert(!JSON.stringify(ctx.extensionSettings).includes(testToken));
assert(!JSON.stringify(ctx.chatMetadata).includes(testToken));
await assert.rejects(remember(endpoint, testToken, 'other', true), /localhost|HTTPS/);
assert.equal(ctx.extensionSettings.bloomArchive.model, 'test-model');
ctx.extensionSettings = structuredClone(ctx.extensionSettings);
assert.equal(await keyFor(endpoint), '');
console.log('PASS session isolation, endpoint binding, no plaintext fallback');
