/**
 * 模型配置管理器（多服务商通用版）
 * 负责加载、缓存、过滤并渲染当前激活服务商的模型列表，并监听服务商变更事件自动更新。
 */
class ModelConfigManager {
    constructor() {
        this.config = null;
        this.models = [];
        this.syncStatus = {
            source: 'builtin',
            fetchedAt: null,
            error: null,
            modelCount: 0,
            hasApiKey: false,
            isConfigured: false,
            providerId: 'mimo',
            providerName: '小米 MiMo'
        };
        this.isRefreshing = false;
        this.dropdownBound = false;
        this.searchQuery = '';
        this._unsubscribeLlmUpdate = null;
    }

    /**
     * 绑定主进程广播的多服务商/模型变更事件（幂等）。
     */
    bindLlmUpdates() {
        if (this._unsubscribeLlmUpdate || !window.electronAPI?.onLlmModelsUpdated) {
            return;
        }
        this._unsubscribeLlmUpdate = window.electronAPI.onLlmModelsUpdated((payload) => {
            if (payload?.config && Array.isArray(payload.config.models)) {
                this.applyResolvedConfig(payload.config, payload.syncStatus);
                this.renderModelDropdown();
                return;
            }
            this.loadConfig(false).then(() => {
                this.renderModelDropdown();
            });
        });
    }

    /**
     * 将主进程返回的模型目录应用到本地状态并通知订阅方。
     * @param {Record<string, any>} config
     * @param {Record<string, any>} [syncStatusOverride]
     */
    applyResolvedConfig(config, syncStatusOverride) {
        this.config = config;
        this.models = (Array.isArray(config?.models) ? config.models : [])
            .filter((model) => model && model.enabled !== false)
            .sort((a, b) => {
                const scoreA = Number.isFinite(a.score) ? a.score : 0;
                const scoreB = Number.isFinite(b.score) ? b.score : 0;
                return scoreB - scoreA;
            });

        if (syncStatusOverride && typeof syncStatusOverride === 'object') {
            this.syncStatus = {
                ...this.syncStatus,
                ...syncStatusOverride,
                providerId: config?.providerId || syncStatusOverride.providerId || this.syncStatus.providerId,
                providerName: config?.providerName || syncStatusOverride.providerName || this.syncStatus.providerName,
                modelCount: this.models.length
            };
        } else {
            this.syncStatus = {
                ...this.syncStatus,
                source: config?.source || this.syncStatus.source || 'builtin',
                fetchedAt: config?.fetchedAt ?? this.syncStatus.fetchedAt,
                providerId: config?.providerId || this.syncStatus.providerId,
                providerName: config?.providerName || this.syncStatus.providerName,
                modelCount: this.models.length
            };
        }

        this.searchQuery = '';
        this.notifyConfigUpdated();
    }

    /**
     * 加载模型配置
     * @param {boolean} [forceRefresh=false] - 是否强制刷新在线模型列表
     */
    async loadConfig(forceRefresh = false) {
        try {
            let nextConfig = null;
            if (forceRefresh && window.electronAPI?.refreshModelList) {
                nextConfig = await window.electronAPI.refreshModelList();
            } else if (window.electronAPI?.loadResolvedModelConfig) {
                nextConfig = await window.electronAPI.loadResolvedModelConfig();
            } else if (window.electronAPI?.loadModelConfig) {
                nextConfig = await window.electronAPI.loadModelConfig();
            }

            if (!nextConfig || !Array.isArray(nextConfig.models)) {
                throw new Error('模型配置格式无效');
            }

            let status = null;
            if (window.electronAPI?.getModelSyncStatus) {
                try {
                    status = await window.electronAPI.getModelSyncStatus();
                } catch {
                    status = null;
                }
            }

            this.applyResolvedConfig(nextConfig, status);
            console.debug('✅ 模型配置加载成功:', this.syncStatus.providerName, this.models.length, '个模型');
            return this.config;
        } catch (error) {
            console.error('❌ 加载模型配置失败:', error);
            const fallback = this.getDefaultConfig();
            this.applyResolvedConfig(fallback, {
                source: 'builtin',
                fetchedAt: null,
                error: error.message
            });
            return this.config;
        }
    }

    /**
     * 获取离线兜底配置
     */
    getDefaultConfig() {
        return {
            version: '3.0.0',
            source: 'builtin',
            fetchedAt: null,
            providerId: 'mimo',
            providerName: '小米 MiMo',
            defaults: {
                chat: 'mimo-v2.6-flash',
                visual: 'mimo-v2.6-flash'
            },
            models: [
                {
                    id: 'mimo-v2.6-flash',
                    name: 'mimo-v2.6-flash',
                    displayName: 'mimo-v2.6-flash',
                    providerId: 'mimo',
                    providerName: '小米 MiMo',
                    providerGroup: 'MiMo',
                    appType: 'chat',
                    type: 'chat',
                    capabilities: ['text', 'code'],
                    supportsVision: false,
                    contextWindow: 128000,
                    description: '通用对话模型',
                    enabled: true,
                    score: 100
                }
            ]
        };
    }

    /**
     * 获取当前激活的服务商 ID
     * @returns {string}
     */
    getCurrentProviderId() {
        return String(this.config?.providerId || this.syncStatus?.providerId || 'default');
    }

    /**
     * 根据 ID 获取模型
     * @param {string} id
     */
    getModelById(id) {
        return this.models.find((model) => model.id === id);
    }

    /**
     * 根据名称（模型 ID）获取模型
     * @param {string} name
     */
    getModelByName(name) {
        return this.models.find((model) => model.name === name);
    }

    /**
     * 按类型获取模型列表（兼容旧调用：visual 返回支持识图的模型，其余返回全部可用对话模型）
     * @param {string} type
     */
    getModelsByType(type) {
        if (type === 'visual') {
            return this.models.filter((m) => m.supportsVision || m.capabilities?.includes('image'));
        }
        return this.models;
    }

    /**
     * 获取所有启用的模型
     */
    getAllModels() {
        return this.models;
    }

    /**
     * 获取默认模型
     * @param {string} [type='chat']
     * @returns {Object|null}
     */
    getDefaultModel(type = 'chat') {
        if (type === 'visual') {
            const preferredVisual = this.config?.defaults?.visual;
            const visualModel = preferredVisual ? this.getModelByName(preferredVisual) : null;
            if (visualModel) return visualModel;
            const firstVision = this.models.find((m) => m.supportsVision || m.capabilities?.includes('image'));
            if (firstVision) return firstVision;
        }
        const preferredChat = this.config?.defaults?.chat;
        const chatModel = preferredChat ? this.getModelByName(preferredChat) : null;
        return chatModel || this.models[0] || null;
    }

    /**
     * 获取当前服务商下用户上次选用的首选模型名
     * @param {string} [type='chat']
     * @returns {string|null}
     */
    getPreferredModelName(type = 'chat') {
        const providerId = this.getCurrentProviderId();
        try {
            const providerKey = `fastHardwarePreferredModel_${providerId}`;
            const storedByProvider = window.localStorage?.getItem(providerKey);
            if (storedByProvider && this.getModelByName(storedByProvider)) {
                return storedByProvider;
            }
            const legacyKey = `fastHardwarePreferredModel_${type}`;
            const storedLegacy = window.localStorage?.getItem(legacyKey);
            if (storedLegacy && this.getModelByName(storedLegacy)) {
                return storedLegacy;
            }
        } catch (error) {
            console.warn('⚠️ 读取本地模型偏好失败:', error.message);
        }

        const defaultModel = this.getDefaultModel(type);
        return defaultModel?.name || null;
    }

    /**
     * 保存当前服务商的首选模型名
     * @param {string} modelName
     */
    savePreferredModelName(modelName) {
        if (!modelName) return;
        const providerId = this.getCurrentProviderId();
        try {
            window.localStorage?.setItem(`fastHardwarePreferredModel_${providerId}`, modelName);
            window.localStorage?.setItem('fastHardwarePreferredModel_chat', modelName);
        } catch (error) {
            console.warn('⚠️ 保存模型偏好失败:', error.message);
        }
    }

    /**
     * 格式化上下文窗口展示（如 128K / 64K）
     * @param {number} contextWindow
     * @returns {string}
     */
    formatContextWindow(contextWindow) {
        const n = Number(contextWindow);
        if (!Number.isFinite(n) || n <= 0) return '';
        if (n >= 1000000) return `${(n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1)}M 上下文`;
        if (n >= 1000) return `${Math.round(n / 1000)}K 上下文`;
        return `${n} 上下文`;
    }

    /**
     * 获取同步来源文案
     * @param {string} source
     * @returns {string}
     */
    getSourceLabel(source) {
        const sourceLabels = {
            remote: '在线同步',
            cache: '本地缓存',
            manual: '手动配置',
            builtin: '推荐预设'
        };
        return sourceLabels[source] || '本地列表';
    }

    /**
     * 获取头部同步状态文案
     * @returns {string}
     */
    getSyncStatusText() {
        const providerName = this.syncStatus.providerName || this.config?.providerName || 'AI 服务';
        const sourceLabel = this.getSourceLabel(this.syncStatus.source);
        const modelCount = this.models.length;
        return `${providerName} · ${sourceLabel} (${modelCount})`;
    }

    /**
     * 获取同步时间或提示文案
     * @returns {string}
     */
    getSyncTimeText() {
        if (this.syncStatus.isConfigured === false) {
            return '尚未配置服务商，请前往「系统设置 → AI 模型服务」配置';
        }
        if (this.syncStatus.error) {
            return `在线刷新失败：${this.syncStatus.error}`;
        }
        if (!this.syncStatus.fetchedAt) {
            return '点击右侧「刷新」可重新拉取在线模型列表';
        }
        const date = new Date(this.syncStatus.fetchedAt);
        if (Number.isNaN(date.getTime())) {
            return '已同步';
        }
        return `更新于 ${date.toLocaleTimeString()}`;
    }

    /**
     * 触发模型配置更新事件
     */
    notifyConfigUpdated() {
        document.dispatchEvent(new CustomEvent('model-config-updated', {
            detail: {
                config: this.config,
                models: this.models,
                syncStatus: this.syncStatus
            }
        }));
    }

    /**
     * HTML 转义
     * @param {string} str
     * @returns {string}
     */
    escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    /**
     * 渲染单一搜索式模型选择器 UI（去除思考 Tab，采用「单列表 + 搜索框 + 识图小角标」）
     */
    renderModelDropdown() {
        const dropdown = document.getElementById('model-dropdown');
        if (!dropdown) {
            console.error('❌ 找不到模型选择器容器');
            return;
        }

        const wasFocusedOnSearch = document.activeElement?.classList?.contains('model-search-input');
        const selectionStart = wasFocusedOnSearch ? document.activeElement.selectionStart : null;

        dropdown.innerHTML = '';

        const canRefreshRemote = this.syncStatus.isConfigured !== false;
        const refreshTitle = canRefreshRemote
            ? '从当前服务商拉取最新在线模型列表'
            : '请先在「系统设置 → AI 模型服务」中完成配置';

        const header = document.createElement('div');
        header.className = 'model-dropdown-header';
        header.innerHTML = `
            <div class="model-sync-meta">
                <span class="model-sync-source">${this.escapeHtml(this.getSyncStatusText())}</span>
                <span class="model-sync-time" title="${this.escapeHtml(this.getSyncTimeText())}">${this.escapeHtml(this.getSyncTimeText())}</span>
            </div>
            <button class="model-refresh-btn" type="button" data-action="refresh-models" ${this.isRefreshing || !canRefreshRemote ? 'disabled' : ''} title="${this.escapeHtml(refreshTitle)}">
                ${this.isRefreshing ? '刷新中...' : '刷新'}
            </button>
        `;
        dropdown.appendChild(header);

        // 模型较多（> 5 个）或存在搜索词时展示轻量搜索框，减少儿童/教师翻找成本
        if (this.models.length > 5 || this.searchQuery) {
            const searchWrap = document.createElement('div');
            searchWrap.className = 'model-search-wrap';
            searchWrap.innerHTML = `<input type="text" class="model-search-input" placeholder="搜索模型名称或 ID..." value="${this.escapeHtml(this.searchQuery)}" />`;
            dropdown.appendChild(searchWrap);
        }

        const body = document.createElement('div');
        body.className = 'model-dropdown-body';
        dropdown.appendChild(body);

        this.renderModelListIntoBody(body);

        if (!this.dropdownBound) {
            dropdown.addEventListener('click', (event) => {
                if (event.target.closest('.model-search-input')) {
                    event.stopPropagation();
                    return;
                }

                const refreshButton = event.target.closest('[data-action="refresh-models"]');
                if (refreshButton) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (refreshButton instanceof HTMLButtonElement && refreshButton.disabled) {
                        return;
                    }
                    this.refreshConfig();
                    return;
                }

                const option = event.target.closest('.model-option');
                if (option && window.chatManager) {
                    const modelName = option.getAttribute('data-model');
                    const modelType = option.getAttribute('data-type') || 'chat';
                    window.chatManager.selectModel(modelName, modelType);
                }
            });

            dropdown.addEventListener('input', (event) => {
                const input = event.target.closest('.model-search-input');
                if (!input) return;
                event.stopPropagation();
                this.searchQuery = String(input.value || '');
                const listBody = dropdown.querySelector('.model-dropdown-body');
                if (listBody) {
                    this.renderModelListIntoBody(listBody);
                }
            });

            this.dropdownBound = true;
        }

        if (wasFocusedOnSearch) {
            const newInput = dropdown.querySelector('.model-search-input');
            if (newInput) {
                newInput.focus();
                if (typeof selectionStart === 'number') {
                    newInput.setSelectionRange(selectionStart, selectionStart);
                }
            }
        }

        if (window.chatManager?.selectedModel) {
            window.chatManager.updateModelSelection(window.chatManager.selectedModel);
        }
    }

    /**
     * 仅局部重绘模型选项列表（用于搜索实时过滤，不重绘输入框避免失焦）。
     * @param {HTMLElement} body
     */
    renderModelListIntoBody(body) {
        body.innerHTML = '';
        const q = String(this.searchQuery || '').trim().toLowerCase();
        const selectedName = window.chatManager?.selectedModel || '';
        const preferredName = this.getPreferredModelName('chat');

        const filtered = this.models.filter((m) => {
            if (!q) return true;
            return (
                String(m.displayName || '').toLowerCase().includes(q) ||
                String(m.name || '').toLowerCase().includes(q) ||
                String(m.providerGroup || '').toLowerCase().includes(q)
            );
        });

        if (filtered.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'model-empty-state';
            empty.textContent = q
                ? `未找到匹配「${this.searchQuery}」的模型`
                : '当前服务商暂无可用模型，请前往「系统设置 → AI 模型服务」检查配置或手动添加模型 ID。';
            body.appendChild(empty);
            return;
        }

        const sorted = [...filtered].sort((a, b) => {
            if (a.name === selectedName && b.name !== selectedName) return -1;
            if (b.name === selectedName && a.name !== selectedName) return 1;
            if (a.name === preferredName && b.name !== preferredName) return -1;
            if (b.name === preferredName && a.name !== preferredName) return 1;
            return (b.score || 0) - (a.score || 0);
        });

        const group = document.createElement('div');
        group.className = 'model-group';

        sorted.forEach((model) => {
            const option = document.createElement('div');
            option.className = 'model-option';
            option.setAttribute('data-model', model.name);
            option.setAttribute('data-model-id', model.id);
            option.setAttribute('data-type', model.supportsVision ? 'visual' : 'chat');
            if (model.name === preferredName) {
                option.classList.add('preferred');
            }
            if (selectedName === model.name) {
                option.classList.add('selected');
            }

            const badges = [];
            if (model.supportsVision || model.capabilities?.includes('image')) {
                badges.push('<span class="model-vision-badge" title="支持图片理解">识图</span>');
            }
            if (model.isManual) {
                badges.push('<span class="model-manual-badge" title="手动添加的模型 ID">自定义</span>');
            }
            const ctxLabel = this.formatContextWindow(model.contextWindow);
            const subLine = [model.name, ctxLabel].filter(Boolean).join(' · ');

            option.innerHTML = `
                <div class="model-option-main">
                    <span class="model-option-title" title="${this.escapeHtml(model.name)}">${this.escapeHtml(model.displayName)}</span>
                    ${badges.length ? `<span class="model-badges">${badges.join('')}</span>` : ''}
                </div>
                <span class="model-price">${this.escapeHtml(subLine)}</span>
            `;
            group.appendChild(option);
        });

        body.appendChild(group);
    }

    /**
     * 手动刷新模型列表
     */
    async refreshConfig() {
        if (this.isRefreshing) {
            return;
        }

        if (this.syncStatus.isConfigured === false) {
            if (window.showNotification) {
                window.showNotification('请先在「系统设置 → AI 模型服务」完成配置', 'warning');
            }
            return;
        }

        const dropdown = document.getElementById('model-dropdown');
        this.isRefreshing = true;
        this.renderModelDropdown();
        dropdown?.classList.add('active');

        try {
            await this.loadConfig(true);
            this.renderModelDropdown();
            dropdown?.classList.add('active');
            if (window.showNotification) {
                if (this.syncStatus.error) {
                    window.showNotification(`刷新失败：${this.syncStatus.error}`, 'warning');
                } else {
                    window.showNotification(
                        `${this.syncStatus.providerName} 模型列表已刷新，共 ${this.models.length} 个可用模型`,
                        'success'
                    );
                }
            }
        } catch (error) {
            console.error('❌ 刷新模型列表失败:', error);
            dropdown?.classList.add('active');
            if (window.showNotification) {
                window.showNotification('模型列表刷新失败，已保留当前结果', 'error');
            }
        } finally {
            this.isRefreshing = false;
            this.renderModelDropdown();
            dropdown?.classList.add('active');
        }
    }

    /**
     * 兼容旧方法：获取类型中文名
     * @param {string} type
     */
    getTypeLabel(type) {
        const typeLabels = {
            chat: '对话',
            visual: '识图'
        };
        return typeLabels[type] || '对话';
    }
}

window.modelConfigManager = new ModelConfigManager();

/**
 * 首次完成模型列表 loadConfig + 下拉渲染，并订阅主进程服务商变更事件。
 * @type {Promise<void>}
 */
window.whenModelConfigLoaded = (async () => {
    if (document.readyState === 'loading') {
        await new Promise((resolve) => {
            document.addEventListener('DOMContentLoaded', resolve, { once: true });
        });
    }
    window.modelConfigManager.bindLlmUpdates();
    await window.modelConfigManager.loadConfig();
    window.modelConfigManager.renderModelDropdown();
})();
