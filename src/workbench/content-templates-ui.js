import { button, element } from './workbench-utils.js';

export function openContentTemplates(workbench, { isActive, hasContent, fill }) {
    const { settings, sheets } = workbench;

    function showPicker() {
        if (!isActive()) return;
        const templates = settings.contentTemplates;
        const visible = settings.visibleContentTemplates;
        const hint = templates.length
            ? `已展示 ${visible.length} / ${templates.length} 份模板；模板只填入正文，不会自动保存条目。`
            : '模板只填入正文，不会自动保存条目。';
        const list = element('div', { class: 'wb-settings-body' },
            element('div', { class: 'wb-template-toolbar' },
                element('p', { class: 'wb-help', text: hint }),
                button('管理模板', { onclick: showLibrary })));
        if (!templates.length) {
            list.append(empty('去「管理模板」新增一份。'));
        } else if (!visible.length) {
            list.append(element('div', { class: 'wb-empty' },
                element('strong', { text: '未勾选要展示的模板' }),
                element('p', { class: 'wb-help', text: '去「管理模板」勾选你常用的模板，这里只展示已勾选的内容。' }),
                button('去管理模板', { kind: 'primary', onclick: showLibrary })));
        }
        for (const template of visible) {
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
        const selectionHint = element('p', { class: 'wb-help' });
        const bulkActions = element('div', { class: 'wb-template-row-actions' },
            button('全选', {
                kind: 'text',
                onclick: () => {
                    settings.setVisibleContentTemplates(settings.contentTemplates.map(item => item.name));
                    renderLibraryList();
                },
            }),
            button('全不选', {
                kind: 'text',
                onclick: () => {
                    settings.setVisibleContentTemplates([]);
                    renderLibraryList();
                },
            }));
        const selectionBar = element('div', { class: 'wb-template-toolbar' }, selectionHint, bulkActions);

        const renderLibraryList = () => {
            const templates = settings.contentTemplates;
            const visibleCount = settings.visibleContentTemplates.length;
            selectionBar.hidden = !templates.length;
            selectionHint.textContent = `已勾选展示 ${visibleCount} / ${templates.length} 份常用模板，未勾选的不会在「内容模板」页显示。`;
            list.replaceChildren();
            if (!templates.length) {
                list.append(empty('点击「新增模板」创建。'));
                return;
            }
            for (const template of templates) {
                const checkbox = element('input', {
                    type: 'checkbox', checked: settings.isContentTemplateVisible(template.name),
                    'aria-label': `在内容模板页展示：${template.name}`,
                    onchange: () => {
                        settings.setContentTemplateVisible(template.name, checkbox.checked);
                        renderLibraryList();
                    },
                });
                list.append(element('div', { class: 'wb-template-row' },
                    element('label', { class: 'wb-template-row-check' }, checkbox, element('strong', { text: template.name })),
                    element('div', { class: 'wb-template-row-actions' },
                        button('编辑', { 'aria-label': `编辑模板：${template.name}`, onclick: () => showForm(template) }),
                        button('删除', { 'aria-label': `删除模板：${template.name}`, 'data-tone': 'danger', onclick: () => workbench.run(() => deleteTemplate(template)) }))));
            }
        };

        renderLibraryList();
        sheets.open('模板库', element('div', { class: 'wb-settings-body' },
            element('div', { class: 'wb-template-toolbar' },
                button('返回内容模板', { glyph: 'back', onclick: showPicker }),
                button('新增模板', { glyph: 'plus', kind: 'primary', onclick: () => showForm() })),
            selectionBar, list));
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
