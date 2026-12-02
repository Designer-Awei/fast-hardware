/**
 * @fileoverview 多服务商配置与分服务商模型缓存持久化模块（默认服务商为小米 MiMo）。
 */

'use strict';

const fs = require('fs').promises;
const path = require('path');
const {
  getProviderPresets,
  getProviderPresetById,
  normalizeBaseUrl,
  parseManualModelIds
} = require('./provider-presets');

const STORE_VERSION = 1;
const DEFAULT_PROVIDER_ID = 'mimo';

/**
 * 脱敏展示 API Key（仅保留前 4 位与后 4 位）。
 * @param {string} apiKey
 * @returns {string}
 */
function maskApiKey(apiKey) {
  const s = String(apiKey || '').trim();
  if (!s) return '';
  if (s.length <= 10) return `${s.slice(0, 2)}***${s.slice(-2)}`;
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

/**
 * 创建多服务商配置存储实例。
 * @param {{
 *   configFilePath: string,
 *   modelCacheFilePath: string
 * }} options
 */
function createProviderStore(options) {
  const configFilePath = String(options.configFilePath || '').trim();
  const modelCacheFilePath = String(options.modelCacheFilePath || '').trim();

  /**
   * 构造默认空仓库结构。
   * @returns {{ version: number, activeProviderId: string, providers: Record<string, any> }}
   */
  function createEmptyStore() {
    /** @type {Record<string, any>} */
    const providers = {};
    for (const preset of getProviderPresets()) {
      providers[preset.id] = {
        id: preset.id,
        name: preset.name,
        api: preset.api,
        baseUrl: preset.baseUrl,
        apiKey: '',
        defaultModel: preset.defaultModel,
        manualModels: []
      };
    }
    return {
      version: STORE_VERSION,
      activeProviderId: DEFAULT_PROVIDER_ID,
      providers
    };
  }

  /**
   * 将落盘数据与最新预设补齐合并。
   * @param {any} raw
   * @returns {{ version: number, activeProviderId: string, providers: Record<string, any> }}
   */
  function mergeWithPresets(raw) {
    const base = createEmptyStore();
    if (!raw || typeof raw !== 'object') {
      return base;
    }

    const rawProviders = raw.providers && typeof raw.providers === 'object' ? raw.providers : {};
    for (const [id, entry] of Object.entries(rawProviders)) {
      if (!entry || typeof entry !== 'object') continue;
      const preset = getProviderPresetById(id);
      // 跳过已下线的历史内置服务商（如旧 siliconflow），自定义或现存预设照常保留
      if (!preset && id !== 'custom') continue;
      base.providers[id] = {
        id,
        name: String(entry.name || preset?.name || id).trim(),
        api: String(entry.api || preset?.api || 'openai-completions').trim(),
        baseUrl: normalizeBaseUrl(entry.baseUrl, preset?.baseUrl || ''),
        apiKey: String(entry.apiKey || '').trim(),
        defaultModel: String(entry.defaultModel || preset?.defaultModel || '').trim(),
        manualModels: parseManualModelIds(entry.manualModels)
      };
    }

    const activeId = String(raw.activeProviderId || DEFAULT_PROVIDER_ID).trim();
    base.activeProviderId = base.providers[activeId] ? activeId : DEFAULT_PROVIDER_ID;
    return base;
  }

  /**
   * 写入配置文件到磁盘。
   * @param {{ version: number, activeProviderId: string, providers: Record<string, any> }} store
   */
  async function writeStoreFile(store) {
    await fs.mkdir(path.dirname(configFilePath), { recursive: true });
    await fs.writeFile(configFilePath, JSON.stringify(store, null, 2), 'utf8');
  }

  /**
   * 读取完整配置。
   * @returns {Promise<{ version: number, activeProviderId: string, providers: Record<string, any> }>}
   */
  async function loadStore() {
    let parsed = null;
    try {
      const text = await fs.readFile(configFilePath, 'utf8');
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }

    return mergeWithPresets(parsed);
  }

  /**
   * 判断单个服务商是否处于“可用/已配置”状态。
   * @param {Record<string, any>} entry
   * @returns {boolean}
   */
  function isProviderConfigured(entry) {
    if (!entry || typeof entry !== 'object') return false;
    const preset = getProviderPresetById(entry.id);
    const hasBaseUrl = Boolean(normalizeBaseUrl(entry.baseUrl, preset?.baseUrl || ''));
    if (!hasBaseUrl) return false;
    if (preset && preset.requiresApiKey === false) {
      if (entry.id === 'custom') {
        return hasBaseUrl;
      }
      // Ollama 只要有 Base URL 且已明确保存/选中即视为可连通，或者有自定义值
      return Boolean(entry.apiKey || entry.configured === true || hasBaseUrl);
    }
    return Boolean(String(entry.apiKey || '').trim());
  }

  /**
   * 获取当前激活的服务商完整运行时配置（仅主进程内部使用，含明文 apiKey）。
   * @returns {Promise<Record<string, any>>}
   */
  async function getActiveProvider() {
    const store = await loadStore();
    const activeId = store.activeProviderId || DEFAULT_PROVIDER_ID;
    const entry = store.providers[activeId] || store.providers[DEFAULT_PROVIDER_ID];
    const preset = getProviderPresetById(entry.id);
    const baseUrl = normalizeBaseUrl(entry.baseUrl, preset?.baseUrl || '');
    const apiKey = String(entry.apiKey || '').trim();
    const isConfigured = isProviderConfigured({ ...entry, baseUrl, apiKey });

    return {
      ...entry,
      api: entry.api || preset?.api || 'openai-completions',
      baseUrl,
      apiKey,
      requiresApiKey: preset ? preset.requiresApiKey : false,
      isCustom: preset ? preset.isCustom : true,
      keyHintUrl: preset?.keyHintUrl || '',
      keyHintLabel: preset?.keyHintLabel || '',
      fallbackModels: preset?.fallbackModels ? [...preset.fallbackModels] : [],
      hasApiKey: Boolean(apiKey),
      isConfigured
    };
  }

  /**
   * 返回面向渲染进程的公开配置视图（含每个预设元信息与脱敏状态）。
   * @param {{ includeActivePlainKey?: boolean }} [opts]
   * @returns {Promise<{ activeProviderId: string, activeProvider: Record<string, any>, providers: Array<Record<string, any>> }>}
   */
  async function getRendererConfig(opts = {}) {
    const store = await loadStore();
    const activeId = store.activeProviderId || DEFAULT_PROVIDER_ID;
    const presets = getProviderPresets();
    const providers = presets.map((preset) => {
      const saved = store.providers[preset.id] || {};
      const baseUrl = normalizeBaseUrl(saved.baseUrl, preset.baseUrl);
      const apiKey = String(saved.apiKey || '').trim();
      const configured =
        preset.id === 'ollama'
          ? Boolean(activeId === 'ollama' && baseUrl) || Boolean(saved.configured)
          : isProviderConfigured({ ...saved, id: preset.id, baseUrl, apiKey });
      return {
        id: preset.id,
        name: String(saved.name || preset.name).trim(),
        api: String(saved.api || preset.api),
        baseUrl,
        defaultBaseUrl: preset.baseUrl,
        requiresApiKey: preset.requiresApiKey,
        keyPlaceholder: preset.keyPlaceholder,
        keyHintUrl: preset.keyHintUrl,
        keyHintLabel: preset.keyHintLabel,
        isCustom: preset.isCustom,
        defaultModel: String(saved.defaultModel || preset.defaultModel || '').trim(),
        manualModels: parseManualModelIds(saved.manualModels),
        hasApiKey: Boolean(apiKey),
        maskedApiKey: maskApiKey(apiKey),
        apiKey: opts.includeActivePlainKey ? apiKey : undefined,
        isConfigured: configured
      };
    });

    const activeProvider =
      providers.find((p) => p.id === activeId) || providers[0];

    return {
      activeProviderId: activeProvider.id,
      activeProvider,
      providers
    };
  }

  /**
   * 保存指定服务商配置，并可选切换为当前激活服务商。
   * @param {{
   *   providerId: string,
   *   name?: string,
   *   baseUrl?: string,
   *   apiKey?: string,
   *   defaultModel?: string,
   *   manualModels?: string[]|string,
   *   api?: string,
   *   setActive?: boolean
   * }} payload
   * @returns {Promise<{ success: boolean, activeProvider: Record<string, any>, store: Record<string, any> }>}
   */
  async function saveProviderConfig(payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const store = await loadStore();
    const providerId = String(p.providerId || store.activeProviderId || DEFAULT_PROVIDER_ID).trim();
    const preset = getProviderPresetById(providerId);
    const existing = store.providers[providerId] || {};

    const normalizedBaseUrl = normalizeBaseUrl(
      p.baseUrl !== undefined ? p.baseUrl : existing.baseUrl,
      preset?.baseUrl || ''
    );
    if (!normalizedBaseUrl) {
      throw new Error('接口地址（Base URL）不能为空');
    }

    const nextApiKey =
      p.apiKey !== undefined ? String(p.apiKey || '').trim() : String(existing.apiKey || '').trim();
    if (preset && preset.requiresApiKey && !nextApiKey) {
      throw new Error(`请填写 ${preset.name} 的 API 密钥`);
    }

    const manualModels =
      p.manualModels !== undefined
        ? parseManualModelIds(p.manualModels)
        : parseManualModelIds(existing.manualModels);

    store.providers[providerId] = {
      id: providerId,
      name: String(p.name || existing.name || preset?.name || providerId).trim(),
      api: String(p.api || existing.api || preset?.api || 'openai-completions').trim(),
      baseUrl: normalizedBaseUrl,
      apiKey: nextApiKey,
      defaultModel: String(
        p.defaultModel !== undefined
          ? p.defaultModel
          : existing.defaultModel || manualModels[0] || preset?.defaultModel || ''
      ).trim(),
      manualModels,
      configured: true
    };

    if (p.setActive !== false) {
      store.activeProviderId = providerId;
    }

    await writeStoreFile(store);

    const activeProvider = await getActiveProvider();
    return { success: true, activeProvider, store };
  }

  /**
   * 清空指定服务商的密钥与自定义配置。
   * @param {string} [providerId]
   * @returns {Promise<{ success: boolean, activeProvider: Record<string, any> }>}
   */
  async function clearProviderConfig(providerId) {
    const store = await loadStore();
    const targetId = String(providerId || store.activeProviderId || DEFAULT_PROVIDER_ID).trim();
    const preset = getProviderPresetById(targetId);

    store.providers[targetId] = {
      id: targetId,
      name: preset?.name || targetId,
      api: preset?.api || 'openai-completions',
      baseUrl: preset?.baseUrl || '',
      apiKey: '',
      defaultModel: preset?.defaultModel || '',
      manualModels: [],
      configured: false
    };

    await writeStoreFile(store);
    await clearModelCache(targetId).catch(() => {});

    const activeProvider = await getActiveProvider();
    return { success: true, activeProvider };
  }

  /**
   * 读取指定服务商的模型缓存。
   * @param {string} providerId
   * @param {string} [expectedBaseUrl]
   * @returns {Promise<{ fetchedAt: string|null, baseUrl: string, rawModels: Array<any> }|null>}
   */
  async function readModelCache(providerId, expectedBaseUrl = '') {
    try {
      const text = await fs.readFile(modelCacheFilePath, 'utf8');
      const all = JSON.parse(text);
      const entry = all?.byProvider?.[providerId];
      if (!entry || !Array.isArray(entry.rawModels)) {
        return null;
      }
      if (expectedBaseUrl && entry.baseUrl && normalizeBaseUrl(entry.baseUrl) !== normalizeBaseUrl(expectedBaseUrl)) {
        return null;
      }
      return {
        fetchedAt: entry.fetchedAt || null,
        baseUrl: entry.baseUrl || '',
        rawModels: entry.rawModels
      };
    } catch {
      return null;
    }
  }

  /**
   * 写入指定服务商的模型缓存。
   * @param {string} providerId
   * @param {string} baseUrl
   * @param {Array<any>} rawModels
   * @param {string} fetchedAt
   */
  async function writeModelCache(providerId, baseUrl, rawModels, fetchedAt) {
    let all = { version: 2, byProvider: {} };
    try {
      const text = await fs.readFile(modelCacheFilePath, 'utf8');
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && parsed.byProvider && typeof parsed.byProvider === 'object') {
        all = parsed;
      }
    } catch {
      /* 忽略首次创建 */
    }
    all.byProvider[providerId] = {
      baseUrl: normalizeBaseUrl(baseUrl),
      fetchedAt,
      rawModels: Array.isArray(rawModels) ? rawModels : []
    };
    await fs.mkdir(path.dirname(modelCacheFilePath), { recursive: true });
    await fs.writeFile(modelCacheFilePath, JSON.stringify(all, null, 2), 'utf8');
  }

  /**
   * 清除指定服务商的模型缓存。
   * @param {string} providerId
   */
  async function clearModelCache(providerId) {
    try {
      const text = await fs.readFile(modelCacheFilePath, 'utf8');
      const parsed = JSON.parse(text);
      if (parsed?.byProvider && providerId in parsed.byProvider) {
        delete parsed.byProvider[providerId];
        await fs.writeFile(modelCacheFilePath, JSON.stringify(parsed, null, 2), 'utf8');
      }
    } catch {
      /* 忽略不存在 */
    }
  }

  return {
    loadStore,
    getActiveProvider,
    getRendererConfig,
    saveProviderConfig,
    clearProviderConfig,
    readModelCache,
    writeModelCache,
    clearModelCache,
    isProviderConfigured
  };
}

module.exports = {
  createProviderStore,
  maskApiKey
};
