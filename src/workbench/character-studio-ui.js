import { element, button, icon, displayText } from './workbench-utils.js';
import { openContentTemplates } from './content-templates-ui.js';
import { bookCategories } from '../worldbook/book-categories.js';
import {
    ECHO_CARD_META,
    buildCharacterPngBytes,
    createEchoPatch,
    inspectEchoPatch,
    decryptEchoPatch,
} from '../character/character-codec.js';

const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function avatarEndpoint(avatar) {
    return avatar ? `/characters/${encodeURIComponent(avatar)}` : '';
}

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function safeFilename(name, fallback = 'character') {
    const cleaned = String(name || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    return cleaned || fallback;
}

async function imageFileToPngBytes(file) {
    const url = URL.createObjectURL(file);
    try {
        const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('无法读取所选图片，请换一张常见格式图片。'));
            el.src = url;
        });
        const maxSide = 1024;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const width = Math.max(1, Math.round((img.naturalWidth || 512) * scale));
        const height = Math.max(1, Math.round((img.naturalHeight || 512) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const blob = await new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('图片转 PNG 失败。'))), 'image/png'));
        return { blob, bytes: new Uint8Array(await blob.arrayBuffer()), previewUrl: URL.createObjectURL(blob) };
    } finally {
        URL.revokeObjectURL(url);
    }
}

async function createDefaultAvatarPngBytes(initial = '回') {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 640;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 512, 640);
    grad.addColorStop(0, '#8360c3');
    grad.addColorStop(1, '#2ebf91');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 640);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = 'bold 160px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(initial || '回').slice(0, 1), 256, 320);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return { blob, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

function characterToDraft(char) {
    const data = isObject(char?.data) ? char.data : {};
    const ext = isObject(data.extensions) ? structuredClone(data.extensions) : {};
    const meta = isObject(ext[ECHO_CARD_META]) ? ext[ECHO_CARD_META] : {};
    const greetings = [
        displayText(data.first_mes ?? char?.first_mes ?? ''),
        ...(Array.isArray(data.alternate_greetings) ? data.alternate_greetings.map(displayText) : []),
    ];
    return {
        isNew: false,
        avatar: String(char?.avatar || ''),
        avatarPreviewUrl: avatarEndpoint(char?.avatar),
        avatarChanged: false,
        avatarPngBytes: null,
        avatarBlob: null,
        cardId: String(meta.cardId || ''),
        name: displayText(data.name ?? char?.name ?? ''),
        personality: displayText(data.personality ?? char?.personality ?? ''),
        description: displayText(data.description ?? char?.description ?? ''),
        scenario: displayText(data.scenario ?? char?.scenario ?? ''),
        greetings,
        mes_example: displayText(data.mes_example ?? char?.mes_example ?? ''),
        system_prompt: displayText(data.system_prompt ?? ''),
        post_history_instructions: displayText(data.post_history_instructions ?? ''),
        creator_notes: displayText(data.creator_notes ?? char?.creatorcomment ?? ''),
        creator: displayText(data.creator ?? ''),
        version: displayText(data.character_version || meta.version || '1.0.0'),
        tags: Array.isArray(data.tags) ? data.tags.map(displayText).filter(Boolean)
            : (Array.isArray(char?.tags) ? char.tags.map(displayText).filter(Boolean) : []),
        worldbook: typeof ext.world === 'string' ? ext.world : '',
        embedWorldbook: true,
        extensions: ext,
        character_book: data.character_book || null,
        patchLog: '',
        patchEncrypt: true,
        patchPassphrase: '',
        patchScopes: { core: true, greetings: true, worldbook: true },
    };
}

function createEmptyDraft() {
    return {
        isNew: true,
        avatar: '',
        avatarPreviewUrl: '',
        avatarChanged: false,
        avatarPngBytes: null,
        avatarBlob: null,
        cardId: globalThis.crypto?.randomUUID?.() || `card-${Date.now().toString(36)}`,
        name: '',
        personality: '',
        description: '',
        scenario: '',
        greetings: [''],
        mes_example: '',
        system_prompt: '',
        post_history_instructions: '',
        creator_notes: '',
        creator: '',
        version: '1.0.0',
        tags: [],
        worldbook: '',
        embedWorldbook: true,
        extensions: {},
        character_book: null,
        patchLog: '',
        patchEncrypt: true,
        patchPassphrase: '',
        patchScopes: { core: true, greetings: true, worldbook: true },
    };
}

/** Editorial Character Dossier Studio with gallery avatar picker, theater preview, PNG & encrypted patch export/import. */
export class CharacterStudioUI {
    constructor(workbench) {
        this.workbench = workbench;
        this.page = 'list'; // 'list' | 'dossier'
        this.query = '';
        this.draft = null;
        this.dirty = false;
        this.busy = false;
        this.focusTarget = null;
        this.view = element('section', { class: 'wb-cs' });
        this.avatarInput = element('input', { type: 'file', accept: 'image/*', hidden: true });
        this.patchInput = element('input', { type: 'file', accept: '.echo-patch,.json,application/json', hidden: true });
        this.avatarInput.addEventListener('change', () => this.workbench.run(() => this.handleAvatarPicked()));
        this.patchInput.addEventListener('change', () => this.workbench.run(() => this.handlePatchFilePicked()));
        this.view.append(this.avatarInput, this.patchInput);
        this.host = element('div', { style: 'display:flex;flex-direction:column;flex:1 1 0;min-height:0;position:relative;' });
        this.focusHost = element('div', { class: 'wb-cs-focus', hidden: true });
        this.view.append(this.host, this.focusHost);
    }

    getCharacters() {
        const list = this.workbench.getContext()?.characters;
        return Array.isArray(list) ? list : [];
    }

    async refreshCharacters() {
        const context = this.workbench.getContext();
        if (typeof context.getCharacters === 'function') await context.getCharacters();
        this.render();
    }

    revokeDraftAvatar() {
        if (this.draft?.avatarChanged && this.draft.avatarPreviewUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(this.draft.avatarPreviewUrl);
        }
    }

    openList() {
        this.page = 'list';
        this.focusTarget = null;
        this.focusHost.hidden = true;
        this.render();
    }

    openCharacter(char) {
        this.revokeDraftAvatar();
        this.draft = characterToDraft(char);
        this.dirty = false;
        this.page = 'dossier';
        this.focusTarget = null;
        this.focusHost.hidden = true;
        this.render();
    }

    createNewCharacter() {
        this.revokeDraftAvatar();
        this.draft = createEmptyDraft();
        this.dirty = true;
        this.page = 'dossier';
        this.focusTarget = null;
        this.focusHost.hidden = true;
        this.render();
    }

    async handleAvatarPicked() {
        const file = this.avatarInput.files?.[0];
        this.avatarInput.value = '';
        if (!file || !this.draft) return;
        const converted = await imageFileToPngBytes(file);
        this.revokeDraftAvatar();
        this.draft.avatarBlob = converted.blob;
        this.draft.avatarPngBytes = converted.bytes;
        this.draft.avatarPreviewUrl = converted.previewUrl;
        this.draft.avatarChanged = true;
        this.dirty = true;
        this.render();
        this.workbench.notify('已从相册载入角色立绘。');
    }

    render() {
        if (this.page === 'dossier' && this.draft) this.renderDossier();
        else this.renderList();
    }

    renderList() {
        const all = this.getCharacters();
        const needle = this.query.trim().toLocaleLowerCase();
        const matches = all.filter(char => {
            if (!needle) return true;
            const d = isObject(char?.data) ? char.data : {};
            const text = [char?.name, d.name, d.extensions?.world, ...(Array.isArray(d.tags) ? d.tags : [])]
                .map(displayText).join(' ').toLocaleLowerCase();
            return text.includes(needle);
        });

        const search = element('input', {
            type: 'search', value: this.query, placeholder: '搜索角色名、标签或绑定世界书',
            autocomplete: 'off', 'aria-label': '搜索角色卡',
            oninput: () => { this.query = search.value; this.renderList(); },
        });

        const grid = element('div', { class: 'wb-cs-list-grid' });
        for (const char of matches) {
            const d = isObject(char?.data) ? char.data : {};
            const name = displayText(d.name || char?.name || char?.avatar);
            const wb = typeof d.extensions?.world === 'string' ? d.extensions.world : '';
            const greetingsCount = 1 + (Array.isArray(d.alternate_greetings) ? d.alternate_greetings.length : 0);
            const ver = displayText(d.character_version || d.extensions?.[ECHO_CARD_META]?.version || '');
            const thumb = element('div', { class: 'wb-cs-thumb' },
                char?.avatar ? element('img', { src: avatarEndpoint(char.avatar), alt: '', loading: 'lazy' }) : name.slice(0, 1));
            const chips = element('div', { class: 'wb-cs-chip-row' },
                wb ? element('span', { class: 'wb-cs-chip is-accent', text: `世界书：${wb}` }) : null,
                element('span', { class: 'wb-cs-chip', text: `开场 ${greetingsCount} 幕` }),
                ver ? element('span', { class: 'wb-cs-chip', text: `v${ver}` }) : null);
            const card = element('button', {
                type: 'button', class: 'wb-cs-char-card',
                onclick: () => this.openCharacter(char),
            }, thumb, element('div', { class: 'wb-cs-char-main' },
                element('span', { class: 'wb-cs-char-name', text: name }),
                chips));
            grid.append(card);
        }

        if (!matches.length) {
            grid.append(element('div', { class: 'wb-empty' },
                element('strong', { text: all.length ? '没有匹配的角色卡' : '还没有角色卡' }),
                element('p', { class: 'wb-help', text: all.length ? '换一个关键词试试。' : '点右上角「新建角色卡」，从立绘到开场剧幕一站式创作。' })));
        }

        const wrap = element('div', { class: 'wb-cs-list-wrap' },
            element('div', { class: 'wb-cs-list-toolbar' },
                element('p', { class: 'wb-help', text: `共 ${all.length} 张角色卡；改完直接存回酒馆，或用补丁原地更新不丢聊天记录。` }),
                element('div', { class: 'wb-library-actions' },
                    button('刷新', { glyph: 'refresh', onclick: () => this.workbench.run(() => this.refreshCharacters()) }),
                    button('导入补丁', { onclick: () => this.patchInput.click() }),
                    button('新建角色卡', { glyph: 'plus', kind: 'primary', onclick: () => this.createNewCharacter() }))),
            element('div', { class: 'wb-search' }, icon('search'), search),
            grid);

        this.host.replaceChildren(element('div', { class: 'wb-cs-scroll', 'data-wb-scroll': '' }, wrap));
    }

    renderDossier() {
        const d = this.draft;
        const totalChars = d.description.length + d.scenario.length;
        const bookData = d.worldbook ? this.workbench.store.loaded.get(d.worldbook) : null;
        const folders = bookData ? bookCategories(bookData) : [];

        const ambient = element('div', { class: 'wb-cs-ambient' },
            d.avatarPreviewUrl ? element('img', { src: d.avatarPreviewUrl, alt: '' }) : null);
        const portraitBtn = element('button', {
            type: 'button', class: 'wb-cs-portrait', title: '点击从手机相册选择立绘',
            onclick: () => this.avatarInput.click(),
        },
            d.avatarPreviewUrl ? element('img', { src: d.avatarPreviewUrl, alt: '' }) : (d.name.slice(0, 1) || '+'),
            element('span', { class: 'wb-cs-portrait-hint', text: '相册选图' }));

        const nameInput = element('input', {
            type: 'text', class: 'wb-cs-name-input', value: d.name, placeholder: '起个角色名…', autocomplete: 'off',
            oninput: () => { d.name = nameInput.value; this.dirty = true; this.updateDockStatus(); },
        });
        const tagInput = element('input', {
            type: 'text', class: 'wb-cs-tagline-input', value: d.personality, placeholder: '一句话性格与身份标签…', autocomplete: 'off',
            oninput: () => { d.personality = tagInput.value; this.dirty = true; this.updateDockStatus(); },
        });

        const hero = element('section', { class: 'wb-cs-hero' },
            ambient,
            element('div', { class: 'wb-cs-hero-inner' },
                element('div', { class: 'wb-cs-hero-nav' },
                    element('button', {
                        type: 'button', class: 'wb-cs-glass-btn',
                        onclick: () => this.openList(),
                    }, icon('back'), '角色卡集'),
                    element('button', {
                        type: 'button', class: 'wb-cs-glass-btn',
                        onclick: () => this.openMetaSheet(),
                    }, '署名与设定', icon('more'))),
                element('div', { class: 'wb-cs-hero-main' },
                    portraitBtn,
                    element('div', { class: 'wb-cs-hero-meta' },
                        element('div', { class: 'wb-cs-chip-row' },
                            element('span', { class: 'wb-cs-chip is-accent', text: d.isNew ? `首版创作 · v${d.version}` : `编辑中 · v${d.version}` })),
                        nameInput,
                        tagInput,
                        element('div', { class: 'wb-cs-stats' },
                            element('span', { text: `设定 ${totalChars} 字` }),
                            element('span', { text: '·' }),
                            element('span', { text: `${d.greetings.length} 幕开场` }),
                            d.worldbook ? [element('span', { text: '·' }), element('span', { text: `《${d.worldbook}》` })] : null)))));

        const descCard = element('button', {
            type: 'button', class: 'wb-cs-dossier-card',
            onclick: () => this.openFocus({ kind: 'desc' }),
        },
            element('div', { class: 'wb-cs-card-head' },
                element('span', { class: 'wb-cs-card-title', text: '人物核心档案' }),
                element('span', { class: 'wb-cs-card-action', text: '展开写作 ›' })),
            element('div', { class: 'wb-cs-excerpt', text: d.description || '点击进入无边框全屏稿纸，专心写角色背景、外貌与核心设定…' }),
            element('div', { class: 'wb-cs-card-foot' },
                element('span', { text: `已写 ${d.description.length} 字` }),
                element('span', { text: '支持套用内容模板' })));

        const scenCard = element('button', {
            type: 'button', class: 'wb-cs-dossier-card',
            onclick: () => this.openFocus({ kind: 'scenario' }),
        },
            element('div', { class: 'wb-cs-card-head' },
                element('span', { class: 'wb-cs-card-title', text: '故事舞台 · 初始场景' }),
                element('span', { class: 'wb-cs-card-action', text: '编辑 ›' })),
            element('div', { class: 'wb-cs-excerpt', text: d.scenario || '写下故事发生的时间、地点与氛围…' }));

        const storyboard = element('div', { class: 'wb-cs-storyboard' },
            ...d.greetings.map((text, idx) => element('button', {
                type: 'button', class: 'wb-cs-scene-card',
                onclick: () => this.openFocus({ kind: 'greeting', idx, preview: false }),
            },
                element('div', { class: 'wb-cs-scene-num' },
                    element('span', { text: idx === 0 ? '第 1 幕 · 主开场' : `第 ${idx + 1} 幕 · 备选` }),
                    element('span', { text: `${text.length} 字` })),
                element('div', { class: 'wb-cs-scene-snippet', text: text || '（空白剧幕，点击开写…）' }))),
            element('button', {
                type: 'button', class: 'wb-cs-scene-card is-add',
                onclick: () => {
                    d.greetings.push('');
                    this.dirty = true;
                    this.renderDossier();
                    this.openFocus({ kind: 'greeting', idx: d.greetings.length - 1, preview: false });
                },
            }, icon('plus'), '新建一幕'));

        const bookSelect = element('select', {
            'aria-label': '绑定主世界书',
            onchange: () => { d.worldbook = bookSelect.value; this.dirty = true; this.renderDossier(); },
        },
            element('option', { value: '', text: '暂不绑定世界书', selected: !d.worldbook }),
            ...this.workbench.books.map(book => element('option', {
                value: book.name, text: book.displayName || book.name, selected: d.worldbook === book.name,
            })));

        const worldCard = element('div', { class: 'wb-cs-world-card' },
            element('div', { class: 'wb-cs-card-head' },
                element('span', { class: 'wb-cs-card-title', text: d.worldbook ? `联动世界书：《${d.worldbook}》` : '联动世界书' }),
                d.worldbook ? element('button', {
                    type: 'button', class: 'wb-cs-glass-btn',
                    onclick: () => this.workbench.run(() => this.workbench.openStudio(d.worldbook)),
                }, '去写世界书', icon('arrowRight')) : null),
            element('div', { class: 'wb-field' }, bookSelect),
            folders.length ? element('div', { class: 'wb-cs-chip-row' },
                ...folders.slice(0, 6).map(f => element('span', { class: 'wb-cs-chip', text: `📁 ${f.name}` }))) : null);

        const deck = element('section', { class: 'wb-cs-deck' },
            element('div', { class: 'wb-cs-section-label' }, element('span', { text: '人物卷宗' }), element('span', { text: '点卡片进入无干扰稿纸' })),
            descCard,
            scenCard,
            element('div', { class: 'wb-cs-section-label' }, element('span', { text: `开场剧幕 (${d.greetings.length})` }), element('span', { text: '左右滑动翻阅' })),
            storyboard,
            element('div', { class: 'wb-cs-section-label' }, element('span', { text: '世界书联动' }), element('span', { text: '导出可一键打包内嵌' })),
            worldCard);

        this.dockDot = element('span', { class: 'wb-studio-status-dot', 'data-dirty': String(this.dirty) });
        this.dockText = element('span', { text: this.busy ? '保存中…' : this.dirty ? '草稿未存' : '已存酒馆' });
        this.saveBtn = button('保存到酒馆', {
            disabled: this.busy,
            onclick: () => this.workbench.run(() => this.saveToTavern()),
        });
        this.exportBtn = button(d.isNew ? '导出成品卡' : '导出 / 发补丁', {
            kind: 'primary', disabled: this.busy,
            onclick: () => this.openExportSheet(),
        });
        const dock = element('div', { class: 'wb-cs-dock' },
            element('span', { class: 'wb-cs-dock-status' }, this.dockDot, this.dockText),
            element('div', { class: 'wb-cs-dock-actions' }, this.saveBtn, this.exportBtn));

        this.host.replaceChildren(
            element('div', { class: 'wb-cs-scroll', 'data-wb-scroll': '' }, hero, deck),
            dock,
        );
    }

    updateDockStatus() {
        if (this.dockDot) this.dockDot.dataset.dirty = String(this.dirty);
        if (this.dockText) this.dockText.textContent = this.busy ? '保存中…' : this.dirty ? '草稿未存' : '已存酒馆';
    }

    openFocus(target) {
        this.focusTarget = target;
        this.focusHost.hidden = false;
        this.renderFocus();
    }

    closeFocus() {
        this.focusTarget = null;
        this.focusHost.hidden = true;
        this.renderDossier();
    }

    renderFocus() {
        const d = this.draft;
        const t = this.focusTarget;
        if (!d || !t) return;
        const isGreeting = t.kind === 'greeting';
        const title = t.kind === 'desc' ? '人物核心档案'
            : t.kind === 'scenario' ? '故事舞台 · 初始场景'
                : (t.idx === 0 ? '第 1 幕 · 主开场白' : `第 ${t.idx + 1} 幕 · 备选开场白`);
        const currentText = t.kind === 'desc' ? d.description
            : t.kind === 'scenario' ? d.scenario
                : (d.greetings[t.idx] ?? '');

        const rightControls = [];
        if (isGreeting) {
            if (t.idx > 0) {
                rightControls.push(element('button', {
                    type: 'button', class: 'wb-cs-glass-btn',
                    onclick: () => {
                        d.greetings.splice(t.idx, 1);
                        this.dirty = true;
                        this.closeFocus();
                        this.workbench.notify('已删除该条备选开场白。');
                    },
                }, icon('trash'), '删除'));
            }
            rightControls.push(element('button', {
                type: 'button', class: 'wb-cs-glass-btn',
                onclick: () => { t.preview = !t.preview; this.renderFocus(); },
            }, t.preview ? '返回写作' : '剧场预览'));
        } else if (t.kind === 'desc') {
            rightControls.push(element('button', {
                type: 'button', class: 'wb-cs-glass-btn',
                onclick: () => openContentTemplates(this.workbench, {
                    isActive: () => !this.focusHost.hidden && this.focusTarget?.kind === 'desc',
                    hasContent: () => Boolean(d.description.trim()),
                    fill: text => { d.description = text; this.dirty = true; this.renderFocus(); },
                }),
            }, '内容模板'));
        }

        const head = element('header', { class: 'wb-cs-focus-head' },
            element('button', { type: 'button', class: 'wb-cs-glass-btn', onclick: () => this.closeFocus() }, icon('check'), '完成'),
            element('strong', { text: title }),
            element('div', { style: 'display:inline-flex;gap:6px;' }, rightControls));

        const countNode = element('span', { text: `${currentText.length} 字` });
        let body;
        if (isGreeting && t.preview) {
            body = element('div', { class: 'wb-cs-theater' },
                element('p', { class: 'wb-help', style: 'text-align:center;', text: '模拟酒馆实际开场冒泡效果' }),
                element('div', { class: 'wb-cs-theater-msg' },
                    element('div', { class: 'wb-cs-theater-avatar' },
                        d.avatarPreviewUrl ? element('img', { src: d.avatarPreviewUrl, alt: '' }) : (d.name.slice(0, 1) || '角')),
                    element('div', { style: 'flex:1 1 0;min-width:0;' },
                        element('div', { style: 'font-size:12px;font-weight:700;margin-bottom:4px;color:var(--wb-accent);', text: d.name || '角色' }),
                        element('div', { class: 'wb-cs-theater-bubble', text: currentText || '（还没有写开场白内容）' }))));
        } else {
            body = element('textarea', {
                class: 'wb-cs-paper', value: currentText, spellcheck: false,
                placeholder: '在这里专注写作，没有任何多余表单干扰…',
                oninput: () => {
                    const val = body.value;
                    if (t.kind === 'desc') d.description = val;
                    else if (t.kind === 'scenario') d.scenario = val;
                    else d.greetings[t.idx] = val;
                    this.dirty = true;
                    countNode.textContent = `${val.length} 字`;
                },
            });
            requestAnimationFrame(() => body.focus({ preventScroll: true }));
        }

        const foot = element('footer', { class: 'wb-cs-focus-foot' },
            countNode,
            element('span', { text: isGreeting ? '点右上角可随时切「剧场预览」看读感' : '点左上角「完成」返回设定集画布' }));

        this.focusHost.replaceChildren(head, body, foot);
    }

    openMetaSheet() {
        const d = this.draft;
        const field = (label, node) => element('div', { class: 'wb-field' }, element('label', { text: label }), node);
        const creator = element('input', { type: 'text', value: d.creator, placeholder: '作者署名', oninput: () => { d.creator = creator.value; this.dirty = true; } });
        const version = element('input', { type: 'text', value: d.version, placeholder: '1.0.0', oninput: () => { d.version = version.value; this.dirty = true; } });
        const tags = element('input', {
            type: 'text', value: d.tags.join(', '), placeholder: '用逗号分隔，如：蒸汽朋克, 悬疑',
            oninput: () => { d.tags = tags.value.split(/[,，]/).map(s => s.trim()).filter(Boolean); this.dirty = true; },
        });
        const notes = element('textarea', { rows: 3, value: d.creator_notes, placeholder: '给玩家的游玩建议或说明…', oninput: () => { d.creator_notes = notes.value; this.dirty = true; } });
        const example = element('textarea', { rows: 4, value: d.mes_example, placeholder: '对话示例 (mes_example)', oninput: () => { d.mes_example = example.value; this.dirty = true; } });
        const sys = element('textarea', { rows: 3, value: d.system_prompt, placeholder: '角色独立系统提示 (可选)', oninput: () => { d.system_prompt = sys.value; this.dirty = true; } });
        const post = element('textarea', { rows: 3, value: d.post_history_instructions, placeholder: '深度提示 / 后置指令 (可选)', oninput: () => { d.post_history_instructions = post.value; this.dirty = true; } });

        const body = element('div', { class: 'wb-settings-body' },
            element('div', { class: 'wb-field-group' }, field('作者署名', creator), field('版本号', version)),
            field('标签', tags),
            field('创作者备注', notes),
            element('details', { class: 'wb-details' },
                element('summary', {}, '高级提示词与对话示例', icon('down')),
                element('div', { class: 'wb-details-body' },
                    field('对话示例', example),
                    field('独立系统提示', sys),
                    field('后置指令 (Post-History)', post))),
            button('完成', { kind: 'primary', onclick: () => { this.workbench.sheets.close(); this.renderDossier(); } }));
        this.workbench.sheets.open('署名与高阶设定', body);
    }

    async saveToTavern() {
        const d = this.draft;
        if (!d || this.busy) return false;
        const name = d.name.trim();
        if (!name) throw new Error('请先给角色起一个名字。');

        const context = this.workbench.getContext();
        if (typeof context.getRequestHeaders !== 'function') throw new Error('酒馆后端会话尚未就绪，请刷新酒馆后重试。');

        this.busy = true;
        this.updateDockStatus();
        try {
            const cardId = d.cardId || globalThis.crypto?.randomUUID?.() || `card-${Date.now().toString(36)}`;
            d.cardId = cardId;
            const version = d.version.trim() || '1.0.0';
            d.version = version;
            const extensions = {
                ...(isObject(d.extensions) ? d.extensions : {}),
                [ECHO_CARD_META]: { cardId, version, updatedAt: new Date().toISOString() },
            };
            if (d.worldbook) extensions.world = d.worldbook;
            else delete extensions.world;
            d.extensions = extensions;

            const headersNoCt = { ...context.getRequestHeaders() };
            for (const key of Object.keys(headersNoCt)) if (key.toLowerCase() === 'content-type') delete headersNoCt[key];

            let targetAvatar = d.avatar;
            if (d.isNew) {
                const avatarBlob = d.avatarBlob || (await createDefaultAvatarPngBytes(name.slice(0, 1))).blob;
                const form = new FormData();
                form.append('ch_name', name);
                form.append('description', d.description);
                form.append('personality', d.personality);
                form.append('scenario', d.scenario);
                form.append('first_mes', d.greetings[0] || '');
                form.append('mes_example', d.mes_example);
                form.append('creator_notes', d.creator_notes);
                form.append('system_prompt', d.system_prompt);
                form.append('post_history_instructions', d.post_history_instructions);
                form.append('creator', d.creator);
                form.append('character_version', version);
                form.append('tags', d.tags.join(','));
                form.append('world', d.worldbook || '');
                form.append('avatar', new File([avatarBlob], `${safeFilename(name)}.png`, { type: 'image/png' }));

                const res = await fetch('/api/characters/create', {
                    method: 'POST', headers: headersNoCt, credentials: 'same-origin', body: form,
                });
                if (!res.ok) throw new Error(`创建角色卡失败（HTTP ${res.status}）。`);
                const createdFilename = (await res.text()).trim();
                await this.refreshCharacters();
                const found = this.getCharacters().find(c => c.avatar === createdFilename)
                    || this.getCharacters().find(c => c.name === name);
                targetAvatar = found?.avatar || createdFilename;
                d.avatar = targetAvatar;
                d.isNew = false;
                d.avatarChanged = false;
            } else if (d.avatarChanged && d.avatarBlob && targetAvatar) {
                const form = new FormData();
                form.append('avatar_url', targetAvatar);
                form.append('ch_name', name);
                form.append('avatar', new File([d.avatarBlob], targetAvatar, { type: 'image/png' }));
                const res = await fetch('/api/characters/edit', {
                    method: 'POST', headers: headersNoCt, credentials: 'same-origin', body: form,
                });
                if (!res.ok) throw new Error(`更新立绘失败（HTTP ${res.status}）。`);
                d.avatarChanged = false;
            }

            if (targetAvatar) {
                const mergeBody = {
                    avatar: targetAvatar,
                    name,
                    description: d.description,
                    personality: d.personality,
                    scenario: d.scenario,
                    first_mes: d.greetings[0] || '',
                    mes_example: d.mes_example,
                    creatorcomment: d.creator_notes,
                    tags: d.tags,
                    data: {
                        name,
                        description: d.description,
                        personality: d.personality,
                        scenario: d.scenario,
                        first_mes: d.greetings[0] || '',
                        mes_example: d.mes_example,
                        creator_notes: d.creator_notes,
                        system_prompt: d.system_prompt,
                        post_history_instructions: d.post_history_instructions,
                        alternate_greetings: d.greetings.slice(1),
                        creator: d.creator,
                        character_version: version,
                        tags: d.tags,
                        extensions,
                    },
                };
                const mergeRes = await fetch('/api/characters/merge-attributes', {
                    method: 'POST',
                    headers: context.getRequestHeaders(),
                    credentials: 'same-origin',
                    body: JSON.stringify(mergeBody),
                });
                if (!mergeRes.ok) throw new Error(`保存角色属性失败（HTTP ${mergeRes.status}）。`);
                await this.refreshCharacters();
                d.avatarPreviewUrl = `${avatarEndpoint(targetAvatar)}?t=${Date.now()}`;
            }

            this.dirty = false;
            this.renderDossier();
            this.workbench.notify(`已将《${name}》保存到酒馆。`);
            return true;
        } finally {
            this.busy = false;
            this.updateDockStatus();
        }
    }

    async resolveBasePngBytes() {
        const d = this.draft;
        if (d.avatarPngBytes) return d.avatarPngBytes;
        if (d.avatar) {
            const res = await fetch(avatarEndpoint(d.avatar), { credentials: 'same-origin', cache: 'no-cache' });
            if (res.ok) return new Uint8Array(await res.arrayBuffer());
        }
        return (await createDefaultAvatarPngBytes(d.name.slice(0, 1) || '回')).bytes;
    }

    async exportCharacterPng() {
        const d = this.draft;
        if (!d.name.trim()) throw new Error('请先填写角色名称再导出。');
        const basePng = await this.resolveBasePngBytes();
        let wbData = null;
        if (d.embedWorldbook && d.worldbook) {
            wbData = await this.workbench.api.readBook(d.worldbook, { fresh: true });
        }
        const { bytes, cardId, version } = buildCharacterPngBytes(basePng, {
            name: d.name,
            description: d.description,
            personality: d.personality,
            scenario: d.scenario,
            first_mes: d.greetings[0] || '',
            alternate_greetings: d.greetings.slice(1),
            mes_example: d.mes_example,
            creator_notes: d.creator_notes,
            system_prompt: d.system_prompt,
            post_history_instructions: d.post_history_instructions,
            creator: d.creator,
            character_version: d.version,
            tags: d.tags,
            extensions: d.extensions,
            character_book: d.character_book,
        }, { worldbookName: d.worldbook, worldbookData: wbData, embedWorldbook: d.embedWorldbook });

        d.cardId = cardId;
        d.version = version;
        const filename = `${safeFilename(d.name)}_v${safeFilename(version, '1.0.0')}.png`;
        downloadBlob(new Blob([bytes], { type: 'image/png' }), filename);
        this.workbench.sheets.close();
        this.workbench.notify(`已导出成品角色卡：${filename}`);
    }

    async exportEchoPatch() {
        const d = this.draft;
        if (!d.name.trim()) throw new Error('请先填写角色名称。');
        let wbData = null;
        if (d.patchScopes.worldbook && d.worldbook) {
            wbData = await this.workbench.api.readBook(d.worldbook, { fresh: true });
        }
        const raw = await createEchoPatch({
            cardId: d.cardId,
            characterName: d.name,
            avatarFilename: d.avatar,
            cardVersion: d.version,
            changelog: d.patchLog,
            scopes: d.patchScopes,
            characterPayload: {
                name: d.name,
                description: d.description,
                personality: d.personality,
                scenario: d.scenario,
                first_mes: d.greetings[0] || '',
                alternate_greetings: d.greetings.slice(1),
                mes_example: d.mes_example,
                creator_notes: d.creator_notes,
                system_prompt: d.system_prompt,
                post_history_instructions: d.post_history_instructions,
                creator: d.creator,
                tags: d.tags,
            },
            worldbookName: d.worldbook,
            worldbookData: wbData,
            passphrase: d.patchEncrypt ? d.patchPassphrase : '',
        });
        const filename = `${safeFilename(d.name)}_v${safeFilename(d.version, '1.0.0')}.echo-patch`;
        downloadBlob(new Blob([raw], { type: 'application/json;charset=utf-8' }), filename);
        this.workbench.sheets.close();
        this.workbench.notify(`已导出${d.patchEncrypt && d.patchPassphrase.trim() ? '加密' : ''}更新补丁：${filename}`);
    }

    openExportSheet() {
        const d = this.draft;
        const embedCheck = element('input', {
            type: 'checkbox', checked: d.embedWorldbook,
            onchange: () => { d.embedWorldbook = embedCheck.checked; },
        });
        const pngSummary = element('p', {
            class: 'wb-help',
            text: d.isNew
                ? '首次新建发卡不需要补丁，直接导出这一张成品 PNG 即可（自动埋入唯一 ID 与版本号）；以后更新老卡时再使用轻量补丁。'
                : '完整成品 PNG 适合发给首次游玩的新玩家。',
        });
        const embedRow = d.worldbook ? element('label', { class: 'wb-template-row-check' },
            embedCheck, element('span', { text: `将《${d.worldbook}》打包内嵌进成品 PNG` })) : null;

        const pngBtn = button('一键打包导出成品 PNG', {
            kind: d.isNew ? 'primary' : 'secondary',
            onclick: () => this.workbench.run(() => this.exportCharacterPng()),
        });

        const parts = [pngSummary, embedRow, pngBtn];

        if (!d.isNew) {
            const logInput = element('input', {
                type: 'text', value: d.patchLog, placeholder: '写一句更新日志（玩家导入补丁时可见）',
                oninput: () => { d.patchLog = logInput.value; },
            });
            const encCheck = element('input', {
                type: 'checkbox', checked: d.patchEncrypt,
                onchange: () => { d.patchEncrypt = encCheck.checked; pwdWrap.hidden = !d.patchEncrypt; },
            });
            const pwdInput = element('input', {
                type: 'text', value: d.patchPassphrase, placeholder: '设置本次补丁的解压口令（留空则不加密）',
                oninput: () => { d.patchPassphrase = pwdInput.value; },
            });
            const pwdWrap = element('div', { class: 'wb-field', hidden: !d.patchEncrypt }, pwdInput);
            const scopeChecks = [
                ['core', '人设与场景'],
                ['greetings', '开场剧幕'],
                ...(d.worldbook ? [['worldbook', `世界书《${d.worldbook}》`]] : []),
            ].map(([key, label]) => {
                const cb = element('input', {
                    type: 'checkbox', checked: Boolean(d.patchScopes[key]),
                    onchange: () => { d.patchScopes[key] = cb.checked; },
                });
                return element('label', { class: 'wb-template-row-check', style: 'flex:0 1 auto;' }, cb, element('span', { text: label }));
            });

            parts.unshift(
                element('div', { class: 'wb-cs-world-card' },
                    element('strong', { text: '导出轻量更新补丁 (.echo-patch)' }),
                    element('p', { class: 'wb-help', text: '仅几 KB 增量补丁，给已玩上的老玩家原地热更新，不产生重复卡、不丢聊天记录。' }),
                    element('div', { class: 'wb-cs-chip-row' }, scopeChecks),
                    element('div', { class: 'wb-field' }, logInput),
                    element('label', { class: 'wb-template-row-check' }, encCheck, element('span', { text: '启用 AES-256 口令加密防盗' })),
                    pwdWrap,
                    button(`导出 v${d.version} 更新补丁包`, {
                        kind: 'primary',
                        onclick: () => this.workbench.run(() => this.exportEchoPatch()),
                    })),
            );
        }

        this.workbench.sheets.open(d.isNew ? '导出成品角色卡（首版）' : '发布更新 / 导出', element('div', { class: 'wb-settings-body' }, parts));
    }

    async handlePatchFilePicked() {
        const file = this.patchInput.files?.[0];
        this.patchInput.value = '';
        if (!file) return;
        const text = await file.text();
        const envelope = inspectEchoPatch(text);
        const chars = this.getCharacters();
        const matched = chars.find(c => envelope.cardId && c.data?.extensions?.[ECHO_CARD_META]?.cardId === envelope.cardId)
            || chars.find(c => envelope.avatarFilename && c.avatar === envelope.avatarFilename)
            || chars.find(c => envelope.characterName && (c.data?.name === envelope.characterName || c.name === envelope.characterName));

        const targetSelect = element('select', { 'aria-label': '选择要原地更新的角色卡' },
            ...chars.map(c => element('option', {
                value: c.avatar,
                text: `${displayText(c.data?.name || c.name)}（${c.avatar}）`,
                selected: matched?.avatar === c.avatar,
            })));
        const pwdInput = element('input', { type: 'password', placeholder: '输入作者提供的解压口令', autocomplete: 'off' });
        const problem = element('p', { class: 'wb-help wb-template-error', role: 'alert', hidden: true });
        const scopeLabels = [
            envelope.scopes?.core ? '人设/场景' : '',
            envelope.scopes?.greetings ? '开场剧幕' : '',
            envelope.scopes?.worldbook ? '绑定世界书' : '',
        ].filter(Boolean);

        const applyBtn = button('确认原地热更新（保留聊天记录）', {
            kind: 'primary', disabled: !chars.length,
            onclick: () => this.workbench.run(async () => {
                problem.hidden = true;
                try {
                    const payload = await decryptEchoPatch(envelope, pwdInput.value);
                    const targetAvatar = targetSelect.value;
                    const targetChar = this.getCharacters().find(c => c.avatar === targetAvatar);
                    if (!targetChar) throw new Error('请选择要更新的目标角色卡。');
                    await this.applyPatchToCharacter(targetChar, envelope, payload);
                    this.workbench.sheets.close();
                    await this.refreshCharacters();
                    this.workbench.notify(`已原地更新《${targetChar.name}》至 v${envelope.cardVersion}，聊天记录已保留。`);
                } catch (err) {
                    problem.hidden = false;
                    problem.textContent = err.message;
                }
            }),
        });

        const body = element('div', { class: 'wb-settings-body' },
            element('p', { class: 'wb-help', text: `补丁来源：${envelope.characterName || '角色卡'} · v${envelope.cardVersion}` }),
            envelope.changelog ? element('p', { class: 'wb-help', text: `更新日志：${envelope.changelog}` }) : null,
            element('div', { class: 'wb-cs-chip-row' }, ...scopeLabels.map(s => element('span', { class: 'wb-cs-chip is-accent', text: `✓ ${s}` }))),
            element('div', { class: 'wb-field' }, element('label', { text: '应用到哪张本地角色卡' }), targetSelect),
            envelope.encrypted ? element('div', { class: 'wb-field' }, element('label', { text: '解压口令（已加密）' }), pwdInput) : null,
            problem,
            applyBtn);
        this.workbench.sheets.open('导入更新补丁', body, { initialFocus: envelope.encrypted ? pwdInput : undefined });
    }

    async applyPatchToCharacter(targetChar, envelope, payload) {
        const context = this.workbench.getContext();
        const existingData = isObject(targetChar.data) ? structuredClone(targetChar.data) : {};
        const ext = isObject(existingData.extensions) ? { ...existingData.extensions } : {};
        ext[ECHO_CARD_META] = {
            cardId: envelope.cardId || ext[ECHO_CARD_META]?.cardId || '',
            version: envelope.cardVersion || '1.0.0',
            updatedAt: new Date().toISOString(),
        };

        const patchData = { ...existingData, extensions: ext, character_version: envelope.cardVersion || existingData.character_version };
        if (payload.core) {
            Object.assign(patchData, payload.core);
        }
        if (payload.greetings) {
            patchData.first_mes = payload.greetings.first_mes;
            patchData.alternate_greetings = payload.greetings.alternate_greetings;
        }
        if (payload.worldbook?.name && isObject(payload.worldbook.data)) {
            ext.world = payload.worldbook.name;
            await this.workbench.api.writeBook(payload.worldbook.name, payload.worldbook.data);
        }

        const mergeRes = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: context.getRequestHeaders(),
            credentials: 'same-origin',
            body: JSON.stringify({
                avatar: targetChar.avatar,
                name: patchData.name || targetChar.name,
                description: patchData.description,
                personality: patchData.personality,
                scenario: patchData.scenario,
                first_mes: patchData.first_mes,
                mes_example: patchData.mes_example,
                creatorcomment: patchData.creator_notes,
                tags: patchData.tags,
                data: patchData,
            }),
        });
        if (!mergeRes.ok) throw new Error(`应用补丁失败（HTTP ${mergeRes.status}）。`);
    }

    dispose() {
        this.revokeDraftAvatar();
    }
}