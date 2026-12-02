import { element, button, icon, displayText, entryTitle } from './workbench-utils.js';
import { contextKey, clone } from './workbench-state.js';
import { bookCategories, entryCategory, categoryPath, categoryPathLabel } from '../worldbook/book-categories.js';
import { scrollRegion } from './workbench-scroll.js';
import { openContentTemplates } from './content-templates-ui.js';

/** Builds the editor once per session; status updates never replace the form. */
export class EntryEditor {
    constructor(workbench) {
        this.workbench = workbench;
        this.store = workbench.store;
        this.controls = [];
        this.overrideIdentity = '';
        this.session = this.store.session;
        this.isNew = this.session.isNew;
        this.expanded = false;
        this.position = { form: 0, text: 0 };
        this.focus = null;
        this.build();
    }

    textField(field, label, { multiline = false, hint = '', placeholder = '' } = {}) {
        const input = element(multiline ? 'textarea' : 'input', {
            id: `wb-edit-${field}`, type: multiline ? undefined : 'text',
            value: displayText(this.store.value(field)), placeholder,
            autocomplete: 'off', spellcheck: false,
        });
        input.dataset.field = field; input.dataset.kind = 'text';
        input.addEventListener('input', () => {
            this.store.set(field, input.value);
            if (multiline) this.resizeText(input);
        });
        this.controls.push(input);
        if (multiline) this.textarea = input;
        return element('div', { class: 'wb-field' }, element('label', { htmlFor: input.id, text: label }), input,
            hint ? element('p', { class: 'wb-help', text: hint }) : null);
    }

    keywordsField(field, label) {
        const values = this.store.value(field);
        const input = element('input', {
            id: `wb-edit-${field}`, type: 'text', autocomplete: 'off',
            value: Array.isArray(values) ? values.map(displayText).join(', ') : displayText(values),
            placeholder: '用英文逗号分隔，可使用原生正则关键词',
        });
        input.dataset.field = field; input.dataset.kind = 'keywords';
        input.addEventListener('input', () => {
            this.store.set(field, this.workbench.api.parseKeywords(input.value));
            if (field === 'keysecondary') this.updatePosition();
        });
        this.controls.push(input);
        return element('div', { class: 'wb-field' }, element('label', { htmlFor: input.id, text: label }), input);
    }

    numberField(field, label, { min, max, nullable = false, hint = '' } = {}) {
        const value = this.store.value(field);
        const input = element('input', {
            id: `wb-edit-${field}`, type: 'number', inputMode: 'numeric', step: 1,
            min, max, value: value == null ? '' : displayText(value),
            placeholder: nullable ? '留空使用原生默认值' : '',
        });
        input.dataset.field = field; input.dataset.kind = 'number';
        input.addEventListener('input', () => {
            const next = input.value.trim() === '' ? (nullable ? null : Number.NaN) : Number(input.value);
            this.store.set(field, next);
        });
        this.controls.push(input);
        return element('div', { class: 'wb-field' }, element('label', { htmlFor: input.id, text: label }), input,
            hint ? element('p', { class: 'wb-help', text: hint }) : null);
    }

    selectField(field, label, choices, { onChange, nullable = false } = {}) {
        const value = this.store.value(field);
        const selected = value === null ? 'null' : displayText(value);
        const options = choices.map(([key, text]) => element('option', { value: String(key), text, selected: String(key) === selected }));
        if (!choices.some(([key]) => String(key) === selected)) options.unshift(element('option', {
            value: selected, text: `原值 ${selected}（保留）`, selected: true,
        }));
        const select = element('select', { id: `wb-edit-${field}` }, options);
        select.dataset.field = field; select.dataset.kind = 'select';
        select.wbValues = new Map(choices.map(([key]) => [String(key), nullable ? (key === 'null' ? null : key === 'true') : Number(key)]));
        if (!select.wbValues.has(selected)) select.wbValues.set(selected, clone(value));
        select.addEventListener('change', () => {
            const next = clone(select.wbValues.get(select.value));
            this.store.set(field, next);
            onChange?.(next);
        });
        this.controls.push(select);
        return element('div', { class: 'wb-field' }, element('label', { htmlFor: select.id, text: label }), select);
    }

    switchField(field, label, { invert = false, hint = '', onChange } = {}) {
        const input = element('input', {
            id: `wb-edit-${field}`, type: 'checkbox', role: 'switch',
            checked: invert ? !this.store.value(field) : Boolean(this.store.value(field)),
            'aria-label': label,
        });
        input.dataset.field = field; input.dataset.kind = 'switch'; input.dataset.invert = String(invert);
        input.addEventListener('change', () => {
            const next = invert ? !input.checked : input.checked;
            this.store.set(field, next); onChange?.(next);
        });
        this.controls.push(input);
        return element('div', { class: 'wb-switch-row' },
            element('div', {}, element('label', { htmlFor: input.id, text: label }), hint ? element('p', { class: 'wb-help', text: hint }) : null),
            element('label', { class: 'wb-switch', htmlFor: input.id }, input, element('span', { class: 'wb-switch-track', 'aria-hidden': 'true' })));
    }

    details(title, content) {
        return element('details', { class: 'wb-details' },
            element('summary', {}, title, icon('down')), element('div', { class: 'wb-details-body' }, content));
    }

    activationField() {
        const constant = Boolean(this.store.value('constant'));
        const vectorized = Boolean(this.store.value('vectorized'));
        const mode = constant && vectorized ? 'combined' : constant ? 'blue' : vectorized ? 'vector' : 'green';
        const options = [['green', '关键词触发 · 绿灯'], ['blue', '常驻触发 · 蓝灯'], ['vector', '向量触发']];
        if (mode === 'combined') options.push(['combined', '原生组合 · 蓝灯与向量']);
        const select = element('select', { id: 'wb-edit-activation' }, options.map(([value, text]) => element('option', { value, text, selected: value === mode })));
        select.dataset.kind = 'activation';
        select.addEventListener('change', () => {
            this.store.set('constant', select.value === 'blue' || select.value === 'combined');
            this.store.set('vectorized', select.value === 'vector' || select.value === 'combined');
        });
        this.controls.push(select);
        return element('div', { class: 'wb-field' }, element('label', { htmlFor: select.id, text: '触发方式' }), select);
    }

    categoryField() {
        this.category = element('select', { id: 'wb-edit-category', 'aria-label': '条目分类' });
        this.category.dataset.kind = 'category';
        this.category.addEventListener('change', () => this.workbench.run(() => this.store.setCategory(this.category.value)));
        this.controls.push(this.category);
        this.categoryHeading = element('div', { class: 'wb-field-heading' }, element('label', { htmlFor: this.category.id, text: '分类' }));
        if (this.isNew) {
            this.addCategory = button('新增分类', { class: 'wb-inline-action', onclick: () => this.workbench.addCategorySheet(this.session.book, {
                onAdded: (id, book) => {
                    if (this.store.session === this.session && book === this.session.book) {
                        this.store.setCategory(id); this.refreshCategories();
                    }
                },
            }) });
            this.categoryHeading.append(this.addCategory);
        }
        this.refreshCategories();
        return element('div', { class: 'wb-field' }, this.categoryHeading, this.category);
    }

    refreshCategories() {
        if (!this.category || this.store.session !== this.session) return;
        const data = this.store.loaded.get(this.session.book);
        const definitions = bookCategories(data);
        const selected = this.session.categoryDraft;
        const signature = JSON.stringify([definitions, selected]);
        if (signature === this.categorySignature) return;
        this.categorySignature = signature;
        this.category.replaceChildren(element('option', { value: '', text: '不指定分类' }),
            ...definitions.map(value => element('option', { value: value.id, text: categoryPathLabel(data, value.id) || value.name })));
        if (selected && !definitions.some(value => value.id === selected)) {
            this.category.append(element('option', { value: selected, text: '原分类已移除（请重新选择）' }));
        }
        this.category.value = selected;
    }

    build() {
        const session = this.session;
        this.backButton = button(this.workbench.editorReturn === 'scheduler' ? '返回调度器' : '条目列表', {
            glyph: 'back', onclick: () => this.workbench.run(() => this.workbench.leaveEditor()),
        });
        this.identity = element('small', { class: 'wb-option-meta' });
        this.previous = button('上条', { 'aria-label': '编辑上一条', onclick: () => this.workbench.run(() => this.workbench.navigateEntry(-1)) });
        this.next = button('下条', { 'aria-label': '编辑下一条', onclick: () => this.workbench.run(() => this.workbench.navigateEntry(1)) });
        this.top = element('div', { class: 'wb-editor-source' }, this.backButton,
            element('div', { class: 'wb-option-main' }, element('strong', { text: session.book }), this.identity),
            this.isNew ? null : element('div', { class: 'wb-entry-step' }, this.previous, this.next));
        this.problem = element('div', { class: 'wb-error', role: 'alert', hidden: true });
        this.externalNote = element('p', { class: 'wb-help', hidden: true, text: '原书已在其他位置变化，当前草稿保留。保存时会检查是否冲突。' });
        this.contextNote = element('p', { class: 'wb-help', hidden: true, text: '聊天已切换，这份草稿仍属于上方显示的世界书。' });
        this.toggleNote = element('p', { class: 'wb-help', hidden: session.editKind !== 'toggle', text: '这里保留了条目启用状态的修改。可以保存这次修改，或放弃草稿。' });
        this.reloadButton = button('重新读取原书', { kind: 'text', glyph: 'refresh', onclick: () => this.workbench.run(() => this.workbench.reloadEditorSource()) });
        this.recoveryButton = button('重新读取原书', { kind: 'text', glyph: 'refresh', hidden: true,
            onclick: () => this.workbench.run(() => this.workbench.reloadEditorSource()) });
        this.categoryPendingText = element('span');
        this.categoryPendingButton = button('处理分类', { kind: 'text', onclick: () => {
            if (this.workbench.categories.pending) this.workbench.addCategorySheet(this.workbench.categories.operation.book);
        } });
        this.categoryPendingNote = element('div', { class: 'wb-draft-notice', hidden: true }, this.categoryPendingText, this.categoryPendingButton);
        this.secondaryOptions = element('div', { class: 'wb-conditional-row' },
            this.switchField('selective', '使用次关键词条件'),
            this.selectField('selectiveLogic', '次关键词逻辑', [
                [this.workbench.api.logic.AND_ANY, '任意匹配'], [this.workbench.api.logic.NOT_ALL, '不全部匹配'],
                [this.workbench.api.logic.NOT_ANY, '全部不匹配'], [this.workbench.api.logic.AND_ALL, '全部匹配'],
            ]));
        const positions = this.workbench.api.positions;
        const positionChoices = [
            [positions.before, '角色定义之前'], [positions.after, '角色定义之后'],
            [positions.ANTop, '作者注释之前'], [positions.ANBottom, '作者注释之后'],
            [positions.atDepth, '聊天内指定深度'], [positions.EMTop, '示例消息之前'],
            [positions.EMBottom, '示例消息之后'], [positions.outlet, '指定出口'],
        ];
        this.depthGroup = element('div', { class: 'wb-conditional-row' },
            this.numberField('depth', '插入深度', { min: 0 }),
            this.selectField('role', '插入角色', [[0, '系统'], [1, '用户'], [2, '助手']]));
        this.outletGroup = this.textField('outletName', '出口名称');
        const positionInput = this.selectField('position', '插入位置', positionChoices, { onChange: () => this.updatePosition() });
        this.probabilityGroup = this.numberField('probability', '概率 %', { min: 0, max: 100 });
        const probabilityEnabled = this.switchField('useProbability', '概率判定', { onChange: () => this.updatePosition() });
        this.advanced = element('div', { class: 'wb-settings-body' },
            element('p', { class: 'wb-help', text: '这些属性随条目一起保存到原书。' }),
            this.isNew ? null : element('p', { class: 'wb-help', text: `原书条目编号：${session.uid}` }),
            this.switchField('ignoreBudget', '忽略原生预算', { hint: '成功调度使用自己的绿灯预算，蓝灯不占预算；未托管或纯向量条目仍按原生规则处理。' }),
            this.switchField('excludeRecursion', '排除递归匹配'),
            this.switchField('preventRecursion', '阻止触发递归'),
            this.numberField('scanDepth', '独立扫描深度', { min: 0, max: 1000, nullable: true }),
            this.selectField('caseSensitive', '区分大小写', [['null', '跟随原生默认'], ['true', '是'], ['false', '否']], { nullable: true }),
            this.selectField('matchWholeWords', '匹配完整单词', [['null', '跟随原生默认'], ['true', '是'], ['false', '否']], { nullable: true }),
            element('p', { class: 'wb-help', text: '未在此处显示的原生属性会随原条目保留。' }));
        this.advancedButton = button('高级属性', { onclick: () => {
            this.workbench.sheets.open('高级属性', this.advanced); this.update();
        } });
        this.overrideHost = element('div');
        this.summaryText = element('p', { class: 'wb-help' });
        const scheduling = this.details('本聊天调度与目录', [
            this.overrideHost,
            element('p', { class: 'wb-help', text: '自动／固定／排除只属于本聊天。未挂载、未托管、禁用或尚未保存的条目不能设置此规则。' }),
            this.summaryText,
        ]);
        this.advanced.append(scheduling, this.reloadButton);
        const contentField = this.textField('content', '正文', { multiline: true, placeholder: '填写世界书原文…' });
        const bodyLabel = contentField.querySelector('label');
        this.expand = button('放大正文', {
            class: 'wb-inline-action', glyph: 'expand', iconOnly: true,
            title: '放大正文', 'aria-pressed': false, onclick: () => {
                this.expanded = !this.expanded;
                this.workbench.root.classList.toggle('wb-editor-expanded', this.expanded);
                this.expand.setAttribute('aria-pressed', String(this.expanded));
                this.expand.replaceChildren(icon(this.expanded ? 'shrink' : 'expand'));
                this.expand.title = this.expanded ? '还原布局' : '放大正文';
                this.resizeText(this.textarea);
            },
        });
        const bodyTools = element('div', { class: 'wb-body-tools' }, this.expand);
        if (this.isNew) {
            this.templateButton = button('内容模板', { class: 'wb-inline-action', onclick: () => this.templateSheet() });
            bodyTools.prepend(this.templateButton);
        }
        contentField.classList.add('wb-body-field');
        contentField.replaceChildren(element('div', { class: 'wb-body-heading' }, bodyLabel, bodyTools), scrollRegion(this.textarea, 'wb-textarea-scroll'));
        this.form = element('form', { class: 'wb-editor-form', id: 'wb-entry-form' },
            this.problem, this.externalNote, this.contextNote, this.toggleNote, this.categoryPendingNote, this.recoveryButton,
            element('div', { class: 'wb-editor-meta' },
                this.textField('comment', '标题 / 备注', { placeholder: '填写条目标题' }), this.categoryField(), this.activationField()),
            element('div', { class: 'wb-keyword-row' }, this.keywordsField('key', '主要关键词'), this.keywordsField('keysecondary', '次要关键词')),
            this.secondaryOptions,
            this.isNew ? element('p', { class: 'wb-creation-hint', text: '先选分类与触发方式，再填写内容；蓝灯条目会自动出现在常驻页。' }) : null,
            contentField,
            element('div', { class: 'wb-editor-attributes' }, positionInput, this.numberField('order', '顺序'),
                element('div', { class: 'wb-probability-field' }, this.probabilityGroup, probabilityEnabled), this.advancedButton),
            this.depthGroup, this.outletGroup);
        this.form.addEventListener('submit', event => { event.preventDefault(); this.workbench.run(() => this.workbench.saveEditor()); });
        this.form.addEventListener('focusin', event => this.rememberFocus(event.target));
        this.form.addEventListener('focusout', event => this.rememberFocus(event.target));
        for (const type of ['input', 'keyup', 'pointerup', 'select']) this.form.addEventListener(type, event => this.rememberFocus(event.target));
        this.view = element('section', { class: 'wb-feature-view wb-editor' }, scrollRegion(this.form, 'wb-fill-scroll'));
        this.dirtyStatus = element('span', { class: 'wb-dirty-status', role: 'status' });
        this.saveButton = button(this.isNew ? '创建条目' : '保存到原书', {
            glyph: 'save', kind: 'primary', onclick: () => this.workbench.run(() => this.workbench.saveEditor()),
        });
        this.discardButton = button(this.isNew ? '取消' : '放弃修改', { onclick: () => this.workbench.run(() => this.workbench.discardEditor()) });
        const actionButtons = element('div', { class: `wb-action-buttons${this.isNew ? ' wb-create-actions' : ''}` });
        if (!this.isNew) {
            this.copyButton = button('复制正文', { glyph: 'copy', onclick: () => this.workbench.run(() => this.workbench.copyEditorContent()) });
            this.deleteButton = button('删除', { glyph: 'trash', 'data-tone': 'danger', onclick: () => this.workbench.run(() => this.workbench.deleteEditorEntry()) });
            actionButtons.append(this.copyButton, this.deleteButton);
        }
        actionButtons.append(this.discardButton, this.saveButton);
        this.actions = element('div', { class: 'wb-action-row wb-entry-actions' }, this.dirtyStatus, actionButtons);
        this.updatePosition();
        this.update();
    }

    templateSheet() {
        openContentTemplates(this.workbench, {
            isActive: () => this.form.isConnected && this.store.session === this.session
                && this.session.isNew && !this.store.busy && !this.session.pending,
            hasContent: () => Boolean(displayText(this.store.value('content')).trim()),
            fill: text => {
                this.store.set('content', text);
                this.syncValues();
                this.textarea.focus({ preventScroll: true });
                this.textarea.setSelectionRange(0, 0);
                this.textarea.scrollTop = 0;
            },
        });
    }

    syncValues() {
        if (this.store.session !== this.session) return;
        for (const control of this.controls) {
            const kind = control.dataset.kind;
            if (kind === 'category') { this.refreshCategories(); continue; }
            if (kind === 'activation') {
                const constant = Boolean(this.store.value('constant'));
                const vector = Boolean(this.store.value('vectorized'));
                const mode = constant && vector ? 'combined' : constant ? 'blue' : vector ? 'vector' : 'green';
                if (![...control.options].some(option => option.value === mode)) control.append(element('option', { value: mode, text: '原生组合 · 蓝灯与向量' }));
                control.value = mode;
                continue;
            }
            const value = this.store.value(control.dataset.field);
            if (kind === 'switch') { control.checked = control.dataset.invert === 'true' ? !value : Boolean(value); continue; }
            const text = kind === 'keywords' && Array.isArray(value) ? value.map(displayText).join(', ') : displayText(value);
            if (kind === 'select') {
                const selected = value === null ? 'null' : displayText(value);
                if (!control.wbValues.has(selected)) {
                    control.wbValues.set(selected, clone(value));
                    control.append(element('option', { value: selected, text: `原值 ${selected}（保留）` }));
                }
                control.value = selected;
            } else if (control.value !== text) control.value = text;
        }
        this.updatePosition();
        this.resizeText(this.textarea);
    }

    resizeText(textarea) {
        if (!textarea?.isConnected) return;
        this.workbench.scrollbars?.refresh();
    }

    rememberFocus(control) {
        if (!control?.id || !this.form.contains(control) || !['INPUT', 'TEXTAREA', 'SELECT'].includes(control.tagName)) return;
        this.focus = {
            id: control.id, start: control.selectionStart, end: control.selectionEnd, direction: control.selectionDirection,
        };
    }

    rememberPosition() {
        if (!this.form.isConnected) return;
        this.position = { form: this.form.scrollTop, text: this.textarea.scrollTop };
        this.rememberFocus(document.activeElement);
    }

    restorePosition({ first = false } = {}) {
        cancelAnimationFrame(this.restoreFrame);
        this.restoreFrame = requestAnimationFrame(() => {
            if (!this.form.isConnected) return;
            this.form.scrollTop = this.position.form; this.textarea.scrollTop = this.position.text;
            const control = this.focus ? this.form.querySelector(`#${this.focus.id}`) : first && this.isNew ? this.form.querySelector('#wb-edit-comment') : null;
            if (control && !control.disabled) {
                control.focus({ preventScroll: true });
                if (Number.isInteger(this.focus?.start)) control.setSelectionRange?.(this.focus.start, this.focus.end, this.focus.direction || 'none');
            }
            this.resizeText(this.textarea);
        });
    }

    dispose() {
        cancelAnimationFrame(this.restoreFrame);
        if (this.workbench.sheets?.body.contains(this.advanced)) {
            this.workbench.sheets.close(); this.advanced.remove();
        }
    }

    updatePosition() {
        const raw = this.store.value('position');
        const position = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : Number.NaN;
        this.depthGroup.hidden = position !== this.workbench.api.positions.atDepth;
        this.outletGroup.hidden = position !== this.workbench.api.positions.outlet;
        const secondary = this.store.value('keysecondary');
        this.secondaryOptions.hidden = !(Array.isArray(secondary) ? secondary.length : displayText(secondary).trim()) && !this.store.value('selective');
        this.secondaryOptions.querySelector('select').disabled = this.store.busy || Boolean(this.session.pending) || !this.store.value('selective');
        const probability = this.probabilityGroup.querySelector('input');
        probability.disabled = this.store.busy || Boolean(this.session.pending) || !this.store.value('useProbability');
        this.resizeText(this.textarea);
    }

    update() {
        const session = this.store.session;
        if (!session || session !== this.session) return;
        const busy = this.store.busy;
        const pending = Boolean(session.pending);
        for (const control of this.controls) control.disabled = busy || pending;
        this.backButton.disabled = busy;
        this.previous.disabled = busy || this.workbench.editorNeighbors().previous == null;
        this.next.disabled = busy || this.workbench.editorNeighbors().next == null;
        this.advancedButton.disabled = busy;
        if (this.addCategory) this.addCategory.disabled = busy || pending;
        if (this.templateButton) this.templateButton.disabled = busy || pending;
        this.reloadButton.disabled = busy || this.workbench.categories.pending;
        this.recoveryButton.disabled = busy || this.workbench.categories.pending;
        this.recoveryButton.hidden = !session.problem && !session.externalChanged && !pending;
        this.categoryPendingNote.hidden = !this.workbench.categories.pending;
        this.categoryPendingButton.disabled = busy;
        if (this.workbench.categories.pending) this.categoryPendingText.textContent = `《${this.workbench.categories.operation.book}》的分类保存结果待确认。`;
        this.discardButton.disabled = busy || this.workbench.categories.pending || (!this.isNew && !this.store.dirty && !pending);
        if (this.deleteButton) this.deleteButton.disabled = busy || pending || this.workbench.categories.pending;
        const neighbors = this.workbench.editorNeighbors();
        const returnLabel = this.workbench.editorReturn === 'scheduler' ? '返回调度器' : '条目列表';
        if (this.backButton.dataset.returnTo !== returnLabel) {
            this.backButton.replaceChildren(icon('back'), document.createTextNode(returnLabel));
            this.backButton.dataset.returnTo = returnLabel;
        }
        this.identity.textContent = session.isNew ? '填写后创建到这本书' : `第 ${neighbors.index} / ${neighbors.total} 条${session.draft.disable ? ' · 已禁用' : ''}`;
        this.saveButton.disabled = busy || this.workbench.categories.pending || (!this.store.dirty && !session.pending);
        const saveLabel = session.pending?.kind === 'delete' ? '确认并重试删除' : pending ? '确认并重试保存' : this.isNew ? '创建条目' : '保存到原书';
        this.saveButton.replaceChildren(icon('save'), document.createTextNode(saveLabel));
        this.saveButton.setAttribute('aria-busy', String(busy));
        this.dirtyStatus.textContent = busy ? '正在提交…' : this.workbench.categories.pending ? '分类结果待确认'
            : pending ? '结果待确认 · 草稿保留' : session.status === 'conflict' ? '保存冲突 · 草稿保留'
                : this.isNew ? '新条目尚未创建' : this.store.dirty ? '未保存修改' : '已保存';
        this.dirtyStatus.dataset.dirty = String(this.store.dirty);
        this.problem.hidden = !session.problem;
        this.problem.textContent = session.problem;
        this.externalNote.hidden = !session.externalChanged;
        this.contextNote.hidden = session.context === contextKey(this.workbench.getContext());
        this.refreshCategories(); this.updatePosition();
        const identity = `${session.book}/${session.uid ?? 'new'}`;
        if (this.overrideIdentity !== identity) {
            this.overrideIdentity = identity;
            this.workbench.attachOverride(this.overrideHost, session.book, session.uid, session.context);
        }
        this.workbench.updateOverride(this.overrideHost, session.book, session.uid, session.context);
        const directory = this.workbench.entryDirectory(session.book, session.baseline);
        this.summaryText.textContent = session.isNew ? '新条目需保存后再整理整本书，才能进入调度目录。' :
            `${directory.kind}：${directory.text}${this.store.dirty ? '（草稿尚未保存，目录只参考已保存版本。）' : ''}`;
    }
}

/** Mobile-first multi-level folder creation & continuous writing studio. */
export class WorldbookStudio {
    constructor(workbench, book) {
        this.workbench = workbench;
        this.store = workbench.store;
        this.book = book;
        this.openFolders = new Set();
        this.drawerOpen = false;
        this.sessionToken = null;
        this.treeSignature = '';
        this.build();
    }

    activationMode(entry) {
        const constant = Boolean(entry?.constant);
        const vectorized = Boolean(entry?.vectorized);
        return constant && vectorized ? 'combined' : constant ? 'blue' : vectorized ? 'vector' : 'green';
    }

    setDrawer(open) {
        this.drawerOpen = Boolean(open);
        this.view.dataset.drawer = this.drawerOpen ? 'open' : 'closed';
    }

    expandAncestors(folderId) {
        if (!folderId) return;
        const data = this.store.loaded.get(this.book);
        for (const item of categoryPath(data, folderId)) this.openFolders.add(item.id);
    }

    build() {
        this.backdrop = element('button', {
            type: 'button', class: 'wb-studio-backdrop', 'aria-label': '收起目录',
            onclick: () => this.setDrawer(false),
        });
        this.bookNameNode = element('span', { class: 'wb-studio-book-name', text: this.book });
        this.bookStatsNode = element('span', { class: 'wb-studio-book-stats' });
        this.closeDrawerBtn = element('button', {
            type: 'button', class: 'wb-studio-mini-btn wb-studio-mobile-only', 'aria-label': '收起目录', title: '收起目录',
            onclick: () => this.setDrawer(false),
        }, icon('close'));
        this.newRootFolderBtn = element('button', {
            type: 'button', class: 'wb-studio-tree-btn',
            onclick: () => this.openCreateFolder(''),
        }, icon('folderPlus'), '新建文件夹');
        this.newEntryHereBtn = element('button', {
            type: 'button', class: 'wb-studio-tree-btn is-accent',
            onclick: () => this.workbench.run(() => this.workbench.studioNewEntry(this.book, this.store.session?.categoryDraft || '')),
        }, icon('plus'), '当前目录新条');
        this.treeBody = element('div', { class: 'wb-studio-tree-body', 'data-wb-scroll': '' });
        this.backListBtn = button('返回条目列表', {
            kind: 'text', glyph: 'back',
            onclick: () => this.workbench.run(() => this.workbench.leaveStudio()),
        });
        this.treePanel = element('aside', { class: 'wb-studio-tree', 'aria-label': '世界书多级目录' },
            element('div', { class: 'wb-studio-tree-head' },
                element('div', { class: 'wb-studio-book-row' },
                    element('div', { class: 'wb-studio-book-meta' },
                        element('span', { class: 'wb-studio-book-badge', 'aria-hidden': 'true' }, icon('book')),
                        element('div', { class: 'wb-studio-book-text' }, this.bookNameNode, this.bookStatsNode)),
                    this.closeDrawerBtn),
                element('div', { class: 'wb-studio-tree-actions' }, this.newRootFolderBtn, this.newEntryHereBtn)),
            this.treeBody,
            element('div', { class: 'wb-studio-tree-foot' }, this.backListBtn, element('span', { text: '实时同步原书' })));

        this.openDrawerBtn = element('button', {
            type: 'button', class: 'wb-studio-icon-btn wb-studio-mobile-only', 'aria-label': '打开目录', title: '打开目录',
            onclick: () => this.setDrawer(true),
        }, icon('menu'));
        this.crumbPath = element('div', { class: 'wb-studio-crumb-path' });
        this.statusDot = element('span', { class: 'wb-studio-status-dot', 'aria-hidden': 'true' });
        this.statusText = element('span');
        this.folderPos = element('span');
        this.crumbButton = element('button', {
            type: 'button', class: 'wb-studio-crumb-wrap', title: '点击打开多级目录',
            onclick: () => { if (this.workbench.compact) this.setDrawer(true); },
        }, this.crumbPath, element('div', { class: 'wb-studio-crumb-status' }, this.statusDot, this.statusText, element('span', { text: '·' }), this.folderPos));
        this.advancedBtn = element('button', {
            type: 'button', class: 'wb-studio-icon-btn', 'aria-label': '条目属性与归属', title: '条目属性与归属',
            onclick: () => this.openAdvancedSheet(),
        }, icon('sliders'));
        this.topbar = element('header', { class: 'wb-studio-topbar' }, this.openDrawerBtn, this.crumbButton, this.advancedBtn);

        this.problem = element('div', { class: 'wb-error', role: 'alert', hidden: true });
        this.externalNote = element('p', { class: 'wb-help', hidden: true, text: '原书已在其他位置变化，当前草稿保留。保存时会检查是否冲突。' });
        this.contextNote = element('p', { class: 'wb-help', hidden: true, text: '聊天已切换，这份草稿仍属于当前世界书。' });
        this.recoveryButton = button('重新读取原书', {
            kind: 'text', glyph: 'refresh', hidden: true,
            onclick: () => this.workbench.run(() => this.workbench.reloadEditorSource()),
        });
        this.categoryPendingText = element('span');
        this.categoryPendingButton = button('处理分类', {
            kind: 'text',
            onclick: () => { if (this.workbench.categories.pending) this.workbench.addCategorySheet(this.workbench.categories.operation.book); },
        });
        this.categoryPendingNote = element('div', { class: 'wb-draft-notice', hidden: true }, this.categoryPendingText, this.categoryPendingButton);

        this.titleInput = element('input', {
            id: 'wb-studio-title', type: 'text', class: 'wb-studio-title-input',
            placeholder: '输入条目标题…', autocomplete: 'off', spellcheck: false,
            oninput: () => this.store.set('comment', this.titleInput.value),
        });
        this.modeButtons = [
            ['green', '绿灯 · 关键词'],
            ['blue', '蓝灯 · 常驻'],
            ['vector', '向量'],
        ].map(([mode, label]) => element('button', {
            type: 'button', class: 'wb-studio-mode-pill', 'data-mode': mode, 'aria-pressed': 'false',
            onclick: () => {
                if (!this.store.session || this.store.busy || this.store.session.pending) return;
                this.store.set('constant', mode === 'blue');
                this.store.set('vectorized', mode === 'vector');
            },
        }, element('span', { class: 'wb-studio-dot', 'data-mode': mode, 'aria-hidden': 'true' }), label));
        this.templateBtn = button('内容模板', {
            class: 'wb-inline-action',
            onclick: () => this.openTemplates(),
        });
        this.keysInput = element('input', {
            id: 'wb-studio-keys', type: 'text', class: 'wb-studio-keyword-input',
            placeholder: '英文逗号分隔，如：灰雾, 源质', autocomplete: 'off', spellcheck: false,
            oninput: () => this.store.set('key', this.workbench.api.parseKeywords(this.keysInput.value)),
        });
        this.keywordBar = element('div', { class: 'wb-studio-keyword-bar' },
            element('span', { class: 'wb-studio-keyword-label', text: '关键词' }), this.keysInput);
        this.textarea = element('textarea', {
            id: 'wb-studio-content', class: 'wb-studio-textarea',
            placeholder: '在这里专心写设定内容…\n\n写完后点右下角「保存并写下一条」，会自动保留当前所在文件夹，立刻开写下一条。',
            spellcheck: false,
            oninput: () => {
                this.store.set('content', this.textarea.value);
                this.charCount.textContent = `${this.textarea.value.length} 字`;
            },
        });
        this.folderHint = element('span');
        this.charCount = element('span', { text: '0 字' });
        this.bodyCard = element('div', { class: 'wb-studio-body-card' },
            this.textarea,
            element('div', { class: 'wb-studio-body-foot' }, this.folderHint, this.charCount));
        this.writingForm = element('form', { class: 'wb-studio-writing' },
            this.problem, this.externalNote, this.contextNote, this.categoryPendingNote, this.recoveryButton,
            this.titleInput,
            element('div', { class: 'wb-studio-meta-strip' },
                element('div', { class: 'wb-studio-mode-pills', role: 'group', 'aria-label': '触发方式' }, this.modeButtons),
                this.templateBtn),
            this.keywordBar,
            this.bodyCard);
        this.writingForm.addEventListener('submit', event => {
            event.preventDefault();
            this.workbench.run(() => this.workbench.saveStudio({ createNext: false }));
        });
        this.writingScroll = element('div', { class: 'wb-studio-writing-scroll', 'data-wb-scroll': '' }, this.writingForm);

        this.prevBtn = element('button', {
            type: 'button', class: 'wb-studio-icon-btn', 'aria-label': '同目录上一条', title: '同目录上一条',
            onclick: () => this.workbench.run(() => this.stepInFolder(-1)),
        }, icon('back'));
        this.nextBtn = element('button', {
            type: 'button', class: 'wb-studio-icon-btn', 'aria-label': '同目录下一条', title: '同目录下一条',
            onclick: () => this.workbench.run(() => this.stepInFolder(1)),
        }, icon('chevron'));
        this.saveBtn = button('保存', {
            onclick: () => this.workbench.run(() => this.workbench.saveStudio({ createNext: false })),
        });
        this.saveNextBtn = button('保存并写下一条', {
            kind: 'primary',
            onclick: () => this.workbench.run(() => this.workbench.saveStudio({ createNext: true })),
        });
        this.saveNextBtn.append(icon('arrowRight'));
        this.bottombar = element('footer', { class: 'wb-studio-bottombar' },
            element('div', { class: 'wb-studio-bottom-group' }, this.prevBtn, this.nextBtn),
            element('div', { class: 'wb-studio-bottom-group' }, this.saveBtn, this.saveNextBtn));

        this.pane = element('div', { class: 'wb-studio-pane' }, this.topbar, this.writingScroll, this.bottombar);
        this.view = element('section', { class: 'wb-studio', 'data-drawer': 'closed' }, this.backdrop, this.treePanel, this.pane);
    }

    openCreateFolder(parentId = '') {
        this.workbench.addCategorySheet(this.book, {
            parentId,
            onAdded: (id, book) => {
                if (book !== this.book) return;
                this.expandAncestors(id);
                this.openFolders.add(id);
                const session = this.store.session;
                if (session?.book === this.book && session.isNew && !this.store.busy && !session.pending) {
                    this.store.setCategory(id);
                    this.setDrawer(false);
                    this.focusTitle();
                } else {
                    this.workbench.run(() => this.workbench.studioNewEntry(this.book, id));
                }
                this.update();
            },
        });
    }

    openTemplates() {
        const session = this.store.session;
        if (!session || session.book !== this.book) return;
        openContentTemplates(this.workbench, {
            isActive: () => this.view.isConnected && this.store.session === session && !this.store.busy && !session.pending,
            hasContent: () => Boolean(displayText(this.store.value('content')).trim()),
            fill: text => {
                this.store.set('content', text);
                this.syncValues();
                this.textarea.focus({ preventScroll: true });
                this.textarea.setSelectionRange(0, 0);
                this.textarea.scrollTop = 0;
            },
        });
    }

    folderSiblings() {
        const session = this.store.session;
        if (!session || session.book !== this.book) return [];
        const data = this.store.loaded.get(this.book);
        const validFolders = new Set(bookCategories(data).map(item => item.id));
        const target = validFolders.has(session.categoryDraft) ? session.categoryDraft : '';
        return this.store.entries(this.book).filter(record => {
            if (!record.editable) return false;
            const cat = entryCategory(data, record.key);
            return (validFolders.has(cat) ? cat : '') === target;
        });
    }

    async stepInFolder(delta) {
        const siblings = this.folderSiblings();
        if (!siblings.length) return;
        const session = this.store.session;
        const idx = session && !session.isNew ? siblings.findIndex(item => item.key === session.uid) : -1;
        const nextIdx = idx === -1 ? (delta > 0 ? 0 : siblings.length - 1) : (idx + delta + siblings.length) % siblings.length;
        await this.workbench.studioOpenEntry(this.book, siblings[nextIdx].key);
    }

    focusTitle() {
        requestAnimationFrame(() => {
            if (this.titleInput.isConnected && !this.titleInput.disabled) this.titleInput.focus({ preventScroll: true });
        });
    }

    syncValues() {
        const session = this.store.session;
        if (!session || session.book !== this.book) return;
        const title = displayText(this.store.value('comment'));
        if (this.titleInput.value !== title) this.titleInput.value = title;
        const rawKeys = this.store.value('key');
        const keys = Array.isArray(rawKeys) ? rawKeys.map(displayText).join(', ') : displayText(rawKeys);
        if (this.keysInput.value !== keys) this.keysInput.value = keys;
        const content = displayText(this.store.value('content'));
        if (this.textarea.value !== content) this.textarea.value = content;
        this.charCount.textContent = `${content.length} 字`;
    }

    renderTree() {
        const data = this.store.loaded.get(this.book);
        const session = this.store.session;
        const folders = bookCategories(data);
        const validIds = new Set(folders.map(item => item.id));
        const records = this.store.entries(this.book);
        const activeUid = session?.book === this.book && !session.isNew ? session.uid : '';
        const activeFolder = session?.book === this.book ? (validIds.has(session.categoryDraft) ? session.categoryDraft : '') : '';
        const isNew = Boolean(session?.book === this.book && session.isNew);
        const busy = this.store.busy || Boolean(session?.pending);

        this.bookNameNode.textContent = this.book;
        this.bookStatsNode.textContent = `${folders.length} 个文件夹 · ${records.length} 个条目`;

        const signature = JSON.stringify([
            folders,
            records.map(r => [r.key, entryTitle(r.entry, r.key), this.activationMode(r.entry), Boolean(r.entry.disable), entryCategory(data, r.key)]),
            [...this.openFolders].sort(),
            activeUid,
            activeFolder,
            isNew,
            busy,
        ]);
        if (signature === this.treeSignature) return;
        this.treeSignature = signature;

        const childrenByParent = new Map();
        for (const folder of folders) {
            const parent = folder.parentId && validIds.has(folder.parentId) ? folder.parentId : '';
            if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
            childrenByParent.get(parent).push(folder);
        }
        const entriesByFolder = new Map();
        for (const record of records) {
            const rawCat = entryCategory(data, record.key);
            const bucket = validIds.has(rawCat) ? rawCat : '';
            if (!entriesByFolder.has(bucket)) entriesByFolder.set(bucket, []);
            entriesByFolder.get(bucket).push(record);
        }
        const countRecursive = folderId => {
            let count = (entriesByFolder.get(folderId) || []).length;
            for (const child of childrenByParent.get(folderId) || []) count += countRecursive(child.id);
            return count;
        };

        const fragment = document.createDocumentFragment();
        const appendEntryRow = (record, depth) => {
            const mode = this.activationMode(record.entry);
            const row = element('div', {
                class: `wb-studio-entry-row${activeUid === record.key ? ' is-active' : ''}${record.entry.disable ? ' is-disabled' : ''}`,
                role: 'button', tabIndex: 0,
            },
                element('span', { class: 'wb-studio-dot', 'data-mode': mode, 'aria-hidden': 'true' }),
                element('span', { class: 'wb-studio-row-label', text: entryTitle(record.entry, record.key) }));
            row.style.paddingLeft = `${20 + depth * 16}px`;
            const open = () => {
                if (record.editable) this.workbench.run(() => this.workbench.studioOpenEntry(this.book, record.key));
                else this.workbench.rawEntry(record, this.book);
                this.setDrawer(false);
            };
            row.addEventListener('click', open);
            row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
            fragment.append(row);
        };

        const buildBranch = (parentId, depth) => {
            for (const folder of childrenByParent.get(parentId) || []) {
                const open = this.openFolders.has(folder.id);
                const addSub = element('button', {
                    type: 'button', class: 'wb-studio-mini-btn', title: '新建子文件夹', 'aria-label': `在${folder.name}下新建子文件夹`,
                    disabled: busy,
                    onclick: event => { event.stopPropagation(); this.openCreateFolder(folder.id); },
                }, icon('folderPlus'));
                const addEntry = element('button', {
                    type: 'button', class: 'wb-studio-mini-btn', title: '在此新建条目', 'aria-label': `在${folder.name}下新建条目`,
                    disabled: busy,
                    onclick: event => {
                        event.stopPropagation();
                        this.openFolders.add(folder.id);
                        this.setDrawer(false);
                        this.workbench.run(() => this.workbench.studioNewEntry(this.book, folder.id));
                    },
                }, icon('plus'));
                const row = element('div', {
                    class: `wb-studio-folder-row${isNew && activeFolder === folder.id ? ' is-target' : ''}`,
                    role: 'button', tabIndex: 0, 'aria-expanded': String(open),
                },
                    element('span', { class: `wb-studio-chevron${open ? ' is-open' : ''}`, 'aria-hidden': 'true' }, icon('chevron')),
                    element('span', { class: 'wb-studio-folder-icon', 'aria-hidden': 'true' }, icon('folder')),
                    element('span', { class: 'wb-studio-row-label', text: folder.name }),
                    element('span', { class: 'wb-studio-count', text: countRecursive(folder.id) }),
                    element('span', { class: 'wb-studio-row-tools' }, addSub, addEntry));
                row.style.paddingLeft = `${8 + depth * 16}px`;
                const toggle = () => {
                    if (this.openFolders.has(folder.id)) this.openFolders.delete(folder.id);
                    else this.openFolders.add(folder.id);
                    this.renderTree();
                };
                row.addEventListener('click', toggle);
                row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } });
                fragment.append(row);
                if (open) {
                    buildBranch(folder.id, depth + 1);
                    for (const record of entriesByFolder.get(folder.id) || []) appendEntryRow(record, depth + 1);
                }
            }
        };

        buildBranch('', 0);

        const uncategorized = entriesByFolder.get('') || [];
        if (uncategorized.length) {
            fragment.append(element('div', { class: 'wb-studio-section-sep', text: `未分类 (${uncategorized.length})` }));
            for (const record of uncategorized) appendEntryRow(record, 0);
        }

        if (!folders.length && !records.length) {
            fragment.append(element('div', {
                class: 'wb-studio-tree-empty',
                text: '还没有文件夹或条目。可以先点上方「新建文件夹」搭好世界观、角色等目录，再开始连写。',
            }));
        }

        const scroll = this.treeBody.scrollTop;
        this.treeBody.replaceChildren(fragment);
        this.treeBody.scrollTop = scroll;
    }

    openAdvancedSheet() {
        const session = this.store.session;
        if (!session || session.book !== this.book) return;
        const data = this.store.loaded.get(this.book);
        const definitions = bookCategories(data);
        const disabled = this.store.busy || Boolean(session.pending);

        const folderSelect = element('select', { id: 'wb-studio-adv-folder', disabled },
            element('option', { value: '', text: '未分类', selected: !session.categoryDraft }),
            ...definitions.map(item => element('option', {
                value: item.id, text: categoryPathLabel(data, item.id) || item.name,
                selected: session.categoryDraft === item.id,
            })));
        folderSelect.addEventListener('change', () => this.workbench.run(() => {
            this.store.setCategory(folderSelect.value);
            this.expandAncestors(folderSelect.value);
        }));

        const positions = this.workbench.api.positions;
        const positionChoices = [
            [positions.before, '角色定义之前'], [positions.after, '角色定义之后'],
            [positions.ANTop, '作者注释之前'], [positions.ANBottom, '作者注释之后'],
            [positions.atDepth, '聊天内指定深度'], [positions.EMTop, '示例消息之前'],
            [positions.EMBottom, '示例消息之后'], [positions.outlet, '指定出口'],
        ];
        const selectField = (field, label, choices, { nullable = false, onChange } = {}) => {
            const value = this.store.value(field);
            const selected = value === null ? 'null' : displayText(value);
            const select = element('select', { id: `wb-studio-adv-${field}`, disabled },
                choices.map(([k, text]) => element('option', { value: String(k), text, selected: String(k) === selected })));
            const map = new Map(choices.map(([k]) => [String(k), nullable ? (k === 'null' ? null : k === 'true') : Number(k)]));
            select.addEventListener('change', () => {
                const next = clone(map.get(select.value));
                this.store.set(field, next);
                onChange?.(next);
            });
            return element('div', { class: 'wb-field' }, element('label', { htmlFor: select.id, text: label }), select);
        };
        const numberField = (field, label, { min, max, nullable = false } = {}) => {
            const value = this.store.value(field);
            const input = element('input', {
                id: `wb-studio-adv-${field}`, type: 'number', inputMode: 'numeric', step: 1, min, max, disabled,
                value: value == null ? '' : displayText(value), placeholder: nullable ? '留空使用原生默认' : '',
            });
            input.addEventListener('input', () => {
                const next = input.value.trim() === '' ? (nullable ? null : Number.NaN) : Number(input.value);
                this.store.set(field, next);
            });
            return element('div', { class: 'wb-field' }, element('label', { htmlFor: input.id, text: label }), input);
        };
        const switchField = (field, label, { invert = false } = {}) => {
            const input = element('input', {
                id: `wb-studio-adv-${field}`, type: 'checkbox', role: 'switch', disabled,
                checked: invert ? !this.store.value(field) : Boolean(this.store.value(field)),
            });
            input.addEventListener('change', () => this.store.set(field, invert ? !input.checked : input.checked));
            return element('div', { class: 'wb-switch-row' },
                element('label', { htmlFor: input.id, text: label }),
                element('label', { class: 'wb-switch', htmlFor: input.id }, input, element('span', { class: 'wb-switch-track', 'aria-hidden': 'true' })));
        };

        const depthRow = element('div', { class: 'wb-field-group' },
            numberField('depth', '插入深度', { min: 0 }),
            selectField('role', '插入角色', [[0, '系统'], [1, '用户'], [2, '助手']]));
        const outletInput = element('input', {
            id: 'wb-studio-adv-outlet', type: 'text', disabled,
            value: displayText(this.store.value('outletName')),
            oninput: () => this.store.set('outletName', outletInput.value),
        });
        const outletRow = element('div', { class: 'wb-field' }, element('label', { htmlFor: outletInput.id, text: '出口名称' }), outletInput);
        const syncPos = () => {
            const pos = Number(this.store.value('position'));
            depthRow.hidden = pos !== positions.atDepth;
            outletRow.hidden = pos !== positions.outlet;
        };
        const posField = selectField('position', '插入位置', positionChoices, { onChange: syncPos });
        syncPos();

        const secondaryKeys = element('input', {
            id: 'wb-studio-adv-keysecondary', type: 'text', disabled,
            value: Array.isArray(this.store.value('keysecondary')) ? this.store.value('keysecondary').map(displayText).join(', ') : '',
            placeholder: '英文逗号分隔',
            oninput: () => this.store.set('keysecondary', this.workbench.api.parseKeywords(secondaryKeys.value)),
        });

        const actions = element('div', { class: 'wb-action-buttons' },
            button('复制正文', { glyph: 'copy', onclick: () => this.workbench.run(() => this.workbench.copyEditorContent()) }),
            session.isNew ? null : button('删除条目', {
                glyph: 'trash', 'data-tone': 'danger', disabled,
                onclick: () => { this.workbench.sheets.close(); this.workbench.run(() => this.workbench.deleteEditorEntry()); },
            }),
            button('重新读取原书', {
                kind: 'text', glyph: 'refresh', disabled: this.store.busy || this.workbench.categories.pending,
                onclick: () => { this.workbench.sheets.close(); this.workbench.run(() => this.workbench.reloadEditorSource()); },
            }));

        const body = element('div', { class: 'wb-settings-body' },
            element('div', { class: 'wb-field' }, element('label', { htmlFor: folderSelect.id, text: '所属文件夹' }), folderSelect),
            posField, depthRow, outletRow,
            element('div', { class: 'wb-field-group' },
                numberField('order', '顺序 (Order)'),
                numberField('probability', '触发概率 %', { min: 0, max: 100 })),
            switchField('useProbability', '启用概率判定'),
            switchField('disable', '启用条目', { invert: true }),
            element('div', { class: 'wb-field' }, element('label', { htmlFor: secondaryKeys.id, text: '次要关键词' }), secondaryKeys),
            switchField('selective', '使用次关键词条件'),
            selectField('selectiveLogic', '次关键词逻辑', [
                [this.workbench.api.logic.AND_ANY, '任意匹配'], [this.workbench.api.logic.NOT_ALL, '不全部匹配'],
                [this.workbench.api.logic.NOT_ANY, '全部不匹配'], [this.workbench.api.logic.AND_ALL, '全部匹配'],
            ]),
            switchField('ignoreBudget', '忽略原生预算'),
            switchField('excludeRecursion', '排除递归匹配'),
            switchField('preventRecursion', '阻止触发递归'),
            numberField('scanDepth', '独立扫描深度', { min: 0, max: 1000, nullable: true }),
            selectField('caseSensitive', '区分大小写', [['null', '跟随原生默认'], ['true', '是'], ['false', '否']], { nullable: true }),
            selectField('matchWholeWords', '匹配完整单词', [['null', '跟随原生默认'], ['true', '是'], ['false', '否']], { nullable: true }),
            actions);

        this.workbench.sheets.open('条目属性与归属', body);
    }

    update() {
        const session = this.store.session;
        if (!session || session.book !== this.book) return;
        const switched = this.sessionToken !== session.token;
        if (switched) {
            this.sessionToken = session.token;
            this.expandAncestors(session.categoryDraft);
            this.syncValues();
        }

        const busy = this.store.busy;
        const pending = Boolean(session.pending);
        const locked = busy || pending;
        this.titleInput.disabled = locked;
        this.keysInput.disabled = locked;
        this.textarea.disabled = locked;
        this.templateBtn.disabled = locked;
        this.newRootFolderBtn.disabled = locked;
        this.newEntryHereBtn.disabled = locked;
        this.advancedBtn.disabled = busy;
        this.backListBtn.disabled = busy;
        for (const btn of this.modeButtons) btn.disabled = locked;

        const mode = this.activationMode(session.draft);
        for (const btn of this.modeButtons) btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
        this.keywordBar.classList.toggle('is-dimmed', mode === 'blue');
        this.keysInput.placeholder = mode === 'blue' ? '蓝灯常驻无需关键词（可选）' : '英文逗号分隔，如：灰雾, 源质';

        const data = this.store.loaded.get(this.book);
        const chain = categoryPath(data, session.categoryDraft);
        const pathNodes = [];
        if (chain.length) {
            chain.forEach((item, idx) => {
                if (idx > 0) pathNodes.push(element('span', { text: '›' }));
                pathNodes.push(element('span', { class: idx === chain.length - 1 ? 'wb-studio-crumb-current' : '', text: item.name }));
            });
        } else {
            pathNodes.push(element('span', { class: 'wb-studio-crumb-current', text: '未分类' }));
        }
        if (session.isNew) pathNodes.push(element('span', { text: '›' }), element('span', { text: '新条目' }));
        this.crumbPath.replaceChildren(...pathNodes);

        const pathText = chain.length ? chain.map(item => item.name).join(' / ') : '未分类';
        this.folderHint.textContent = `归属：${pathText}`;

        const siblings = this.folderSiblings();
        if (session.isNew) {
            this.folderPos.textContent = `新建中 · 该目录已有 ${siblings.length} 条`;
        } else {
            const idx = siblings.findIndex(item => item.key === session.uid);
            this.folderPos.textContent = idx >= 0 ? `目录内第 ${idx + 1} / ${siblings.length} 条` : `共 ${siblings.length} 条`;
        }

        const dirty = this.store.dirty;
        this.statusDot.dataset.dirty = String(dirty || pending || session.isNew);
        this.statusText.textContent = busy ? '正在提交…' : this.workbench.categories.pending ? '分类待确认'
            : pending ? '结果待确认' : session.status === 'conflict' ? '保存冲突'
                : session.isNew ? (dirty ? '新条目草稿' : '新条目') : dirty ? '未保存修改' : '已保存';

        this.prevBtn.disabled = busy || siblings.length < 1;
        this.nextBtn.disabled = busy || siblings.length < 1;
        const canSave = !busy && !this.workbench.categories.pending && (dirty || pending);
        this.saveBtn.disabled = !canSave;
        this.saveBtn.textContent = pending ? '确认重试' : session.isNew ? '创建' : '保存';
        this.saveNextBtn.disabled = busy || this.workbench.categories.pending;

        this.problem.hidden = !session.problem;
        this.problem.textContent = session.problem;
        this.externalNote.hidden = !session.externalChanged;
        this.contextNote.hidden = session.context === contextKey(this.workbench.getContext());
        this.recoveryButton.hidden = !session.problem && !session.externalChanged && !pending;
        this.recoveryButton.disabled = busy || this.workbench.categories.pending;
        this.categoryPendingNote.hidden = !this.workbench.categories.pending;
        this.categoryPendingButton.disabled = busy;
        if (this.workbench.categories.pending) {
            this.categoryPendingText.textContent = `《${this.workbench.categories.operation.book}》的分类保存结果待确认。`;
        }

        this.renderTree();
    }

    dispose() {
        this.setDrawer(false);
    }
}
