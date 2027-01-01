import { uid, copy, category, blank, floors, jobs, messages, applyScan, keywords, unique, contents, sync, manual, setFinished, versions, rule, rules, applyRules, contextBlocks } from './archive.js';
import { ctx, owner, archive, check, save, saveWarning, canReload, reloadStored, prefs, bloomEnabled, api, keyFor, hasSessionKey, canRemember, remember, baseUrl, onPrompt } from './tavern.js';

let dialog;
let state;
let active = '';
let mode = '档案';
let selected = new Set();
let busy = false;
let currentScan;
let query = '';
let lastReport = '';
let autoTimer;

function el(tag, text = '', className = '') {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
}

function button(text, action, style = '') {
    const b = el('button', text, style);
    b.type = 'button';
    b.onclick = action;
    return b;
}

function notice(message, error = false) {
    if (message && !bloomEnabled()) return;
    if (dialog?.open) {
        const bar = dialog.querySelector('.bl-notice');
        bar.textContent = message;
        bar.classList.toggle('bl-error', error);
    } else if (error) window.toastr?.warning(message, '开花啦');
}

function explain(error) {
    if (error.name === 'AbortError') return '扫描已取消';
    if (error instanceof SyntaxError) return '模型返回的 JSON 不完整，请缩小扫描范围后重试。';
    return error.message || '操作失败';
}

async function run(work) {
    if (busy) return;
    busy = true;
    const panel = dialog;
    if (panel) panel.querySelector('fieldset').disabled = true;
    try {
        await work();
    } catch (error) {
        notice(explain(error), true);
    } finally {
        busy = false;
        if (dialog) {
            dialog.querySelector('fieldset').disabled = false;
            dialog.querySelector('.bl-stop').hidden = true;
        }
    }
}

function screen(title) {
    mode = title;
    const area = dialog.querySelector('fieldset');
    area.replaceChildren();
    area.scrollTop = 0;
    area.classList.toggle('bl-home', title === '档案');
    const power = dialog.querySelector('.bl-power');
    power.hidden = title !== '档案';
    power.setAttribute('aria-checked', String(bloomEnabled()));
    dialog.querySelector('.bl-title').textContent = title === '档案' ? '开花啦' : title;
    dialog.querySelector('.bl-back').hidden = title === '档案';
    dialog.querySelector('.bl-settings').hidden = title !== '档案' || !bloomEnabled() || !state;
    notice('');
    return area;
}

function line(...elements) {
    const row = el('div', '', 'bl-row');
    row.append(...elements);
    return row;
}

function field(area, title, value, type = 'text', placeholder = '') {
    const label = el('label', title, 'bl-field');
    const input = el(type === 'area' ? 'textarea' : 'input');
    if (type !== 'area') input.type = type;
    input.value = value ?? '';
    input.placeholder = placeholder;
    input.autocomplete = 'off';
    label.append(input);
    area.append(label);
    return input;
}

function choice(area, title, items, value) {
    const label = el('label', title, 'bl-field');
    const select = el('select');
    for (const [key, text] of items) select.append(new Option(text, key));
    select.value = String(value);
    label.append(select);
    area.append(label);
    return select;
}

function toggle(area, title, checked) {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = checked;
    const label = el('label', title, 'bl-check');
    label.prepend(input);
    area.append(label);
    return input;
}

function integer(input, min, max) {
    const n = Number(input.value);
    if (!input.value || !Number.isInteger(n) || n < min || n > max) {
        input.focus();
        throw Error('请输入 ' + min + ' 至 ' + max + ' 之间的整数。');
    }
    return n;
}

function rowsNow(s = state) {
    return floors(ctx().chat, s.plain);
}

function commit(edit, message = '已保存', after) {
    const original = state;
    return run(async () => {
        check(original);
        const snapshot = copy(original);
        try {
            await edit();
            check(original);
            sync(original);
            await save(original);
        } catch (err) {
            Object.assign(original, snapshot);
            throw err;
        }
        if (dialog && state === original) {
            lastReport = '';
            selected.clear();
            if (after) after();
            else home();
            if (!saveWarning(original)) notice(message);
            else if (mode !== '档案') notice('酒馆未确认保存，请返回档案页重试。', true);
        }
    });
}

function switchButton(label, checked, action, caption = '') {
    const control = button(caption, action, 'bl-switch');
    control.setAttribute('role', 'switch');
    control.setAttribute('aria-label', label);
    control.setAttribute('aria-checked', String(checked));
    const track = el('span', '', 'bl-track');
    track.setAttribute('aria-hidden', 'true');
    track.append(el('span', '', 'bl-knob'));
    control.append(track);
    return control;
}

function scanToggle(area, c, after) {
    const next = !c.enabled;
    area.append(switchButton('提取' + c.name, c.enabled, () =>
        commit(() => { c.enabled = next; }, next ? '已开启提取' : '已暂停提取，已有档案的读取方式不变', after), '提取'));
}

function togglePower() {
    const next = !bloomEnabled();
    prefs().enabled = next;
    ctx().saveSettingsDebounced();
    clearTimeout(autoTimer);
    if (!next) currentScan?.abort();
    else {
        state = archive();
        query = active = '';
    }
    lastReport = '';
    selected.clear();
    home();
}

// Move only as far as the finger travels. Leave taps and pinch zoom to the browser.
function followTouch(element, horizontal = false) {
    const axis = horizontal ? 'clientX' : 'clientY';
    const offset = horizontal ? 'scrollLeft' : 'scrollTop';
    let start, initial;
    element.addEventListener('touchstart', event => {
        start = event.touches.length === 1 ? event.touches[0][axis] : null;
        initial = element[offset];
    }, { passive: true });
    element.addEventListener('touchmove', event => {
        if (event.touches.length !== 1) start = null;
        if (start === null) return;
        const delta = start - event.touches[0][axis];
        if (Math.abs(delta) < 3 && element[offset] === initial) return;
        if (event.cancelable) event.preventDefault();
        element[offset] = initial + delta;
    }, { passive: false });
}

function home() {
    if (!dialog) return;
    const area = screen('档案');
    if (!bloomEnabled() || !state) {
        const empty = el('div', '', 'bl-empty');
        empty.append(el('div', '✧', 'bl-bloom'), el('strong', bloomEnabled() ? '请先打开一段聊天' : '开花啦已关闭'));
        if (!bloomEnabled()) empty.append(el('div', '所有聊天已暂停提取和召回。'), el('div', '档案和设置已保留。'));
        area.append(empty);
        dialog.querySelector('.bl-stop').hidden = true;
        return;
    }
    if (saveWarning(state)) {
        area.append(button(saveWarning(state), () => commit(() => {}), 'bl-warning'));
    }
    const rows = rowsNow();
    sync(state);
    const tabs = el('div', '', 'bl-tabs');
    const current = state.categories.find(c => c.id === active);
    if (!current) active = '';
    for (const c of [{ id: '', name: '全部' }, ...state.categories]) {
        const tab = button(c.name, () => {
            active = c.id;
            selected.clear();
            query = lastReport = '';
            home();
        }, active === c.id ? 'bl-active' : '');
        tab.setAttribute('aria-pressed', String(active === c.id));
        tabs.append(tab);
    }
    const plus = button('＋', () => categoryPage(category()), 'bl-plus');
    plus.setAttribute('aria-label','添加分类');
    area.append(line(tabs, plus));
    followTouch(tabs, true);
    requestAnimationFrame(() => {
        if (!tabs.isConnected) return;
        const tab = tabs.querySelector('.bl-active').getBoundingClientRect();
        const edge = tabs.getBoundingClientRect();
        tabs.scrollLeft = Math.max(0, tab.right - edge.right + 14);
    });
    const scope = (current ? [current] : state.categories).filter(c => c.enabled);
    const count = jobs(state, rows, scope, 'new').length;
    if (current) {
        const controls = line(button('提取原则', () => categoryPage(current), 'bl-link'));
        scanToggle(controls, current);
        controls.prepend(el('small', {match:'按需读取',off:'仅存档',always:'常驻读取'}[current.read], 'bl-muted'));
        area.append(controls);
    }
    if (!state.direct) area.append(button(state.legacy ? '旧版已写入世界书 · 直读暂停，点此设置' : '模型直读已暂停 · 前往设置',settingsPage,'bl-warning'));
    const search = el('input');
    search.type = 'search';
    search.placeholder = '搜人物、物品、约定…';
    search.value = query;
    search.setAttribute('aria-label', '搜索档案');
    const list = el('div', '', 'bl-list');
    followTouch(list);
    const actions = el('div', '', 'bl-actions');
    let multi = selected.size > 0;
    const inView = r => (!active || active === r.cat) &&
        [r.name, r.hint, r.owner, r.fixed, r.dynamic, r.summary, ...r.keys].join(' ').toLowerCase().includes(query.trim().toLowerCase());
    const records = (finished = false) => state.records.filter(r => Boolean(r.finished) === finished && inView(r));

    function updateActions() {
        const matches = records();
        actions.replaceChildren();
        if (!multi) {
            actions.append(button('分类管理', categoriesPage, 'bl-link'), button('多选', () => { multi = true; refresh(); }, 'bl-link'));
            if (scope.length) {
                actions.append(button('选范围', () => rangePage(scope), 'bl-link'),
                    button((current ? '扫描本类' : '一键扫描') + (count ? ' · ' + count : ''), () => startScan(state, scope, 'new'), 'bl-main'));
            } else actions.append(el('small', '提取已关闭', 'bl-muted'));
            return;
        }
        const all = matches.length && matches.every(r => selected.has(r.id));
        actions.append(button(all ? '取消全选' : '全选', () => {
            for (const r of matches) all ? selected.delete(r.id) : selected.add(r.id);
            refresh();
        }), el('small','已选 ' + selected.size, 'bl-muted'));
        if (selected.size > 1) actions.append(button('合并', mergePage, 'bl-main'));
        const remove = button('删除', deleteSelected, 'bl-danger');
        remove.disabled = !selected.size;
        actions.append(remove, button('完成', () => { selected.clear(); multi = false; refresh(); }));
    }

    function deleteSelected() {
        const chosen = state.records.filter(r => !r.finished && selected.has(r.id));
        if (!chosen.length || chosen.length !== selected.size) {
            return notice('档案已变化，请重新选择。', true);
        }
        const hidden = chosen.filter(r => !inView(r)).length;
        const locked = chosen.filter(r => r.locked).length;
        const lines = ['删除选中的 ' + chosen.length + ' 条档案？'];
        if (hidden) lines.push('其中 ' + hidden + ' 条不在当前搜索结果里。');
        if (locked) lines.push('其中 ' + locked + ' 条已锁定。');
        lines.push('删除后无法撤销，重扫时可能再次提取。');
        if (!confirm(lines.join('\n'))) return;
        const ids = chosen.map(r => r.id);
        commit(() => manual(state, null, ids), '已删除 ' + ids.length + ' 条档案');
    }

    function refresh() {
        const matches = records();
        const finished = multi ? [] : records(true);
        list.replaceChildren();
        if (!matches.length && !finished.length) {
            const empty = el('div', '', 'bl-empty');
            empty.append(el('div', '✧', 'bl-bloom'), el('strong', query ? '没有找到这份档案' : '故事从这里开花'),
                el('div', query ? '换个词试试' : '扫描剧情，或手写第一份档案。'));
            if (!multi && !query && !active && !state.records.length && canReload(state) && ctx().chatMetadata.integrity) {
                empty.append(button('从当前聊天重新读取档案', reloadPage, 'bl-link'));
            }
            if (!query && !prefs().address && !empty.querySelector('button')) empty.append(button('设置独立 API', settingsPage));
            list.append(empty);
        }
        function addCard(parent, r) {
            const cat = state.categories.find(c => c.id === r.cat);
            const card = el('article');
            const top = line();
            if (multi) {
                const pick = el('input');
                pick.type = 'checkbox';
                pick.checked = selected.has(r.id);
                pick.setAttribute('aria-label', '选择 ' + r.name);
                pick.onchange = () => {
                    if (pick.checked) selected.add(r.id);
                    else selected.delete(r.id);
                    updateActions();
                };
                top.append(pick);
            } else {
                const done = Boolean(r.finished);
                const tick = button('', () => {
                    const offset = list.scrollTop;
                    commit(() => setFinished(state, r.id, !done),
                        done ? '已恢复' : '已结束 · 可在列表下方取消勾选', () => {
                            home();
                            const next = dialog.querySelector('.bl-list');
                            if (next) next.scrollTop = offset;
                        });
                }, 'bl-finish');
                tick.setAttribute('role', 'checkbox');
                tick.setAttribute('aria-checked', String(done));
                tick.setAttribute('aria-label', (done ? '恢复 ' : '标记已结束 ') + r.name);
                tick.title = done ? '恢复' : '标记已结束，停止提取和召回';
                tick.append(el('span', '', 'bl-tick'));
                top.append(tick);
            }
            const details = el('div', '', 'bl-details');
            details.hidden = true;
            const title = button('', () => {
                if (multi) return top.querySelector('input').click();
                if (!details.childElementCount) fillDetails(details, r, cat);
                details.hidden = !details.hidden;
                title.setAttribute('aria-expanded', String(!details.hidden));
            }, 'bl-name');
            if (!current) {
                const shortName = cat.name === '重要约定' ? '约定' : cat.name;
                const badge = el('span', shortName, 'bl-kind');
                badge.title = cat.name;
                badge.setAttribute('aria-label', cat.name);
                title.append(badge);
            }
            const label = el('span', '', 'bl-caption');
            label.append(el('strong', r.name));
            if (r.hint || r.owner) label.append(el('span', '（' + (r.hint || r.owner) + '）', 'bl-hint'));
            title.append(label);
            title.setAttribute('aria-expanded', 'false');
            top.append(title);
            card.append(top, details);
            parent.append(card);
        }
        for (const r of matches.reverse()) addCard(list, r);
        if (finished.length) {
            const fold = el('details', '', 'bl-finished');
            fold.append(el('summary', '已结束 · ' + finished.length));
            const render = () => {
                if (fold.childElementCount === 1) for (const r of finished) addCard(fold, r);
            };
            fold.ontoggle = () => { if (fold.open) render(); };
            if (query.trim()) { render(); fold.open = true; }
            list.append(fold);
        }
        updateActions();
    }
    search.oninput = () => { query = search.value; refresh(); };
    area.append(line(search, button('＋ 新建', () => recordPage(blank(active || state.categories[0].id)))), list, actions);
    refresh();
    if (lastReport) notice(lastReport);
}

function fillDetails(box, r, cat) {
    const meta = [cat.name, r.owner, r.floor == null ? '手写' : '第 ' + r.floor + ' 楼'].filter(Boolean).join(' · ');
    box.append(el('strong', r.name + (r.hint ? '（' + r.hint + '）' : '')),el('small', meta,'bl-muted'));
    for (const [key, value] of [['固定信息',r.fixed],['动态信息',r.dynamic],['关键词',r.keys.join('、')]]) {
        if (value) box.append(el('b',key), el('p',value));
    }
    const preview = el('details');
    preview.append(el('summary','模型读取摘要'),el('p',Array.from(contents(r)).slice(0,cat.limit).join('')));
    if (!r.fixed && !r.dynamic) preview.open = true;
    box.append(preview);
    if (r.finished) {
        box.append(el('small', '已停止提取和召回，取消勾选即可恢复。', 'bl-muted'));
        return;
    }
    const older = versions(state,r.id).slice(1);
    if (older.length) {
        const history = el('details');
        history.append(el('summary','历史版本 · ' + older.length));
        for (const v of older) {
            history.append(el('b', v.name + ' · ' + (v.floor == null ? '手写' : '第 ' + v.floor + ' 楼')),
                el('p',unique([v.fixed,v.dynamic,v.summary]).join('\n')),
                button('以此版编辑', () => recordPage({ ...v, id:r.id, cat:r.cat })));
        }
        box.append(history);
    }
    const lock = button(r.locked ? '解锁' : '锁定', () => commit(() => state.log.push({lockId:r.id,locked:!r.locked})));
    box.append(line(button('编辑', () => recordPage(r)), lock, button('删除', () => deleteRecord(r), 'bl-danger')));
}

function deleteRecord(r) {
    if (confirm('删除「' + r.name + '」？')) commit(() => manual(state, null, [r.id]),'已删除');
}

function recordPage(original, merged = []) {
    const exists = state.records.some(r => r.id === original.id);
    const area = screen(merged.length ? '合并档案' : exists ? '编辑档案' : '新建档案');
    const cat = choice(area, '所属分类', state.categories.map(c => [c.id, c.name]), original.cat);
    const name = field(area, '名称', original.name);
    const hintText = field(area, '括号短注', original.hint, 'text', '身份、用途或进展');
    const keys = field(area, '触发关键词 · 名称会自动加入', original.keys.join('，'), 'text', '多个词用逗号分开');
    const owner = field(area, '持有人 / 归属', original.owner);
    const fixed = field(area, '固定信息', original.fixed, 'area');
    const dynamic = field(area, '动态信息', original.dynamic, 'area');
    const summary = field(area, '模型读取摘要 · 留空时合并上面两栏', original.summary, 'area');
    area.append(button('用固定和动态信息重写摘要', () => {
        summary.value = [fixed.value.trim(), dynamic.value.trim()].filter(Boolean).join('\n');
        size();
    }));
    const hint = el('small', '', 'bl-muted');
    function size() {
        const limit = state.categories.find(c => c.id === cat.value).limit;
        const length = Array.from(summary.value.trim() || [fixed.value.trim(), dynamic.value.trim()].filter(Boolean).join('\n')).length;
        hint.textContent = length + ' / ' + limit + ' 字' + (length > limit ? '，超出部分仅保留在档案里' : '');
    }
    area.append(hint);
    for (const input of [cat, fixed, dynamic, summary]) input.oninput = size;
    size();
    const initialSummary = summary.value;
    const locked = toggle(area, '锁定档案，扫描时跳过', original.locked);
    const actions = line(button('保存档案', () => commit(() => {
        const r = { ...original, hint: hintText.value.trim(), name: name.value.trim(), cat: cat.value, keys: keywords(keys.value), owner: owner.value.trim(),
            fixed: fixed.value.trim(), dynamic: dynamic.value.trim(), summary: summary.value.trim(), locked: locked.checked };
        if (initialSummary === summary.value && (r.fixed !== original.fixed || r.dynamic !== original.dynamic)) r.summary = '';
        if (!r.name || !(r.fixed || r.dynamic || r.summary)) throw Error('请填写名称和档案内容。');
        if (state.records.some(x => x.id !== r.id && !merged.includes(x.id) && x.cat === r.cat && x.name === r.name)) throw Error('同类已有同名档案，请同时查看「已结束」。');
        manual(state, r, merged.filter(id => id !== r.id));
        active = r.cat;
        query = '';
        selected.clear();
    }), 'bl-main'));
    if (exists && !merged.length) actions.prepend(button('删除', () => deleteRecord(original), 'bl-danger'));
    area.append(actions);
}

function mergePage() {
    const rows = state.records.filter(r => selected.has(r.id));
    if (rows.some(r => r.cat !== rows[0].cat || r.locked)) return notice('请选择同一分类下未锁定的档案。', true);
    const merged = copy(rows[0]);
    merged.keys = unique(rows.flatMap(r => [r.name, ...r.keys]));
    for (const key of ['fixed', 'dynamic', 'summary']) merged[key] = unique(rows.map(r => r[key])).join('\n');
    recordPage(merged, [...selected]);
}

function categoriesPage() {
    const area = screen('分类管理');
    area.append(el('p', '开关只控制提取。点分类名设置提取原则和读取方式。', 'bl-muted'));
    for (const c of state.categories) {
        const row = line(button(c.name, () => categoryPage(c), 'bl-link'));
        scanToggle(row, c, categoriesPage);
        area.append(row);
    }
    area.append(button('＋ 添加分类', () => categoryPage(category()), 'bl-main'));
    const config = prefs();
    const packs = config.packs ??= [];
    area.append(el('h3','跨聊天模板'), el('small','只包含分类规则。套用时更新同名分类、添加新分类，保留其他分类和全部档案。','bl-muted'));
    const name = field(area,'整套模板名称','','text','输入名称后存为模板');
    const apply = list => {
        const imported = rules(list);
        if (!confirm('套用 ' + imported.length + ' 个分类？同名分类的规则和开关将更新。')) return;
        commit(() => applyRules(state,imported),'已套用分类模板');
    };
    const file = el('input');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.hidden = true;
    file.onchange = async () => {
        const f = file.files[0];
        if (!f) return;
        file.value = '';
        try {
            if (f.size > 1048576) throw Error('模板不能超过 1 MB。');
            const data = JSON.parse(await f.text());
            if (!file.isConnected || !dialog?.open) return;
            if (data?.format !== 'bloom-rules-v2') throw Error('请选择开花啦导出的分类模板。');
            apply(data.categories);
        } catch (e) { notice(e instanceof SyntaxError ? 'JSON 格式有误' : e.message,true); }
    };
    area.append(file,line(button('保存模板', () => {
        const title = name.value.trim();
        if (!title) return notice('请填写整套模板名称。',true);
        const old = packs.find(p => p.name === title);
        if (old && !confirm('更新已有模板「' + title + '」？')) return;
        const item = {name:title, categories:rules(state.categories)};
        if (old) Object.assign(old,item);
        else packs.push(item);
        ctx().saveSettingsDebounced();
        categoriesPage();
        notice('已存为跨聊天模板');
    }), button('导入 JSON', () => file.click()),button('导出 JSON', () => {
        const json = JSON.stringify({format:'bloom-rules-v2',categories:rules(state.categories)},null,2);
        const a = el('a');
        a.href = URL.createObjectURL(new Blob([json],{type:'application/json'}));
        a.download = 'Bloom-rules.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href),30000);
    })));
    for (const group of [packs,config.templates ?? []]) {
        if (group.length) area.append(el('h3',group === packs ? '整套模板' : '单类模板'));
        for (const item of group) {
            area.append(line(el('span',item.name),button('套用', () => apply(item.categories ?? [item])),
                button('删除', () => {
                    if (!confirm('删除模板「' + item.name + '」？')) return;
                    group.splice(group.indexOf(item),1);
                    ctx().saveSettingsDebounced();
                    categoriesPage();
                })));
        }
    }
}

function categoryPage(c) {
    const exists = state.categories.includes(c);
    const area = screen(exists ? '提取原则' : '添加分类');
    const name = field(area,'分类名称',c.name);
    const prompt = field(area,'提取原则',c.prompt,'area','提取哪些信息？一份档案对应什么？');
    const enabled = toggle(area,'启用提取',c.enabled);
    const read = choice(area,'模型读取',[['match','按需 · 匹配最近剧情'],['always','常驻 · 优先读取'],['off','仅存档 · 不发给剧情模型']],c.read);
    const more = el('details','','bl-more');
    more.append(el('summary','更新原则、展示与读取设置'));
    const update = field(more,'更新原则',c.update,'area');
    const hint = field(more,'展示格式 · 名称（括号内显示什么）',c.hint);
    const keys = field(more,'该类通用触发词 · 逗号分隔',c.keys.join('，'));
    const depth = field(more,'插入深度 · 0 为消息末尾',c.depth,'number');
    const order = field(more,'同等条件下的顺序 · 数字小优先',c.order,'number');
    const limit = field(more,'单份摘要上限（字）',c.limit,'number');
    const template = toggle(more,'另存为跨聊天单类模板（覆盖同名）',false);
    area.append(more);
    const actions = line(button('保存分类', () => commit(() => {
        const updated = rule({ name:name.value, prompt:prompt.value, read:read.value,
            enabled:enabled.checked, update:update.value, hint:hint.value, keys:keywords(keys.value),
            depth:integer(depth,0,999), order:integer(order,0,99999), limit:integer(limit,1,10000) }, c.id);
        const list = state.categories.filter(x => x.id !== c.id);
        rules([...list,updated]);
        if (template.checked) {
            prefs().templates = [...(prefs().templates ?? []).filter(t => t.name !== updated.name),copy(updated)];
            ctx().saveSettingsDebounced();
        }
        if (exists) Object.assign(c,updated);
        else state.categories.push(updated);
        active = c.id;
        query = '';
    }), 'bl-main'));
    if (exists) actions.prepend(button('删除分类', () => {
        if (state.categories.length === 1 || state.records.some(r => r.cat === c.id)) return notice('至少保留一类，删除前请先处理该类档案，包括已结束的条目。',true);
        if (confirm('删除空分类「' + c.name + '」？')) commit(() => {
            state.categories.splice(state.categories.indexOf(c),1);
        });
    },'bl-danger'));
    area.append(actions);
}

function reloadPage() {
    const original = state;
    const panel = dialog;
    return run(async () => {
        notice('正在读取这段聊天保存的档案…');
        const stored = await reloadStored(original);
        if (!bloomEnabled() || panel !== dialog || state !== original) return;
        if (!stored) return notice('这段聊天里没有找到可重新读取的档案。');
        state = stored;
        lastReport = query = active = '';
        selected.clear();
        home();
        notice('已从当前聊天重新读取档案。');
    });
}

function settingsPage() {
    if (busy) return;
    const area = screen('设置');
    const config = prefs();
    area.append(el('h3', '独立 API · OpenAI 兼容'));
    const address = field(area, '基础地址', config.address, 'url', 'https://…/v1');
    const token = field(area, 'API Key', '', 'password', '填写独立接口密钥');
    token.autocomplete = 'new-password';
    const keep = toggle(area, '在这台设备记住密钥', false);
    const hint = el('small', '', 'bl-muted');
    area.append(hint);
    keep.disabled = !canRemember();
    function describeKey() {
        hint.textContent = keep.disabled ? '仅本次使用。请用 localhost 或 HTTPS 打开酒馆，并允许网站存储。'
            : keep.checked ? '保存在这个浏览器。取消勾选并保存，可清除本机记录。'
            : '仅本次使用，刷新后需要重新填写。';
    }
    describeKey();
    // Never put a stored token in a form field. A blank field reuses it only
    // for the exact configured API base. Ignore late reads after user edits.
    let edited = false;
    const ready = keyFor(address.value).then(key => {
        if (!key || edited || !token.isConnected) return;
        keep.checked = Boolean(config.keySlot && !hasSessionKey(config));
        token.placeholder = keep.checked ? '本机已记住 · 留空保留' : '本次已填写 · 留空保留';
        describeKey();
    }).catch(error => {
        if (!edited && token.isConnected) notice(explain(error), true);
    });
    const model = field(area, '模型名称', config.model, 'text', '直接输入或获取模型后选择');
    const models = el('div', '', 'bl-models');
    const fetchButton = button('获取模型', async () => {
        const base = address.value;
        const typed = token.value.trim();
        fetchButton.disabled = true;
        models.replaceChildren();
        try {
            const key = typed || await keyFor(baseUrl(base));
            if (!token.isConnected || address.value !== base || token.value.trim() !== typed) return;
            const ids = await api(base, key);
            if (!token.isConnected || address.value !== base || token.value.trim() !== typed) return;
            const filter = field(models, '搜索模型', '', 'search');
            const list = el('div', '', 'bl-list');
            const show = () => {
                const words = filter.value.trim().toLowerCase().split(/\s+/);
                const found = ids.filter(id => words.every(word => id.toLowerCase().includes(word)));
                list.replaceChildren(...found.map(id => button(id, () => {
                    model.value = id;
                    models.replaceChildren();
                })));
            };
            filter.oninput = show;
            models.append(list);
            show();
        } catch (error) {
            if (token.isConnected) notice(explain(error), true);
        } finally { fetchButton.disabled = false; }
    });
    address.oninput = () => {
        edited = true;
        token.value = '';
        token.placeholder = '填写独立接口密钥';
        models.replaceChildren();
    };
    keep.onchange = () => { edited = true; describeKey(); };
    token.oninput = () => models.replaceChildren();
    area.append(fetchButton, models, el('h3', '当前聊天'));
    const automatic = toggle(area, '自动扫描最近一组未扫楼层（不补扫旧楼）', state.auto);
    const interval = field(area, '间隔 · 按可读楼层计', state.interval, 'number');
    const batchSize = field(area,'每批最多扫描楼数',state.batchSize,'number');
    const plain = toggle(area,'没有 <content> 时也读取普通角色正文',state.plain);
    area.append(el('small','扫描会向独立接口发送所选楼层、角色和玩家名、开启提取的相关分类规则及档案。自动扫描可能产生费用。','bl-muted'));
    area.append(el('h3','模型直读 · 聊天补全'));
    if (state.legacy) area.append(el('p','旧世界书仍保留。请先停用书中由开花啦写入的条目，再开启直读，避免重复。','bl-warning'));
    const direct = toggle(area,'生成前自动带入档案',state.direct);
    const lookback = field(area,'按需匹配最近几层正文',state.lookback,'number');
    const budget = field(area,'每次读取总字数上限（超限跳过整条）',state.budget,'number');
    const preview = el('div');
    area.append(button('预览已保存的读取设置', () => {
        if (preview.childElementCount) return preview.replaceChildren();
        previewPage(preview);
    }),preview);
    area.append(button('保存设置', () => commit(async () => {
        const base = address.value.trim() ? baseUrl(address.value) : '';
        const settings = { auto:automatic.checked, interval:integer(interval,1,10000), batchSize:integer(batchSize,1,100),
            plain:plain.checked, direct:direct.checked, lookback:integer(lookback,1,200), budget:integer(budget,100,100000) };
        const original = state;
        await ready;
        const key = token.value.trim() || await keyFor(base);
        check(original);
        if (settings.auto && (!base || !model.value.trim() || !key)) throw Error('请先配置独立 API。');
        await remember(base, key, model.value.trim(), keep.checked);
        Object.assign(original, settings);
    }), 'bl-main'));
}

function previewPage(area) {
    const rows = rowsNow();
    sync(state);
    const blocks = contextBlocks(state,rows);
    if (!blocks.length) area.append(el('p',state.direct ? '当前没有符合条件且在字数上限内的档案。' : '模型直读已暂停。'));
    for (const b of blocks) area.append(el('h3','深度 ' + b.depth),el('p',b.content));
}

function rangePage(scope) {
    const area = screen('扫描范围');
    const rows = rowsNow();
    area.append(el('p', scope.map(c => c.name).join(' · ') || '请先开启分类'));
    const range = choice(area, '按酒馆原楼号选择', [['new', '未扫及有变化的楼层'], ['recent', '最近 N 个可读楼层'], ['span', '指定楼号区间'], ['all', '全部可读楼层']], 'new');
    const recent = field(area, '最近几楼', 5, 'number');
    const from = field(area, '起始楼号', rows[0]?.n ?? 0, 'number');
    const to = field(area, '结束楼号', rows.at(-1)?.n ?? 0, 'number');
    range.onchange = () => {
        recent.parentElement.hidden = range.value !== 'recent';
        from.parentElement.hidden = to.parentElement.hidden = range.value !== 'span';
    };
    range.onchange();
    area.append(el('p', '优先读 <content> 正文，跳过隐藏和系统消息。回扫旧楼时请核对最新状态。', 'bl-muted'));
    area.append(button('开始扫描', () => {
        try {
            let chosen = range.value;
            if (chosen === 'recent') chosen = new Set(rows.slice(-integer(recent, 1, 100000)).map(r => r.n));
            if (chosen === 'span') {
                const start = integer(from, 0, ctx().chat.length - 1);
                const end = integer(to, start, ctx().chat.length - 1);
                chosen = new Set(rows.filter(r => r.n >= start && r.n <= end).map(r => r.n));
            }
            startScan(state, scope, chosen);
        } catch (error) { notice(explain(error), true); }
    }, 'bl-main'));
}

async function startScan(original, scope, range, automatic = false) {
    if (!bloomEnabled()) return;
    scope = scope.filter(c => c.enabled);
    if (!scope.length) return notice('请先开启要扫描的分类。',true);
    const { address, model } = prefs();
    let key;
    try {
        key = await keyFor(address);
        check(original);
    } catch (error) { return notice(explain(error), true); }
    if (!bloomEnabled() || busy) return;
    if (!address || !model || !key) {
        if (!automatic) settingsPage();
        return notice('请先填写独立接口、密钥和模型。',true);
    }
    if (saveWarning(original)) return notice(saveWarning(original), true);
    return run(async () => {
        check(original);
        const rows = rowsNow(original);
        sync(original);
        const work = automatic ? jobs(original,rows.filter(r => range.has(r.n)),scope,'new')
            : jobs(original,rows,scope,range);
        if (!work.length) return notice('这个范围没有待扫描的可读楼层。');
        const size = original.batchSize;
        const total = Math.ceil(work.length / size);
        if (!automatic && total > 1 && !confirm('扫描 ' + work.length + ' 楼，分 ' + total + ' 次请求独立接口。每批成功后保存，继续吗？')) return;
        const controller = new AbortController();
        currentScan = controller;
        let done = 0;
        const changed = new Set();
        const before = new Set(original.records.map(r => r.id));
        if (dialog) dialog.querySelector('.bl-stop').hidden = false;
        try {
            for (let i = 0; i < work.length; i += size) {
                const part = work.slice(i,i+size);
                notice('正在扫描第 ' + (i / size + 1) + ' / ' + total + ' 批 · 已处理 ' + done + ' 楼');
                const timeout = setTimeout(() => controller.abort(),180000);
                let answer;
                try {
                    answer = await api(address,key,model,messages(original,scope,part,ctx()),controller.signal);
                } finally { clearTimeout(timeout); }
                check(original);
                controller.signal.throwIfAborted();
                const latest = new Map(rowsNow(original).map(r => [r.n,r.stamp]));
                if (rows.some(r => latest.get(r.n) !== r.stamp)) throw Error('扫描期间剧情有改动，请重新扫描。');
                const result = applyScan(original,rows,part,answer);
                Object.assign(original,result.next);
                await save(original, i + size >= work.length);
                if (saveWarning(original)) throw Error('本批扫描已完成，' + saveWarning(original));
                done += part.length;
                for (const id of result.changed) changed.add(id);
                controller.signal.throwIfAborted();
            }
        } catch (e) {
            throw Error(explain(e) + (done ? ' 已处理前 ' + done + ' 楼。' : ''));
        } finally {
            currentScan = null;
            if (dialog && state === original) {
                query = '';
                selected.clear();
                lastReport = '';
                home();
            }
        }
        const added = [...changed].filter(id => !before.has(id)).length;
        const report = '已扫 ' + done + ' 楼 · 新增 ' + added + ' · 修改 ' + (changed.size - added);
        if (dialog && state === original) notice(lastReport = report);
        else window.toastr?.success(report,'开花啦');
    });
}

function scheduleScan() {
    clearTimeout(autoTimer);
    if (!bloomEnabled()) return;
    autoTimer = setTimeout(() => {
        if (!bloomEnabled()) return;
        const book = ctx().chatMetadata?.bloomArchive;
        if (!book || saveWarning(book) || book.schema !== 3 || !book.auto || book.owner !== owner() || busy || (dialog && mode !== '档案')) return;
        const rows = rowsNow(book);
        sync(book);
        const scope = book.categories.filter(cat => cat.enabled);
        const recent = rows.slice(-book.interval);
        if (jobs(book, recent, scope, 'new').length >= book.interval) {
            startScan(book, scope, new Set(recent.map(r => r.n)), true);
        }
    }, 900);
}

function open() {
    if (dialog?.open) return;
    if (busy && !currentScan) return window.toastr?.info('正在处理上一项操作，请稍候。', '开花啦');
    state = currentScan ? ctx().chatMetadata?.bloomArchive : archive();
    query = active = lastReport = '';
    selected.clear();
    const shell = el('dialog', '', 'bl-shell');
    dialog = shell;
    // Pick up the active chat theme, including themes scoped to message paragraphs.
    const sample = document.querySelector('#chat .mes:not(.is_system) .mes_text p')
        ?? document.querySelector('#chat .mes_text');
    if (sample) {
        const font = getComputedStyle(sample);
        shell.style.setProperty('--bl-family', font.fontFamily);
        shell.style.setProperty('--bl-size', font.fontSize);
        shell.style.setProperty('--bl-spacing', font.letterSpacing);
    }
    shell.setAttribute('aria-label', '开花啦 · 剧情档案');
    const header = el('header');
    const back = button('‹ 返回', () => { if (!busy) home(); }, 'bl-back');
    const stop = button('停止', () => currentScan?.abort(), 'bl-stop');
    stop.hidden = !currentScan;
    const power = switchButton('开花啦总开关', bloomEnabled(), togglePower);
    power.classList.add('bl-power');
    power.title = '所有聊天的提取和召回';
    const closeButton = button('×', () => shell.close(), 'bl-close');
    closeButton.setAttribute('aria-label', '关闭');
    const star = el('span', '✦', 'bl-flower');
    star.setAttribute('aria-hidden', 'true');
    header.append(back, star, el('strong', '开花啦', 'bl-title'), power, stop,
        button('设置', settingsPage, 'bl-settings'), closeButton);
    const bar = el('div', '', 'bl-notice');
    bar.setAttribute('role', 'status');
    shell.append(header, el('fieldset'), bar);
    shell.addEventListener('close', () => {
        shell.remove();
        if (dialog === shell) dialog = null;
    }, { once: true });
    document.body.append(shell);
    home();
    shell.querySelector('fieldset').disabled = busy;
    shell.showModal();
    if (currentScan) notice('正在扫描…');
    if (!ctx().eventTypes.CHAT_COMPLETION_PROMPT_READY) notice('当前酒馆缺少聊天补全读取接口。',true);
}

function init() {
    const menu = document.querySelector('#extensionsMenu');
    if (document.getElementById('bloom_archive')) return;
    if (!menu) {
        const observer = new MutationObserver(() => {
            if (!document.querySelector('#extensionsMenu')) return;
            observer.disconnect();
            init();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        return;
    }
    const entry = el('div', '', 'list-group-item flex-container flexGap5 interactable');
    entry.id = 'bloom_archive';
    entry.setAttribute('role', 'button');
    entry.tabIndex = 0;
    entry.append(el('i', '', 'fa-solid fa-seedling extensionsMenuExtensionButton'), el('span', '开花啦 · 剧情档案'));
    entry.onclick = open;
    entry.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            open();
        }
    };
    menu.append(entry);
    const { eventSource, eventTypes } = ctx();
    if (eventTypes.CHAT_COMPLETION_PROMPT_READY) eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, onPrompt);
    for (const type of [eventTypes.MESSAGE_DELETED,eventTypes.MESSAGE_SWIPED,eventTypes.MESSAGE_EDITED].filter(Boolean)) {
        eventSource.on(type, () => {
            currentScan?.abort();
            if (bloomEnabled() && dialog?.open && mode === '档案' && !busy && state === ctx().chatMetadata?.bloomArchive) home();
        });
    }
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        clearTimeout(autoTimer);
        currentScan?.abort();
        dialog?.close();
        if (ctx().chatMetadata?.bloomArchive) archive();
    });
    eventSource.on(eventTypes.GENERATION_ENDED, scheduleScan);
    if (ctx().chatMetadata?.bloomArchive && owner()) archive();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
