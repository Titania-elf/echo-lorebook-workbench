import test from 'node:test';
import assert from 'node:assert/strict';
import { WORKBENCH_SETTINGS, WorkbenchSettings } from '../src/workbench/workbench-state.js';

function fixture(initial = {}) {
    const context = { extensionSettings: { [WORKBENCH_SETTINGS]: initial }, saveSettingsDebounced() {} };
    const open = () => new WorkbenchSettings(() => context);
    return { open, settings: open() };
}

test('content templates start with the former built-in templates', () => {
    const { settings } = fixture();
    assert.deepEqual(settings.contentTemplates.map(item => item.name), ['简洁说明', '分段资料']);
});

test('content template edits preserve whitespace, reject invalid drafts, and keep other preferences', () => {
    const { open, settings } = fixture({ theme: 'dark' });
    settings.saveContentTemplate('  Location  ', '  地点：\n\n');
    assert.deepEqual(settings.contentTemplates.at(-1), { name: 'Location', text: '  地点：\n\n' });
    assert.throws(() => settings.saveContentTemplate('location', '重名正文'), /同名/);
    assert.throws(() => settings.saveContentTemplate('空模板', ' \n'), /模板内容/);
    settings.saveContentTemplate('地点', '名称：\n', 'Location');
    assert.deepEqual(open().contentTemplates.map(item => item.name), ['简洁说明', '分段资料', '地点']);
    assert.deepEqual(open().contentTemplates.at(-1), { name: '地点', text: '名称：\n' });
    assert.equal(open().theme, 'dark');
});

test('deleting all templates keeps an empty library on reopen', () => {
    const { open, settings } = fixture();
    for (const template of settings.contentTemplates) settings.removeContentTemplate(template.name);
    assert.deepEqual(open().contentTemplates, []);
});
