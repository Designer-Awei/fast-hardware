/**
 * @fileoverview 多服务商预设、模型过滤规则与基础能力推断（不依赖 Electron DOM，供主进程与测试共用）。
 */

'use strict';

/**
 * @typedef {Object} LlmProviderPreset
 * @property {string} id - 服务商唯一标识
 * @property {string} name - 展示名称
 * @property {'openai-completions'} api - 协议类型（当前默认 OpenAI 兼容，预留多协议扩展位）
 * @property {string} baseUrl - 默认接口基地址
 * @property {boolean} requiresApiKey - 是否通常需要 API Key
 * @property {string} keyPlaceholder - 密钥输入框占位文案
 * @property {string} keyHintUrl - 获取密钥的官方页面（可选）
 * @property {string} keyHintLabel - 链接文案（可选）
 * @property {string} defaultModel - 推荐默认模型 ID
 * @property {string[]} fallbackModels - 离线/无 Key 时的回退模型列表
 * @property {boolean} isCustom - 是否为自定义服务商
 */

/** @type {ReadonlyArray<LlmProviderPreset>} */
const LLM_PROVIDER_PRESETS = Object.freeze([
  {
    id: 'mimo',
    name: '小米 MiMo',
    api: 'openai-completions',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    requiresApiKey: true,
    keyPlaceholder: 'sk-...',
    keyHintUrl: 'https://platform.xiaomimimo.com/',
    keyHintLabel: '获取小米 MiMo API 密钥',
    defaultModel: 'mimo-v2.6-flash',
    fallbackModels: ['mimo-v2.6-flash', 'mimo-v2.6-pro', 'mimo-v2.6-pro-ultraspeed'],
    isCustom: false
  },
  {
    id: 'deepseek',
    name: 'DeepSeek（深度求索）',
    api: 'openai-completions',
    baseUrl: 'https://api.deepseek.com/v1',
    requiresApiKey: true,
    keyPlaceholder: 'sk-...',
    keyHintUrl: 'https://platform.deepseek.com/api_keys',
    keyHintLabel: '获取 DeepSeek API 密钥',
    defaultModel: 'deepseek-chat',
    fallbackModels: ['deepseek-chat'],
    isCustom: false
  },
  {
    id: 'dashscope',
    name: '通义千问 Qwen（阿里云百炼）',
    api: 'openai-completions',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    requiresApiKey: true,
    keyPlaceholder: 'sk-...',
    keyHintUrl: 'https://bailian.console.aliyun.com/',
    keyHintLabel: '前往阿里云百炼控制台',
    defaultModel: 'qwen-plus',
    fallbackModels: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen-vl-plus'],
    isCustom: false
  },
  {
    id: 'zhipu',
    name: '智谱 GLM（BigModel）',
    api: 'openai-completions',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    requiresApiKey: true,
    keyPlaceholder: '请输入智谱 API Key',
    keyHintUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    keyHintLabel: '前往智谱开放平台',
    defaultModel: 'glm-4-plus',
    fallbackModels: ['glm-4-plus', 'glm-4-flash', 'glm-4v-plus'],
    isCustom: false
  },
  {
    id: 'kimi',
    name: '月之暗面 Kimi（Moonshot）',
    api: 'openai-completions',
    baseUrl: 'https://api.moonshot.cn/v1',
    requiresApiKey: true,
    keyPlaceholder: 'sk-...',
    keyHintUrl: 'https://platform.moonshot.cn/console/api-keys',
    keyHintLabel: '获取 Kimi API 密钥',
    defaultModel: 'moonshot-v1-auto',
    fallbackModels: ['kimi-k2.5', 'moonshot-v1-auto', 'moonshot-v1-8k'],
    isCustom: false
  },
  {
    id: 'minimax',
    name: 'MiniMax（海螺 / 开放平台）',
    api: 'openai-completions',
    baseUrl: 'https://api.minimaxi.com/v1',
    requiresApiKey: true,
    keyPlaceholder: '请输入 MiniMax API Key',
    keyHintUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    keyHintLabel: '获取 MiniMax API 密钥',
    defaultModel: 'MiniMax-M2',
    fallbackModels: ['MiniMax-M2', 'MiniMax-Text-01'],
    isCustom: false
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    api: 'openai-completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    keyPlaceholder: 'sk-or-v1-...',
    keyHintUrl: 'https://openrouter.ai/keys',
    keyHintLabel: '获取 OpenRouter API 密钥',
    defaultModel: 'openai/gpt-4o-mini',
    fallbackModels: ['openai/gpt-4o-mini', 'openai/gpt-4o', 'google/gemini-2.5-flash'],
    isCustom: false
  },
  {
    id: 'openai',
    name: 'OpenAI',
    api: 'openai-completions',
    baseUrl: 'https://api.openai.com/v1',
    requiresApiKey: true,
    keyPlaceholder: 'sk-...',
    keyHintUrl: 'https://platform.openai.com/api-keys',
    keyHintLabel: '获取 OpenAI API 密钥',
    defaultModel: 'gpt-4o-mini',
    fallbackModels: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    isCustom: false
  },
  {
    id: 'ollama',
    name: 'Ollama（本地模型）',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:11434/v1',
    requiresApiKey: false,
    keyPlaceholder: '本地 Ollama 通常无需填写，可留空',
    keyHintUrl: 'https://ollama.com/',
    keyHintLabel: '了解 Ollama 本地部署',
    defaultModel: '',
    fallbackModels: [],
    isCustom: false
  },
  {
    id: 'custom',
    name: '自定义服务商（OpenAI 兼容）',
    api: 'openai-completions',
    baseUrl: '',
    requiresApiKey: false,
    keyPlaceholder: '请输入 API 密钥（如服务端无需鉴权可留空）',
    keyHintUrl: '',
    keyHintLabel: '',
    defaultModel: '',
    fallbackModels: [],
    isCustom: true
  }
]);

/** 非对话模型排除模式（避免将向量/语音/生图等模型塞进聊天选择器） */
const EXCLUDED_MODEL_PATTERNS = [
  /embedding/i,
  /\bbge-/i,
  /\bbce-/i,
  /rerank/i,
  /text-to-image/i,
  /image-to-image/i,
  /speech-to-text/i,
  /text-to-speech/i,
  /text-to-video/i,
  /image-to-video/i,
  /\btts\b/i,
  /\basr\b/i,
  /voiceclone/i,
  /voicedesign/i,
  /whisper/i,
  /sensevoice/i,
  /cosyvoice/i,
  /fish-speech/i,
  /fun-audio/i,
  /dall-e/i,
  /gpt-image/i,
  /\bflux\b/i,
  /stable-diffusion/i,
  /sdxl/i,
  /kolors/i,
  /cogview/i,
  /wan2\./i,
  /moderation/i,
  /\btranscribe\b/i,
  /\brealtime\b/i
];

/**
 * 获取全部预设列表（深拷贝，避免外部篡改）。
 * @returns {LlmProviderPreset[]}
 */
function getProviderPresets() {
  return LLM_PROVIDER_PRESETS.map((p) => ({
    ...p,
    fallbackModels: [...p.fallbackModels]
  }));
}

/**
 * 按 ID 查找预设。
 * @param {string} providerId
 * @returns {LlmProviderPreset|null}
 */
function getProviderPresetById(providerId) {
  const id = String(providerId || '').trim();
  const found = LLM_PROVIDER_PRESETS.find((p) => p.id === id);
  return found ? { ...found, fallbackModels: [...found.fallbackModels] } : null;
}

/**
 * 规范化 Base URL（去除首尾空白与末尾多余斜杠，不破坏已有的 `/v1`、`/v4` 等版本路径）。
 * @param {string} rawUrl
 * @param {string} [fallbackUrl='']
 * @returns {string}
 */
function normalizeBaseUrl(rawUrl, fallbackUrl = '') {
  const candidate = String(rawUrl || '').trim() || String(fallbackUrl || '').trim();
  if (!candidate) return '';
  return candidate.replace(/\/+$/, '');
}

/**
 * 解析逗号/换行分隔的手动模型 ID 列表。
 * @param {string|string[]|null|undefined} raw
 * @returns {string[]}
 */
function parseManualModelIds(raw) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw || '')
        .split(/[\r\n,;，；]+/)
        .map((s) => s.trim());
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const id = String(item || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * 判断某个远程模型 ID 是否属于非对话类模型（应过滤掉）。
 * @param {string} modelId
 * @param {Record<string, any>} [rawModel]
 * @returns {boolean}
 */
function shouldExcludeModelId(modelId, rawModel = {}) {
  const id = String(modelId || '').trim();
  if (!id) return true;

  const subType = String(rawModel?.sub_type || rawModel?.type || '').toLowerCase();
  if (
    subType &&
    ['embedding', 'reranker', 'text-to-image', 'image-to-image', 'speech-to-text', 'text-to-speech', 'text-to-video'].includes(
      subType
    )
  ) {
    return true;
  }

  return EXCLUDED_MODEL_PATTERNS.some((re) => re.test(id));
}

/**
 * 推断模型是否支持图像输入（多模态识图）。
 * @param {string} modelId
 * @param {Record<string, any>} [rawModel]
 * @returns {boolean}
 */
function inferSupportsVision(modelId, rawModel = {}) {
  const id = String(modelId || '').toLowerCase();
  if (!id) return false;

  const modality = String(rawModel?.architecture?.modality || '').toLowerCase();
  if (modality.includes('image') && modality.includes('->')) {
    return modality.split('->')[0].includes('image');
  }
  if (Array.isArray(rawModel?.input_modalities) && rawModel.input_modalities.includes('image')) {
    return true;
  }
  if (rawModel?.capabilities && rawModel.capabilities.vision === true) {
    return true;
  }

  const visionPatterns = [
    /(?:^|[-_/])vl(?:[-_/\d]|$)/i,
    /vision/i,
    /qwen3\.5-/i,
    /qwen3\.6-/i,
    /glm-4(?:\.\d+)?v/i,
    /gpt-4o/i,
    /gpt-4\.1/i,
    /gpt-5/i,
    /claude-3/i,
    /claude-4/i,
    /claude-sonnet/i,
    /claude-opus/i,
    /gemini-1\.5/i,
    /gemini-2/i,
    /gemini-3/i,
    /pixtral/i,
    /llava/i,
    /internvl/i,
    /minicpm-v/i,
    /kimi-vl/i
  ];
  return visionPatterns.some((re) => re.test(id));
}

/**
 * 推断模型上下文窗口大小（token 估算，用于项目内动态滑动窗口与压缩阈值）。
 * @param {string} modelId
 * @param {Record<string, any>} [rawModel]
 * @returns {number}
 */
function inferContextWindow(modelId, rawModel = {}) {
  const numericFields = [
    rawModel?.context_length,
    rawModel?.context_window,
    rawModel?.max_model_len,
    rawModel?.top_provider?.context_length
  ];
  for (const val of numericFields) {
    const n = Number(val);
    if (Number.isFinite(n) && n >= 4096) {
      return Math.floor(n);
    }
  }

  const id = String(modelId || '').toLowerCase();
  if (/gemini-1\.5|gemini-2|gemini-3/.test(id)) return 200000;
  if (/claude-3|claude-4|claude-sonnet|claude-opus/.test(id)) return 200000;
  if (/gpt-4\.1|gpt-5/.test(id)) return 128000;
  if (/gpt-4o|qwen3|qwen2\.5|glm-4|kimi|moonshot|mimo-v2/i.test(id)) return 128000;
  if (/deepseek/.test(id)) return 64000;
  return 32768;
}

/**
 * 推断简洁易读的展示名称。
 * @param {string} modelId
 * @returns {string}
 */
function deriveDisplayName(modelId) {
  const cleaned = String(modelId || '').trim().replace(/^(Pro|LoRA)\//i, '');
  const short = cleaned.includes('/') ? cleaned.split('/').pop() || cleaned : cleaned;
  return short
    .replace(/-Instruct$/i, '')
    .replace(/-Chat$/i, '')
    .replace(/-\d{4,8}$/i, '') || cleaned;
}

/**
 * 推断模型家族分组名（仅作辅助信息）。
 * @param {string} modelId
 * @param {string} providerId
 * @returns {string}
 */
function deriveModelFamily(modelId, providerId) {
  const lower = String(modelId || '').toLowerCase();
  const pairs = [
    ['Qwen', /qwen/i],
    ['DeepSeek', /deepseek/i],
    ['GLM', /(glm|thudm|zai-org)/i],
    ['OpenAI', /(gpt-|o1|o3|o4|chatgpt)/i],
    ['Claude', /claude/i],
    ['Gemini', /gemini/i],
    ['Kimi', /(kimi|moonshot)/i],
    ['MiniMax', /minimax/i],
    ['Hunyuan', /hunyuan/i],
    ['Llama', /llama/i],
    ['Mistral', /(mistral|pixtral|mixtral)/i]
  ];
  for (const [label, re] of pairs) {
    if (re.test(lower)) return label;
  }
  const preset = getProviderPresetById(providerId);
  return preset ? preset.name.split('（')[0] : 'Custom';
}

/**
 * 将原始模型列表规范化为 Fast Hardware 统一模型对象数组。
 * @param {Array<string|{id?: string, name?: string, [key: string]: any}>} rawModels
 * @param {{ providerId: string, providerName: string, defaultModel?: string, source?: 'remote'|'cache'|'manual'|'builtin', fetchedAt?: string|null, manualModels?: string[] }} ctx
 * @returns {{ version: string, source: string, fetchedAt: string|null, providerId: string, providerName: string, defaults: { chat: string|null, visual: string|null }, models: Array<Record<string, any>> }}
 */
function buildNormalizedModelCatalog(rawModels, ctx) {
  const providerId = String(ctx?.providerId || 'custom');
  const providerName = String(ctx?.providerName || providerId);
  const source = ctx?.source || 'builtin';
  const fetchedAt = ctx?.fetchedAt || null;
  const manualSet = new Set(parseManualModelIds(ctx?.manualModels));
  const preferredDefault = String(ctx?.defaultModel || '').trim();

  /** @type {Map<string, Record<string, any>>} */
  const unique = new Map();

  /**
   * @param {string} id
   * @param {Record<string, any>} raw
   * @param {boolean} isManual
   */
  const addOne = (id, raw, isManual) => {
    const modelId = String(id || '').trim();
    if (!modelId || unique.has(modelId)) return;
    if (!isManual && shouldExcludeModelId(modelId, raw)) return;

    const supportsVision = inferSupportsVision(modelId, raw);
    const contextWindow = inferContextWindow(modelId, raw);
    const displayName = String(raw?.displayName || raw?.name || '').trim() && raw?.name !== modelId
      ? String(raw.displayName || raw.name).trim()
      : deriveDisplayName(modelId);

    let score = 50;
    if (isManual) score += 25;
    if (preferredDefault && modelId === preferredDefault) score += 40;
    if (supportsVision) score += 5;
    if (/^(Pro|LoRA)\//i.test(modelId)) score -= 8;
    if (/preview|exp|beta|free/i.test(modelId)) score -= 3;

    unique.set(modelId, {
      id: modelId,
      name: modelId,
      displayName,
      providerId,
      providerName,
      providerGroup: deriveModelFamily(modelId, providerId),
      appType: 'chat',
      type: 'chat',
      capabilities: supportsVision ? ['text', 'code', 'image'] : ['text', 'code'],
      supportsVision,
      supportsTools: true,
      contextWindow,
      description: supportsVision ? '支持对话与图片理解' : '通用对话模型',
      enabled: true,
      isManual,
      score,
      source,
      ownedBy: String(raw?.owned_by || ''),
      created: Number(raw?.created || 0) || 0
    });
  };

  for (const manualId of manualSet) {
    addOne(manualId, { id: manualId }, true);
  }

  for (const item of Array.isArray(rawModels) ? rawModels : []) {
    if (typeof item === 'string') {
      addOne(item, { id: item }, false);
    } else if (item && typeof item === 'object') {
      const id = item.id || item.name || '';
      addOne(id, item, false);
    }
  }

  const models = Array.from(unique.values()).sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return a.displayName.localeCompare(b.displayName, 'en', { sensitivity: 'base' });
  });

  const defaultChat =
    (preferredDefault && unique.has(preferredDefault) ? preferredDefault : null) ||
    models[0]?.name ||
    null;
  const defaultVisual =
    (defaultChat && unique.get(defaultChat)?.supportsVision ? defaultChat : null) ||
    models.find((m) => m.supportsVision)?.name ||
    defaultChat;

  return {
    version: '3.0.0',
    source,
    fetchedAt,
    providerId,
    providerName,
    defaults: {
      chat: defaultChat,
      visual: defaultVisual
    },
    models
  };
}

module.exports = {
  LLM_PROVIDER_PRESETS,
  EXCLUDED_MODEL_PATTERNS,
  getProviderPresets,
  getProviderPresetById,
  normalizeBaseUrl,
  parseManualModelIds,
  shouldExcludeModelId,
  inferSupportsVision,
  inferContextWindow,
  deriveDisplayName,
  deriveModelFamily,
  buildNormalizedModelCatalog
};
