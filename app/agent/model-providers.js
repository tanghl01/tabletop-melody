export const arrangerProtocols = {
  chat: 'OpenAI Chat Completions',
  responses: 'OpenAI Responses',
  messages: 'Anthropic Messages',
  gemini: 'Gemini generateContent',
};

const arrangerKeyHint = '在该服务商的 API 控制台创建密钥，再粘贴到这里。';
export const arrangerPresets = [
  { id: 'deepseek', provider: 'DeepSeek', address: 'https://api.deepseek.com', model: 'deepseek-flash', json: true },
  { id: 'qwen', provider: '通义千问 / 阿里云百炼', address: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', hint: '预填北京地域地址。使用其他地域时，请填写控制台提供的地址。' },
  { id: 'kimi', provider: 'Kimi / Moonshot', address: 'https://api.moonshot.cn/v1' },
  { id: 'glm', provider: '智谱 GLM', address: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'doubao', provider: '豆包 / 火山方舟', address: 'https://ark.cn-beijing.volces.com/api/v3', hint: '模型 ID 填方舟控制台显示的模型 ID，或以 ep- 开头的推理接入点 ID。' },
  { id: 'siliconflow', provider: '硅基流动', address: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V4-Flash' },
  { id: 'openai', provider: 'OpenAI', protocol: 'responses', address: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' },
  { id: 'anthropic', provider: 'Claude / Anthropic', protocol: 'messages', address: 'https://api.anthropic.com/v1' },
  { id: 'gemini', provider: 'Gemini / Google AI Studio', protocol: 'gemini', address: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'openrouter', provider: 'OpenRouter', address: 'https://openrouter.ai/api/v1', hint: '从 OpenRouter 的模型页复制完整 ID，保留厂商前缀，例如 openai/……。' },
  { id: 'ollama', provider: 'Ollama', address: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:3b', hint: '先启动 Ollama，再用 ollama list 查看已安装的模型名。默认 API Key 可以留空。' },
  { id: 'lmstudio', provider: 'LM Studio', address: 'http://127.0.0.1:1234/v1', hint: '先在 LM Studio 的 Developer 页面启动 Local Server 并加载模型，再复制模型标识。未启用认证时 API Key 可留空。' },
];

export function arrangerPreset(id) {
  return arrangerPresets.find(preset => preset.id === id);
}

export function arrangerProviderHint(id) {
  return arrangerPreset(id)?.hint ?? (id === 'custom' ? '从服务商文档复制接口地址，选择对应的 API 格式，再填写模型 ID。'
    : `${arrangerKeyHint} 模型 ID 可以从控制台的模型列表复制。`);
}

export function arrangerConnectionSettings(address, key, model, id = 'custom', format = 'chat') {
  const preset = arrangerPreset(id);
  const protocol = preset ? preset.protocol ?? 'chat' : format;
  if ((!preset && id !== 'custom') || !Object.hasOwn(arrangerProtocols, protocol)) throw new Error('请选择支持的服务商和 API 格式。');
  let parsed;
  try { parsed = new URL(address.trim()); }
  catch { throw new Error('请填写完整的 API 地址，例如 https://api.example.com/v1。'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) ||
    parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('API 地址请用 HTTPS。本机可用 HTTP。请将密钥单独填写。');
  }
  const rawModel = model.trim();
  const name = protocol === 'gemini' ? rawModel.replace(/^models\//, '') : rawModel;
  if (!name || name.length > 120 || !/^[\x21-\x7e]+$/.test(name) ||
    (protocol === 'gemini' && !/^[\w.-]+$/.test(name))) throw new Error('请复制服务商提供的实际模型 ID，模型 ID 中不要带空格。');
  const secret = key.trim();
  if (secret.length > 512 || !/^[\x21-\x7e]*$/.test(secret)) throw new Error('请填写单行 API Key。');
  const path = parsed.pathname.replace(/\/+$/, '');
  const relay = Boolean(preset && `${parsed.origin}${path}` === preset.address);
  let route;
  if (protocol === 'gemini') {
    const base = path.replace(/\/models\/[^/]+:generateContent$/, '').replace(/\/models$/, '');
    route = `${base || '/v1beta'}/models/${encodeURIComponent(name)}:generateContent`;
  } else {
    const suffix = { chat: '/chat/completions', responses: '/responses', messages: '/messages' }[protocol];
    route = path.endsWith(suffix) ? path : `${path || (relay && id === 'deepseek' ? '' : '/v1')}${suffix}`;
  }
  return { id, protocol, address: parsed.href, endpoint: `${parsed.origin}${route}`, apiKey: secret, model: name,
    local, relay, enabled: local || Boolean(secret), provider: preset?.provider ?? '自定义模型', json: preset?.json || id === 'custom' };
}

export function arrangerModelRequest(config, prompt, input, browser = false) {
  const headers = { 'Content-Type': 'application/json' };
  const user = JSON.stringify(input);
  const model = config.model;
  let body;
  if (config.protocol === 'gemini') {
    if (config.apiKey) headers['x-goog-api-key'] = config.apiKey;
    body = { system_instruction: { parts: [{ text: prompt }] }, contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 4096 } };
  } else if (config.protocol === 'messages') {
    if (config.apiKey) headers['x-api-key'] = config.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    if (browser) headers['anthropic-dangerous-direct-browser-access'] = 'true';
    body = { model, max_tokens: 2400, system: prompt, messages: [{ role: 'user', content: user }] };
  } else {
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
    body = config.protocol === 'responses'
      ? { model, instructions: prompt, input: user, store: false, max_output_tokens: 4096, text: { format: { type: 'json_object' } } }
      : { model, stream: false, messages: [{ role: 'system', content: prompt }, { role: 'user', content: user }],
        ...(config.json ? { response_format: { type: 'json_object' } } : {}),
        ...(config.id === 'deepseek' ? { thinking: { type: 'disabled' }, max_tokens: 2400 } : {}) };
  }
  return { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error' };
}

export function parseArrangerModelResponse(result, protocol) {
  const textBlocks = (blocks, accepts) => Array.isArray(blocks)
    ? blocks.filter(block => accepts(block) && typeof block?.text === 'string').map(block => block.text).join('') : '';
  let content;
  if (protocol === 'responses') {
    content = result?.output_text || (Array.isArray(result?.output) ? result.output.filter(item => item?.type === 'message')
      .map(item => textBlocks(item.content, block => block?.type === 'output_text')).join('') : '');
  } else if (protocol === 'messages') {
    content = textBlocks(result?.content, block => block?.type === 'text');
  } else if (protocol === 'gemini') {
    content = textBlocks(result?.candidates?.[0]?.content?.parts, block => !block?.thought);
  } else {
    content = result?.choices?.[0]?.message?.content;
    if (Array.isArray(content)) content = textBlocks(content, block => block?.type === 'text');
  }
  try {
    const clean = content.trim().replace(/^<think>[\s\S]*?<\/think>\s*/i, '');
    return JSON.parse(clean.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? clean);
  } catch { throw new Error('模型未返回完整的 JSON 编曲计划，可以重试或换一个文本模型。'); }
}

export function arrangerModelApiError(status, provider) {
  const reason = { 400: '请核对模型 ID、API 格式和模型的接口权限', 401: '请重新复制该服务商的 API Key',
    402: '请检查 API 账户余额', 403: '请检查密钥、模型权限和可用地区', 404: '请核对 API 地址和模型 ID',
    429: '请检查 API 额度或稍后再试' }[status];
  return `${provider} 返回 HTTP ${status}。${reason ?? '请检查服务状态后重试'}。`;
}
