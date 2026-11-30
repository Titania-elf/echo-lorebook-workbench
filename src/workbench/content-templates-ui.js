import { button, element } from './workbench-utils.js';

export function openContentTemplates(workbench, { isActive, hasContent, fill }) {
    const { settings, sheets } = workbench;

    function showPicker() {
        if (!isActive()) return;
        const list = element('div', { class: 'wb-settings-body' },
            element('div', { class: 'wb-template-toolbar' },
                element('p', { class: 'wb-help', text: '模板只填入正文，不会自动保存条目。' }),
                button('管理模板', { onclick: showLibrary })));
        const templates = settings.contentTemplates;
        if (!templates.length) list.append(empty('去「管理模板」新增一份。'));
        for (const template of templates) {
            list.append(element('section', { class: 'wb-template-option' },
                element('h3', { text: template.name }),
                element('pre', { class: 'wb-template-preview', text: template.text }),
                button('填入正文', { 'aria-label': `填入正文：${template.name}`, onclick: () => workbench.run(() => applyTemplate(template)) })));
        }
        sheets.open('内容模板', list);
    }

    async function applyTemplate(template) {
        if (!isActive()) return;
        if (hasContent()) {
            const choice = await sheets.choose('替换当前草稿正文？',
                element('p', { class: 'wb-help', text: `「${template.name}」将替换草稿里的正文，不会改动其他字段。` }),
                [{ label: '保留正文', value: 'back' }, { label: '填入模板', value: 'apply', kind: 'primary' }]);
            if (!isActive()) return;
            if (choice === 'back') showPicker();
            if (choice !== 'apply') return;
        }
        sheets.close();
        fill(template.text);
    }

    function showLibrary() {
        if (!isActive()) return;
        const list = element('div');
        const templates = settings.contentTemplates;
        if (!templates.length) list.append(empty('点击「新增模板」创建。'));
        for (const template of templates) {
            list.append(element('div', { class: 'wb-template-row' },
                element('strong', { text: template.name }),
                element('div', { class: 'wb-template-row-actions' },
                    button('编辑', { 'aria-label': `编辑模板：${template.name}`, onclick: () => showForm(template) }),
                    button('删除', { 'aria-label': `删除模板：${template.name}`, 'data-tone': 'danger', onclick: () => workbench.run(() => deleteTemplate(template)) }))));
        }
        sheets.open('模板库', element('div', { class: 'wb-settings-body' },
            element('div', { class: 'wb-template-toolbar' },
                button('返回内容模板', { glyph: 'back', onclick: showPicker }),
                button('新增模板', { glyph: 'plus', kind: 'primary', onclick: () => showForm() })),
            element('p', { class: 'wb-help', text: '模板在所有世界书的新增条目页通用。' }), list));
    }

    async function deleteTemplate(template) {
        if (!isActive()) return;
        const choice = await sheets.choose('删除这个模板？',
            element('p', { class: 'wb-help', text: `将从模板库删除「${template.name}」。已经填入条目的正文不会改动。` }),
            [{ label: '取消', value: 'back' }, { label: '删除模板', value: 'delete', kind: 'primary' }]);
        if (!isActive()) return;
        if (choice === 'delete') {
            settings.removeContentTemplate(template.name);
            workbench.notify('已删除模板。');
        }
        if (choice === 'delete' || choice === 'back') showLibrary();
    }

    function showForm(template) {
        if (!isActive()) return;
        const name = element('input', {
            id: 'wb-content-template-name', type: 'text', value: template?.name ?? '', maxLength: 64, autocomplete: 'off',
        });
        const text = element('textarea', {
            id: 'wb-content-template-text', rows: 7, value: template?.text ?? '', spellcheck: false,
        });
        const problem = element('p', { class: 'wb-help wb-template-error', role: 'alert', hidden: true });
        const field = (label, control) => element('div', { class: 'wb-field' }, element('label', { htmlFor: control.id, text: label }), control);
        const form = element('form', { class: 'wb-settings-body wb-template-form' },
            field('模板名称', name), field('模板内容', text), problem,
            element('div', { class: 'wb-sheet-choice-actions' },
                button('取消', { onclick: showLibrary }),
                button('保存模板', { kind: 'primary', type: 'submit' })));
        form.addEventListener('input', () => { problem.hidden = true; });
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (!isActive()) return;
            try { settings.saveContentTemplate(name.value, text.value, template?.name); }
            catch (error) {
                problem.hidden = false;
                problem.textContent = error.message;
                return;
            }
            showLibrary();
            workbench.notify('已保存模板。');
        });
        sheets.open(template ? '编辑模板' : '新增模板', form, { initialFocus: name });
    }

    showPicker();
}

function empty(hint) {
    return element('div', { class: 'wb-empty' }, element('strong', { text: '模板库为空' }),
        element('p', { class: 'wb-help', text: hint }));
}
