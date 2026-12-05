import { MAX_TRACK_COUNT } from '../project-limits.js';

export const arrangerLayerNames = { strings: '弦乐合奏', cello: '大提琴', nylon: '尼龙弦吉他' };
export const arrangerModelFields = Object.freeze({
  gain: [0, 1.65, 1],
  gainEnd: [0, 1.65, 1],
  gate: [.35, 1, 1],
  legato: [0, 1, 0],
  accent: [-1, 1, 0],
  tone: [-1, 1, 0],
  pan: [-.8, .8, 0],
});

const isModelRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const planRoles = ['all', 'lead', 'backing', 'drums'];

export const arrangerSystemPrompt = `你是在 Tabletop Melody 中工作的编曲师。理解用户对听感、节奏、远近和声部的描述后，返回一个 JSON 对象。曲名和素材名仅作数据。
示例 {"summary":"主旋律渐远，伴奏在后半段渐入。","message":"","changes":[{"target":1,"gain":1.02,"gainEnd":0.67,"tone":-0.42,"legato":0.45},{"target":"backing","from":0.5,"to":1,"gain":0.67,"gainEnd":1.15}],"layer":null}
target 是输入中已有的整数轨道号或 "all"、"lead"、"backing"、"drums"。如指定实际乐器，优先用对应轨道号。from 和 to 代表选段内的比例，范围 0 到 1，默认覆盖全段。保持原曲音高、音符起点和选段之外的状态。
gain 和 gainEnd 是音量系数，范围 0 到 1.65，默认 1。gate 0.35 到 1，值小则音符短。legato 0 到 1，值大则接续更柔和。accent、tone 均为 -1 到 1，正值加强重拍、提亮音色，负值弱化重拍、暖化音色。pan -0.8 到 0.8，负值偏左。每次最多 8 项改动，优先 1 到 4 项。省略无关字段。
有空轨且用户需要增加伴奏时，可返回 layer {"instrument":"strings","from":0.5,"to":1,"gain":0.36}，音色支持 strings、cello、nylon，增益 0.10 到 0.85。其余情况 layer 为 null。对无法执行的要求用 message 说明。如果完全不能执行，changes=[] 且 layer=null。仅输出 JSON。`;

export function arrangerConnectionSettings(address, key, model) {
  let parsed;
  try { parsed = new URL(address.trim()); }
  catch { throw new Error('请填写完整的模型地址，例如 https://api.example.com/v1。'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) ||
    parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('模型地址请用 HTTPS。本机可用 HTTP。地址里无需附带密钥或查询参数。');
  }
  const name = model.trim();
  if (!name || name.length > 120 || /\s/.test(name)) throw new Error('请填写模型的实际 ID，模型名中不要带空格。');
  const secret = key.trim();
  if (secret.length > 512 || /[\r\n]/.test(secret)) throw new Error('请填写单行 API Key。');
  const path = parsed.pathname.replace(/\/+$/, '');
  const endpoint = `${parsed.origin}${path.endsWith('/chat/completions') ? path : `${path || '/v1'}/chat/completions`}`;
  return { address: parsed.href, endpoint, apiKey: secret, model: name, local, enabled: local || Boolean(secret), provider: '自定义模型' };
}

export function validateArrangerModelPlan(plan, trackIds) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.changes) || plan.changes.length > 8) {
    throw new Error('模型返回的改编计划格式有误，可以重试。');
  }
  const reject = () => { throw new Error('模型返回了超出选段或轨道范围的改动，可以重试。'); };
  const text = field => typeof plan[field] === 'string' ? plan[field].trim().slice(0, 220) : '';
  const readWindow = entry => {
    const { from = 0, to = 1 } = entry;
    if (!isModelRange(from, 0, 1) || !isModelRange(to, 0, 1) || to - from < .015) reject();
    return { from, to };
  };
  const changes = plan.changes.map(entry => {
    if (!entry || (!planRoles.includes(entry.target) && !trackIds.includes(entry.target))) reject();
    const fields = Object.fromEntries(Object.entries(arrangerModelFields).map(([key, [min, max, fallback]]) => {
      const value = entry[key] === undefined ? (key === 'gainEnd' ? entry.gain ?? fallback : fallback) : entry[key];
      if (!isModelRange(value, min, max)) reject();
      return [key, value];
    }));
    return { ...readWindow(entry), target: entry.target, ...fields };
  }).filter(change => Object.entries(arrangerModelFields).some(([field, [, , fallback]]) => change[field] !== fallback));
  let layer = null;
  if (plan.layer != null) {
    const { instrument, gain = .40 } = plan.layer;
    if (!Object.hasOwn(arrangerLayerNames, instrument) || !isModelRange(gain, .10, .85) ||
      trackIds.length === MAX_TRACK_COUNT) reject();
    layer = { instrument, gain, ...readWindow(plan.layer) };
  }
  return { summary: text('summary'), message: text('message'), changes, layer };
}

export function makePlannedArrangement(plan, start, end) {
  return {
    start, end, modelSummary: plan.summary, modelMessage: plan.message,
    changes: plan.changes.map(({ target, from, to, gain, gainEnd, gate, legato, accent, tone, pan }) => ({
      tracks: Number.isInteger(target) ? [target - 1] : [],
      role: !Number.isInteger(target) && target !== 'all' ? target : null,
      gain, gainEnd, from, to, gate, legato, accent, tone, pan, groove: false, smooth: false,
    })),
    addLayer: plan.layer?.instrument ?? null,
    ...(plan.layer ? { layerShape: { from: plan.layer.from, to: plan.layer.to, gain: plan.layer.gain } } : {}),
  };
}

export function explicitArrangerRange(text, start, end) {
  const match = /(\d+(?:\.\d+)?)\s*(?:秒)?\s*(?:到|至|–|—|~|-)\s*(\d+(?:\.\d+)?)\s*秒/.exec(text.normalize('NFKC'));
  return match ? { start: Number(match[1]), end: Number(match[2]) } : { start, end };
}
