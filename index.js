import { uid, copy, category, blank, floors, jobs, messages, applyScan, keywords, unique, status, publication } from './archive.js';
import { ctx, owner, archive, check, save, prefs, publish, api, keyFor, remember, baseUrl, setTarget } from './tavern.js';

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
    dialog.querySelector('.bl-title').textContent = title === '档案' ? '开花啦' : title;
    dialog.querySelector('.bl-back').hidden = title === '档案';
    dialog.querySelector('.bl-settings').hidden = title !== '档案';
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

function pendingIds() {
    const pending = state.records.filter(r => status(state, r) !== '已注入').map(r => r.id);
    const removed = state.published.filter(p => !state.records.some(r => r.id === p.id));
    return pending.concat(removed.map(p => p.id));
}

function commit(edit, message = '已保存') {
    const original = state;
    return run(async () => {
        check(original);
        edit();
        await save(original);
        if (dialog && state === original) {
            home();
            notice(message);
        }
    });
}

function inject(ids) {
    const original = state;
    run(async () => {
        if (!ids.length) throw Error('请先选择档案。');
        const removed = ids.filter(id => !original.records.some(r => r.id === id));
        if (removed.length && !confirm('将同时从目标书移除 ' + removed.length + ' 份已删除或合并的旧档案，继续吗？')) return;
        notice('正在写入世界书…');
        if (!await publish(original, ids, false)) return notice('已取消');
        if (dialog && state === original) {
            selected.clear();
            home();
            notice('已注入「' + original.target + '」');
        }
    });
}

function home() {
    if (!dialog || !state || currentScan) return;
    const area = screen('档案');
    const tabs = el('div', '', 'bl-tabs');
    if (!state.categories.some(c => c.id === active)) active = '';
    for (const c of [{ id: '', name: '全部' }, ...state.categories]) {
        const tab = button(c.name, () => {
            active = c.id;
            query = '';
            home();
        }, active === c.id ? 'bl-active' : '');
        tabs.append(tab);
    }
    area.append(tabs);
    tabs.querySelector('.bl-active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const current = state.categories.find(c => c.id === active);
    const scope = current ? [current] : state.categories.filter(c => c.enabled);
    const count = jobs(state, floors(ctx().chat), scope, 'new').length;
    const scan = line(
        el('span', '待扫 ' + count + ' 楼', 'bl-muted'),
        button('选范围', () => rangePage(scope)),
        button(current ? '扫描本类' : '一键扫描', () => startScan(state, scope, 'new'), 'bl-main'),
    );
    const search = el('input');
    search.type = 'search';
    search.placeholder = '搜名字、关系、地点…';
    search.value = query;
    search.setAttribute('aria-label', '搜索档案');
    const list = el('div', '', 'bl-list');
    const actions = el('div', '', 'bl-actions');
    const records = () => state.records.filter(r => (!active || active === r.cat) &&
        [r.name, r.owner, r.fixed, r.dynamic, r.summary, ...r.keys].join(' ').toLowerCase().includes(query.trim().toLowerCase()));

    function updateActions() {
        const pending = pendingIds();
        const rows = records();
        const all = rows.length && rows.every(r => selected.has(r.id));
        actions.replaceChildren(button(all ? '取消本页' : '全选本页', () => {
            for (const r of rows) all ? selected.delete(r.id) : selected.add(r.id);
            refresh();
        }));
        if (selected.size) {
            actions.append(button('清空选择', () => { selected.clear(); refresh(); }));
            if (selected.size > 1) actions.append(button('合并', mergePage));
            actions.append(button('注入所选 ' + selected.size, () => inject([...selected]), 'bl-main'));
        } else {
            const send = button('全部注入 · ' + pending.length, () => inject(pending), 'bl-main');
            send.disabled = !pending.length;
            actions.append(button('分类管理', categoriesPage), send);
        }
    }

    function refresh() {
        const rows = records();
        list.replaceChildren();
        if (!rows.length) {
            const empty = el('div', '', 'bl-empty');
            empty.append(el('div', '✿', 'bl-bloom'), el('strong', query ? '没有找到这份档案' : '故事从这里开花'),
                el('div', query ? '换个词试试' : '扫描剧情，或手写第一份档案。'));
            if (!query && !prefs().address) empty.append(button('设置独立 API', settingsPage));
            list.append(empty);
        }
        for (const r of [...rows].reverse()) {
            const cat = state.categories.find(c => c.id === r.cat);
            const card = el('article');
            const pick = el('input');
            pick.type = 'checkbox';
            pick.checked = selected.has(r.id);
            pick.setAttribute('aria-label', '选择 ' + r.name);
            pick.onchange = () => {
                if (pick.checked) selected.add(r.id);
                else selected.delete(r.id);
                updateActions();
            };
            const details = el('div', '', 'bl-details');
            details.hidden = true;
            const title = button(r.name, () => { details.hidden = !details.hidden; }, 'bl-name');
            const flag = status(state, r);
            const badge = el('small', flag, flag === '已注入' ? 'bl-done' : 'bl-new');
            const lock = button(r.locked ? '已锁' : '锁定', () => commit(() => { r.locked = !r.locked; }));
            lock.setAttribute('aria-pressed', String(r.locked));
            const subtitle = [cat.name, r.owner, r.floor === null ? '手写' : '第 ' + r.floor + ' 楼'].filter(Boolean).join(' · ');
            card.append(line(pick, title, badge, lock), el('small', subtitle, 'bl-muted'));
            const preview = el('p', r.summary || r.fixed || r.dynamic, 'bl-preview');
            preview.onclick = title.onclick;
            card.append(preview);
            const previewEntry = publication(r, cat);
            for (const [label, value] of [['关键词', previewEntry.keys.join('、')], ['固定信息', r.fixed], ['动态信息', r.dynamic], ['注入预览', previewEntry.content], ['上次内容', r.previous?.summary]]) {
                if (value) details.append(el('b', label), el('p', value));
            }
            details.append(line(button('编辑档案', () => recordPage(r)), button('注入', () => inject([r.id]), 'bl-main')));
            card.append(details);
            list.append(card);
        }
        updateActions();
    }

    search.oninput = () => { query = search.value; refresh(); };
    area.append(scan, line(search, button('＋ 新建', () => recordPage(blank(active || state.categories[0].id)))), list, actions);
    refresh();
    if (lastReport) notice(lastReport);
}

function recordPage(original, merged = []) {
    const exists = state.records.some(r => r.id === original.id);
    const area = screen(merged.length ? '合并档案' : exists ? '编辑档案' : '新建档案');
    const cat = choice(area, '所属分类', state.categories.map(c => [c.id, c.name]), original.cat);
    const name = field(area, '名称', original.name);
    const keys = field(area, '触发关键词 · 名称会自动加入', original.keys.join('，'), 'text', '多个词用逗号分开');
    const owner = field(area, '持有人 / 归属', original.owner);
    const fixed = field(area, '固定信息', original.fixed, 'area');
    const dynamic = field(area, '动态信息', original.dynamic, 'area');
    const summary = field(area, '注入正文 · 留空时合并上面两栏', original.summary, 'area');
    area.append(button('用固定和动态信息重写正文', () => {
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
    const locked = toggle(area, '锁定档案，扫描时跳过', original.locked);
    const actions = line(button('保存档案', () => commit(() => {
        const r = { ...original, name: name.value.trim(), cat: cat.value, keys: keywords(keys.value), owner: owner.value.trim(),
            fixed: fixed.value.trim(), dynamic: dynamic.value.trim(), summary: summary.value.trim(), locked: locked.checked };
        if (!r.name || !(r.fixed || r.dynamic || r.summary)) throw Error('请填写名称和档案内容。');
        if (state.records.some(x => x.id !== r.id && !merged.includes(x.id) && x.cat === r.cat && x.name === r.name)) throw Error('同类已有同名档案。');
        state.records = state.records.filter(x => x.id !== r.id && !merged.includes(x.id));
        state.records.push(r);
        active = r.cat;
        query = '';
        selected.clear();
    }), 'bl-main'));
    if (exists && !merged.length) actions.prepend(button('删除', () => {
        if (confirm('删除这份档案？已注入的内容会在下次「全部注入」确认后移除。')) commit(() => {
            state.records = state.records.filter(x => x.id !== original.id);
            selected.delete(original.id);
        });
    }, 'bl-danger'));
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
    area.append(el('p', '开关控制一键扫描和自动扫描。单独扫描可以随时使用。', 'bl-muted'));
    for (const cat of state.categories) {
        const row = line();
        const enabled = toggle(row, cat.name, cat.enabled);
        enabled.onchange = () => run(async () => {
            check(state);
            cat.enabled = enabled.checked;
            await save(state);
        });
        row.append(button('编辑', () => categoryPage(cat)));
        area.append(row);
    }
    area.append(button('＋ 添加分类', () => categoryPage(category()), 'bl-main'));
    const templates = prefs().templates;
    if (templates.length) area.append(el('h3', '我的分类模板'));
    for (const item of templates) {
        area.append(line(el('span', item.name), button('套用', () => categoryPage({ ...copy(item), id: uid() })),
            button('删除模板', () => {
                if (!confirm('删除模板「' + item.name + '」？')) return;
                templates.splice(templates.indexOf(item), 1);
                ctx().saveSettingsDebounced();
                categoriesPage();
            })));
    }
}

function categoryPage(c) {
    const area = screen('分类设置');
    const name = field(area, '分类名', c.name);
    const prompt = field(area, '提取要求与档案格式', c.prompt, 'area', '例如每部戏一份，记录剧名、角色、导演和拍摄进度');
    const group = choice(area, '世界书条目', [['one', '每份档案一条'], ['all', '整个分类合并一条'], ['owner', '按持有人合并']], c.mode);
    const blue = toggle(area, '蓝灯常驻 · 关闭时用关键词触发', c.blue);
    const keys = field(area, '附加关键词', c.keys.join('，'));
    const pos = choice(area, '插入位置', ['角色定义之前', '角色定义之后', '作者注上方', '作者注下方', '指定深度', '示例消息之前', '示例消息之后'].map((t, i) => [i, t]), c.position);
    const depth = field(area, '深度', c.depth, 'number');
    const order = field(area, '顺序', c.order, 'number');
    const limit = field(area, '每份注入正文上限（字）', c.limit, 'number');
    const template = toggle(area, '另存为跨聊天模板（同名时更新）', false);
    const actions = line(button('保存分类', () => commit(() => {
        const updated = { ...c, name: name.value.trim(), prompt: prompt.value.trim(), mode: group.value, blue: blue.checked,
            keys: keywords(keys.value), position: Number(pos.value), depth: integer(depth, 0, 999), order: integer(order, 0, 99999), limit: integer(limit, 1, 10000) };
        if (!updated.name || !updated.prompt) throw Error('请填写分类名与提取要求。');
        if (state.categories.some(x => x.name === updated.name && x.id !== c.id)) throw Error('已有这个分类，请换一个名称。');
        if (template.checked) {
            prefs().templates = [...prefs().templates.filter(t => t.name !== updated.name), copy(updated)];
            ctx().saveSettingsDebounced();
        }
        if (state.categories.includes(c)) Object.assign(c, updated);
        else state.categories.push(updated);
        active = c.id;
        query = '';
    }), 'bl-main'));
    if (state.categories.includes(c)) actions.prepend(button('删除分类', () => {
        if (state.categories.length === 1 || state.records.some(r => r.cat === c.id)) return notice('至少保留一类，删除前先移出该类档案。', true);
        if (confirm('删除空分类「' + c.name + '」？')) commit(() => {
            state.categories.splice(state.categories.indexOf(c), 1);
            delete state.seen[c.id];
        });
    }, 'bl-danger'));
    area.append(actions);
}

function settingsPage() {
    if (busy) return;
    const area = screen('设置');
    const config = prefs();
    area.append(el('h3', '独立 API · OpenAI 兼容'));
    const address = field(area, '基础地址', config.address, 'url', 'https://…/v1');
    const token = field(area, 'API Key · 刷新页面后重新填写', keyFor(address.value), 'password');
    const model = field(area, '模型名称', config.model, 'text', '直接输入或获取模型后选择');
    const models = el('div', '', 'bl-models');
    const fetchButton = button('获取模型', async () => {
        const base = address.value;
        const key = token.value.trim();
        fetchButton.disabled = true;
        models.replaceChildren();
        try {
            const ids = await api(base, key);
            if (!area.isConnected || address.value !== base || token.value.trim() !== key) return;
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
            if (area.isConnected) notice(explain(error), true);
        } finally { fetchButton.disabled = false; }
    });
    address.oninput = () => { token.value = ''; models.replaceChildren(); };
    token.oninput = () => models.replaceChildren();
    area.append(fetchButton, models, el('h3', '当前聊天'));
    const automatic = toggle(area, '每隔指定楼层自动扫描', state.auto);
    const interval = field(area, '间隔 · 按可读楼层计', state.interval, 'number');
    const injectAfter = toggle(area, '扫描后自动注入本次新增或修改的档案', state.inject);
    const names = unique([...(ctx().getWorldInfoNames?.() ?? []), ctx().chatMetadata.world_info, state.target]);
    const target = choice(area, '目标世界书', [['', '首次注入时新建专属世界书'], ...names.map(n => [n, n])], state.target);
    const bind = toggle(area, '注入时绑定到当前聊天', state.bind);
    bind.disabled = !target.value;
    target.onchange = () => {
        bind.disabled = !target.value;
        if (bind.disabled) bind.checked = true;
    };
    area.append(el('p', '扫描会将选中范围内的玩家消息、角色正文和相关旧档案发给独立接口。切换目标后，旧书保留原内容。', 'bl-muted'));
    area.append(button('保存设置', () => commit(() => {
        const base = address.value.trim() ? baseUrl(address.value) : '';
        const every = integer(interval, 1, 10000);
        if (automatic.checked && (!base || !model.value.trim() || !token.value.trim())) throw Error('请先配置独立 API。');
        setTarget(state, target.value);
        remember(base, token.value.trim(), model.value.trim());
        Object.assign(state, { target: target.value, bind: bind.checked, auto: automatic.checked, interval: every, inject: injectAfter.checked });
    }), 'bl-main'));
}

function rangePage(scope) {
    const area = screen('扫描范围');
    const rows = floors(ctx().chat);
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
    area.append(el('p', '读玩家消息和角色 <content> 正文，跳过隐藏楼层。重新扫旧楼时，请留意人物和物品的最新状态。', 'bl-muted'));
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

function startScan(original, scope, range, automatic = false) {
    if (!scope.length) return notice('请先开启要扫描的分类。', true);
    const { address, model } = prefs();
    if (!address || !model || !keyFor(address)) {
        if (!automatic) settingsPage();
        return notice('请先填写独立接口、密钥和模型。', true);
    }
    return run(async () => {
        check(original);
        const rows = floors(ctx().chat);
        const work = jobs(original, rows, scope, range);
        if (!work.length) return notice('这个范围没有待扫描的可读楼层。');
        const controller = new AbortController();
        currentScan = controller;
        const timeout = setTimeout(() => controller.abort(), 180000);
        if (dialog) dialog.querySelector('.bl-stop').hidden = false;
        notice('正在读 ' + work.length + ' 楼剧情…');
        let changed;
        try {
            const answer = await api(address, keyFor(address), model, messages(original, scope, work, ctx()), controller.signal);
            check(original);
            if (controller.signal.aborted) return;
            const latest = new Map(floors(ctx().chat).map(r => [r.n, r.stamp]));
            const used = new Set(work.map(r => r.n));
            if (rows.some(r => used.has(r.n) && latest.get(r.n) !== r.stamp)) throw Error('扫描期间剧情有改动，请重新扫描。');
            const result = applyScan(original, rows, work, answer);
            changed = result.changed;
            Object.assign(original, result.next);
            await save(original);
        } finally {
            currentScan = null;
            clearTimeout(timeout);
        }
        const added = original.records.filter(r => changed.includes(r.id) && !r.previous).length;
        lastReport = '已扫 ' + work.length + ' 楼 · 新增 ' + added + ' · 修改 ' + (changed.length - added);
        if (dialog && state === original) {
            active = scope.length === 1 ? scope[0].id : '';
            query = '';
            selected.clear();
            home();
        }
        if (original.inject && changed.length) {
            if (await publish(original, changed, automatic)) lastReport += ' · 已注入';
        }
        if (dialog && state === original) home();
        else window.toastr?.success(lastReport, '开花啦');
    });
}

function scheduleScan() {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => {
        const book = ctx().chatMetadata?.bloomArchive;
        if (!book?.auto || book.owner !== owner() || busy || (dialog && mode !== '档案')) return;
        const scope = book.categories.filter(cat => cat.enabled);
        if (jobs(book, floors(ctx().chat), scope, 'new').length >= book.interval) startScan(book, scope, 'new', true);
    }, 900);
}

function open() {
    if (dialog?.open) return;
    if (busy) return window.toastr?.info('正在处理上一项操作，请稍候。', '开花啦');
    state = archive();
    if (!state) return window.toastr?.info('先打开一段聊天。', '开花啦');
    query = active = lastReport = '';
    selected.clear();
    const shell = el('dialog', '', 'bl-shell');
    dialog = shell;
    shell.setAttribute('aria-label', '开花啦 · 剧情档案');
    const header = el('header');
    const back = button('‹ 返回', () => { if (!busy) home(); }, 'bl-back');
    const stop = button('停止', () => currentScan?.abort(), 'bl-stop');
    stop.hidden = true;
    const closeButton = button('×', () => shell.close(), 'bl-close');
    closeButton.setAttribute('aria-label', '关闭');
    header.append(back, el('span', '✿', 'bl-flower'), el('strong', '开花啦', 'bl-title'), stop,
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
    shell.showModal();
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
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        clearTimeout(autoTimer);
        currentScan?.abort();
        dialog?.close();
        if (ctx().chatMetadata?.bloomArchive) archive();
    });
    eventSource.on(eventTypes.GENERATION_ENDED, scheduleScan);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
