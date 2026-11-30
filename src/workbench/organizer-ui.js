import { historyConnectionInfo } from '../history/scheduler-history.js';
import { organizationBackupName } from '../worldbook/organization-index.js';
import { ORGANIZATION_BATCH_SIZE } from '../worldbook/organization-plan.js';
import { schedulingCopyName, schedulingCopySource } from '../worldbook/scheduling-copy.js';
import { clone, contextKey } from './workbench-state.js';
import { scrollRegion } from './workbench-scroll.js';
import { button, element } from './workbench-utils.js';

const PAGE_SIZE = 24;
const keysText = keys => keys.length ? keys.join('、') : '未填写';
const KIND_LABEL = { green: '绿灯', blue: '蓝灯', vector: '向量' };

export class OrganizerUI {
    constructor(board) {
        this.board = board;
        this.view = element('section', { class: 'wb-feature-view' });
        this.actions = element('div', { class: 'wb-organize-actions' });
        this.message = '';
    }

    open(book) {
        if (book !== this.book) {
            if (this.draft?.pending) throw new Error(`请先回到《${this.book}》核对上次写回结果。`);
            this.cancel();
            const source = schedulingCopySource(this.board.store.loaded.get(book), book) || book;
            Object.assign(this, { book, source, target: schedulingCopyName(source), copyData: null,
                job: null, draft: null, savedProgress: null, message: '', error: '', page: 0 });
        }
        this.render();
        if (!this.draft && !this.job) void this.refreshProgress();
    }

    async refreshProgress() {
        const book = this.book;
        const request = this.progressRequest = (this.progressRequest || 0) + 1;
        let status;
        try { status = await this.board.organizer.statusFor(book); }
        catch { return; /* Starting analysis will surface any read or name conflict. */ }
        if (this.board.view !== 'organizer' || !this.board.root || book !== this.book || request !== this.progressRequest
            || this.draft || this.job || this.saving || this.board.store.busy) return;
        Object.assign(this, { source: status.source, target: status.book, copyData: status.baseline, savedProgress: status.progress });
        if (status.baseline) this.board.store.remember(status.book, status.baseline);
        this.render();
    }

    cancel() {
        this.job?.abort();
    }

    contextChanged() {
        this.cancel();
        if (this.draft && !this.saving && !this.draft.pending) {
            this.draft = null;
            this.error = '';
            this.message = '当前聊天已切换，已关闭预览。未写回调度副本，本机已有进度会保留。';
            this.render();
            void this.refreshProgress();
        }
    }

    connection(context = this.board.getContext(), config = this.board.director.config) {
        const info = historyConnectionInfo(context, config);
        return [info.schemeName, info.model].filter(Boolean).join(' / ');
    }

    assertAvailable() {
        if (this.board.categories.pending) throw new Error('请先核对上次分类保存结果。');
        this.board.organizer.assertIdle();
    }

    async start() {
        this.assertAvailable();
        if (this.board.apiSettings?.dirty) throw new Error('请先保存或放弃尚未保存的 API 设置。');
        const { board, book, target } = this;
        const current = board.getContext();
        // Use the connection settings shown here even if the host UI changes while making the backup.
        const context = { ...current, chatCompletionSettings: clone(current.chatCompletionSettings) };
        const config = clone(board.director.config);
        const origin = contextKey(context);
        const continuing = Boolean(this.savedProgress);
        const choice = await board.sheets.choose(continuing ? '继续整理调度副本？' : '整理副本并发送全文？', element('div', {},
            element('p', { text: `原书：《${this.source}》` }),
            element('p', { text: `调度副本：《${this.target}》` }),
            element('p', { text: `API 方案：${this.connection(context, config)}` }),
            element('p', { class: 'wb-help', text: `首次复制原书，之后复用已有副本。备份副本后按每批最多 ${ORGANIZATION_BATCH_SIZE} 个完整条目发送原文（含禁用条目）；已校验且未修改的条目不重复发送。整理结束后先展示预览，不会改动原书。` })),
        [{ label: '取消', value: 'cancel' }, { label: continuing ? '继续整理' : '备份副本并发送全文', value: 'start', kind: 'primary' }]);
        if (choice !== 'start' || book !== this.book || board.view !== 'organizer' || contextKey(board.getContext()) !== origin) return;
        await this.prepare((signal, progress) => board.organizer.prepare(book, { context, config, expected: target, signal, onProgress: progress }));
    }

    async restore() {
        this.assertAvailable();
        const book = this.book;
        await this.prepare(signal => this.board.organizer.prepareRestore(book, signal));
    }

    async prepare(action) {
        if (this.job || this.saving || this.draft?.pending) return;
        const job = new AbortController();
        Object.assign(this, { job, error: '', message: '', page: 0, draft: null });
        this.progress = '正在读取世界书…';
        this.render();
        try {
            const draft = await action(job.signal, text => {
                if (this.job !== job || job.signal.aborted) return;
                this.progress = text;
                if (this.progressNode) this.progressNode.textContent = text;
            });
            if (this.job === job && !job.signal.aborted) {
                Object.assign(this, { draft, source: draft.source, target: draft.book, copyData: draft.baseline });
            }
        } catch (error) {
            if (this.job === job && !job.signal.aborted) this.error = error.message || '整理未完成，未写回调度副本。';
        } finally {
            this.board.onBindingsChanged();
            if (this.job === job) {
                this.job = null;
                if (job.signal.aborted) this.message = '已取消，未写回调度副本。已创建的副本、备份和整理进度会保留。';
                this.render();
                if (!this.draft) void this.refreshProgress();
            }
        }
    }

    async discardPreview() {
        const draft = this.draft;
        if (!draft || draft.pending || this.saving) return;
        this.saving = true;
        this.render();
        try {
            await this.board.organizer.discardDraft(draft);
            if (this.draft !== draft) return;
            this.draft = null;
            this.savedProgress = null;
            this.error = '';
            this.message = '已放弃预览，未写回调度副本。';
        } finally {
            this.saving = false;
            this.render();
            if (!this.draft) void this.refreshProgress();
        }
    }

    async apply() {
        const draft = this.draft;
        if (!draft || this.saving) return;
        this.assertAvailable();
        const restoring = draft.action === 'restore';
        if (!draft.pending) {
            const label = restoring ? '恢复调度副本' : '确认写回副本';
            const choice = await this.board.sheets.choose(`${label}？`, element('div', {},
                element('p', { text: `《${draft.book}》将保存为 ${draft.afterCount} 个条目。备份：《${draft.backup}》。` }),
                element('p', { class: 'wb-help', text: restoring
                    ? '只用备份替换调度副本。备份之后的编辑不会保留，请先另存仍需要的内容。原书不变。'
                    : '拆分条目、分类、绿灯关键词和目录只写入调度副本。原书及其酒馆挂载不变。' })),
            [{ label: '取消', value: 'cancel' }, { label, value: 'write', kind: restoring ? 'danger' : 'primary' }]);
            if (choice !== 'write' || draft !== this.draft || this.board.view !== 'organizer') return;
        }
        this.saving = true;
        this.error = '';
        this.message = '';
        this.render();
        try {
            const result = await this.board.organizer.apply(draft);
            if (result.written) {
                this.draft = null;
                this.savedProgress = null;
                this.copyData = this.board.store.loaded.get(draft.book);
                this.message = restoring ? `已从《${draft.backup}》恢复《${draft.book}》。`
                    : `已将 ${draft.afterCount} 个条目写回《${draft.book}》。备份《${draft.backup}》已保留。`;
                if (result.warning) this.message += ` ${result.warning}`;
                this.board.onBindingsChanged();
            } else this.message = '调度副本仍是写回前的版本。可重新确认写回，或放弃预览。';
        } catch (error) {
            this.error = error.message || '未能保存，请重新读取调度副本。';
        } finally {
            this.saving = false;
            this.render();
        }
    }

    groupView(group) {
        const count = group.children.length;
        const details = element('details', { class: 'wb-organize-group' }, element('summary', {},
            element('strong', { text: group.title }), element('span', { class: 'wb-help', text: `#${group.uid}　${KIND_LABEL[group.kind]}　${count > 1 ? `拆为 ${count} 条` : '不拆分'}` })));
        details.addEventListener('toggle', () => {
            if (!details.open || details.childElementCount > 1) return;
            const rows = group.children.map(part => element('li', { class: 'wb-organize-part' },
                element('strong', { text: `${part.title}　#${part.uid}` }),
                element('p', { text: `分类：${part.category}` }),
                group.kind === 'green' ? element('p', { text: `主关键词：${keysText(part.keywords)}` }) : null,
                element('p', { class: 'wb-help', text: `摘要：${part.summary}` }),
                element('details', { class: 'wb-organize-slice' }, element('summary', { text: '查看对应原文' }),
                    part.content ? element('pre', { text: part.content }) : element('p', { class: 'wb-help', text: '原条目无正文' }))));
            details.append(element('div', { class: 'wb-organize-group-body' },
                element('p', { class: 'wb-help', text: `原分类：${group.category || '未分类'}${group.kind === 'green' ? `；原关键词：${keysText(group.keywords)}` : ''}` }),
                group.restriction ? element('p', { class: 'wb-help', text: `保留整条：${group.restriction}。` }) : null,
                element('ol', {}, rows)));
        });
        return details;
    }

    render() {
        const { board, draft } = this;
        const data = this.copyData && (board.store.loaded.get(this.target) || this.copyData);
        const backup = organizationBackupName(data, this.target);
        const ready = backup && board.organizationDirectory(data)?.size;
        const state = ready ? '调度目录已就绪' : data ? '副本暂无有效目录' : '首次整理时创建副本';
        const title = element('div', { class: 'wb-organize-title' },
            element('h2', { text: this.target }), element('p', { class: 'wb-help', text: `原书：《${this.source}》 · ${state}` }));
        const content = element('div', { class: 'wb-organize-body' }, title);
        this.progressNode = element('p', { class: 'wb-help wb-organize-status', role: 'status', text: this.job ? this.progress : this.saving ? '正在处理写回…' : this.message });
        const showCopy = data && this.target !== this.book;
        const controls = [button(showCopy ? '查看副本条目' : '返回条目列表', { glyph: 'back', disabled: this.saving,
            onclick: () => {
                this.cancel();
                if (showCopy) board.run(() => board.selectBook(this.target));
                else board.renderEntries();
            } })];
        if (this.job) {
            content.append(this.progressNode);
            controls.push(button('取消分析', { onclick: () => this.cancel() }));
        } else if (draft) {
            const restoring = draft.action === 'restore';
            const beforeCount = Object.keys(draft.baseline.entries).length;
            content.append(element('p', { class: 'wb-organize-preview', text: restoring
                ? `恢复预览：副本中 ${beforeCount} 个条目将替换为备份中的 ${draft.afterCount} 个条目。`
                : `副本整理预览：${beforeCount} 个条目 → ${draft.afterCount} 个条目。原文可按顺序完整拼回。` }),
            element('p', { class: 'wb-help', text: `副本备份：《${draft.backup}》` }), this.progressNode);
            if (!restoring) {
                content.append(element('p', { class: 'wb-help', text: '展开条目可核对分类、原词／新词和对应原文。副本里的固定和排除继承到子条，固定仍受调度预算限制。' }));
                const pages = Math.max(1, Math.ceil(draft.groups.length / PAGE_SIZE));
                const page = this.page;
                if (pages > 1) content.append(element('div', { class: 'wb-organize-pages' },
                    button('上一页', { disabled: page === 0, onclick: () => { this.page--; this.render(); } }),
                    element('span', { class: 'wb-help', text: `${page + 1} / ${pages}` }),
                    button('下一页', { disabled: page + 1 >= pages, onclick: () => { this.page++; this.render(); } })));
                const list = element('div', { class: 'wb-organize-groups' }, draft.groups.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(group => this.groupView(group)));
                content.append(list);
            }
            if (!draft.pending) controls.push(button('放弃预览', { disabled: this.saving, onclick: () => board.run(() => this.discardPreview()) }));
            if (!draft.conflict) controls.push(button(draft.pending ? '核对保存结果' : restoring ? '恢复调度副本' : '确认写回副本', {
                kind: restoring && !draft.pending ? 'danger' : 'primary', glyph: draft.pending ? 'refresh' : 'save',
                disabled: this.saving, onclick: () => board.run(() => this.apply()),
            }));
        } else {
            content.append(element('p', { text: `只在调度副本上整理。备份副本后，按每批最多 ${ORGANIZATION_BATCH_SIZE} 个完整条目发送原文，不截断、不把单条拆成多次请求。` }),
                element('p', { class: 'wb-help', text: `当前 API 方案：${this.connection()}` }));
            if (this.savedProgress) content.append(element('p', { class: 'wb-help',
                text: `本机已有 ${this.savedProgress.count} 条已校验的草稿。继续时核对副本，只发送仍需处理的条目。` }));
            if (backup) {
                content.append(element('p', { class: 'wb-help', text: `最近备份：《${backup}》` }));
                controls.push(button('预览恢复备份', { glyph: 'refresh', onclick: () => board.run(() => this.restore()) }));
            }
            content.append(this.progressNode);
            controls.push(button(this.savedProgress ? '继续整理' : '整理调度副本', { kind: 'primary', glyph: 'layers', onclick: () => board.run(() => this.start()) }));
        }
        if (this.error) title.after(element('p', { class: 'wb-error wb-organize-error', role: 'alert', text: this.error }));
        this.view.replaceChildren(scrollRegion(content, 'wb-fill-scroll'));
        this.actions.replaceChildren(...controls);
        if (board.view === 'organizer') board.scrollbars?.refresh();
    }
}
