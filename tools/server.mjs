import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { MAX_PROJECT_SECONDS, MAX_TRACK_COUNT } from '../app/project-limits.js';
import { arrangerSystemPrompt, validateArrangerModelPlan } from '../app/agent/arranger-model.js';
import { arrangerConnectionSettings, arrangerModelApiError, arrangerModelRequest, arrangerPreset, parseArrangerModelResponse } from '../app/agent/model-providers.js';

const port = Number(process.env.TABLETOP_PORT || 4187);
const host = '127.0.0.1';
const allowedHosts = new Set([`${host}:${port}`, `localhost:${port}`]);
const root = fileURLToPath(new URL('../app/', import.meta.url));
const model = ['deepseek-flash', 'deepseek-v4-pro'].includes(process.env.TABLETOP_MODEL) ? process.env.TABLETOP_MODEL : 'deepseek-flash';
const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
const providerChoice = process.env.TABLETOP_PROVIDER;
const modelDirectory = process.env.TABLETOP_RUNTIME_DIR || resolve(process.env.LOCALAPPDATA || homedir(), 'TabletopMelody');
const localExecutable = resolve(modelDirectory, 'llama', 'llama-server.exe');
const localWeights = resolve(modelDirectory, 'qwen2.5-3b-instruct-q4_k_m.gguf');
const localModel = 'Qwen2.5-3B';
const localPort = Number(process.env.TABLETOP_MODEL_PORT || 4188);
const localAddress = `http://127.0.0.1:${localPort}`;
const requestLimit = 12288;
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mid': 'audio/midi', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.txt': 'text/plain; charset=utf-8',
};
let pending = 0;
let localChild;
let localReady;

function arrangerProviderInfo() {
  if (providerChoice === 'local') {
    return { provider: 'Qwen', model: localModel, local: true, enabled: existsSync(localExecutable) && existsSync(localWeights) };
  }
  if (providerChoice === 'deepseek') return { provider: 'DeepSeek', model, local: false, enabled: Boolean(apiKey) };
  return { provider: null, model: null, local: false, enabled: false };
}

function startLocalArranger() {
  if (localReady) return localReady;
  localReady = new Promise((resolveReady, rejectReady) => {
    const child = spawn(localExecutable, ['-m', localWeights, '--alias', localModel, '--host', '127.0.0.1',
      '--port', String(localPort), '--ctx-size', '4096', '--parallel', '1',
      '--n-gpu-layers', process.env.TABLETOP_GPU_LAYERS || '0', '--threads', '6'], { windowsHide: true, stdio: 'ignore' });
    localChild = child;
    const onFailure = () => {
      if (localChild === child) { localChild = null; localReady = null; }
      rejectReady(new Error('本机编曲模型启动失败。'));
    };
    child.once('error', onFailure);
    child.once('exit', onFailure);
    const deadline = Date.now() + 25000;
    (async function waitForLocalModel() {
      while (localChild === child && Date.now() < deadline) {
        try {
          const response = await fetch(`${localAddress}/health`, { signal: AbortSignal.timeout(800) });
          await response.body?.cancel();
          if (response.ok && localChild === child) { resolveReady(); return; }
        } catch { /* The worker is loading its weights. */ }
        await new Promise(resolveDelay => setTimeout(resolveDelay, 280));
      }
      child.kill();
      onFailure();
    })();
  });
  return localReady;
}

process.once('exit', () => localChild?.kill());
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit());

function localPlanSchema(ids) {
  const numeric = (minimum, maximum) => ({ type: 'number', minimum, maximum });
  const region = { from: numeric(0, 1), to: numeric(0, 1) };
  return { type: 'object', additionalProperties: false, required: ['summary', 'message', 'changes', 'layer'], properties: {
    summary: { type: 'string', maxLength: 65 }, message: { type: 'string', maxLength: 100 },
    changes: { type: 'array', maxItems: 8, items: { type: 'object', required: ['target'], additionalProperties: false, properties: {
      target: { enum: [...ids, 'all', 'lead', 'backing', 'drums'] }, ...region, gain: numeric(0, 1.65), gainEnd: numeric(0, 1.65),
      gate: numeric(.35, 1), legato: numeric(0, 1), accent: numeric(-1, 1), tone: numeric(-1, 1), pan: numeric(-.8, .8),
    } } },
    layer: { anyOf: [{ type: 'null' }, { type: 'object', required: ['instrument'], additionalProperties: false, properties: {
      instrument: { enum: ['strings', 'cello', 'nylon'] }, ...region, gain: numeric(.10, .85),
    } }] },
  } };
}

function reply(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function readContext(input) {
  const { instruction, segment, tracks, score } = input ?? {};
  if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 600 ||
    !segment || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) ||
    segment.start < 0 || segment.end > MAX_PROJECT_SECONDS || segment.end - segment.start < .099 ||
    segment.end - segment.start > 30.01 || !Array.isArray(tracks) || !tracks.length || tracks.length > MAX_TRACK_COUNT) return null;
  const ids = tracks.map(track => track?.id);
  if (new Set(ids).size !== ids.length || !ids.every(id => Number.isInteger(id) && id >= 1 && id <= MAX_TRACK_COUNT)) return null;
  const clipText = (value, length) => typeof value === 'string' ? value.trim().slice(0, length) : '';
  return { instruction: instruction.trim(), segment: { start: segment.start, end: segment.end },
    score: { title: clipText(score?.title, 100), bpm: Number.isFinite(score?.bpm) ? score.bpm : null },
    tracks: tracks.map(track => ({ id: track.id, name: clipText(track.name, 80), role: clipText(track.role, 20),
      pitched: track.pitched === true, active: track.active === true })) };
}

async function requestPlan(req, res) {
  if (req.method !== 'POST' || req.headers.origin !== `http://${req.headers.host}`
    || !req.headers['content-type']?.startsWith('application/json')) {
    reply(res, 403, { error: '请在本机 Tabletop Melody 页面发起模型请求。' });
    return;
  }
  if (pending >= 2) { reply(res, 429, { error: '已有编曲请求正在运行，请稍后再试。' }); return; }
  let payload;
  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > requestLimit) { reply(res, 413, { error: '编曲描述或工程信息过长。' }); return; }
      chunks.push(chunk);
    }
    payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    reply(res, 400, { error: '无法读取编曲请求。' });
    return;
  }
  const input = readContext(payload);
  let provider = arrangerProviderInfo();
  let config;
  try {
    if (payload?.connection !== undefined) {
      const connection = payload.connection;
      const preset = arrangerPreset(connection?.id);
      if (!preset || typeof connection.model !== 'string' || typeof connection.apiKey !== 'string' || 'address' in connection) {
        throw new Error('本机转发仅支持页面里的服务商预设地址。');
      }
      config = arrangerConnectionSettings(preset.address, connection.apiKey, connection.model, preset.id);
      provider = config;
    } else if (provider.provider === 'DeepSeek' && provider.enabled) {
      config = arrangerConnectionSettings(arrangerPreset('deepseek').address, apiKey, model, 'deepseek');
    }
  } catch (error) { reply(res, 400, { error: error.message }); return; }
  if (!provider.enabled) { reply(res, 503, { error: '大模型尚未启用。请先保存模型设置和 API Key，或使用离线编曲。' }); return; }
  if (!input) { reply(res, 400, { error: '请检查选段、轨道和编曲描述。' }); return; }
  if (pending >= 2) { reply(res, 429, { error: '已有编曲请求正在运行，请稍后再试。' }); return; }
  pending++;
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  try {
    if (!config) await startLocalArranger();
    const ids = input.tracks.map(track => track.id);
    const request = config ? arrangerModelRequest(config, arrangerSystemPrompt, input) : {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: provider.model, stream: false, temperature: .23, max_tokens: 650,
        response_format: { type: 'json_object', schema: localPlanSchema(ids) },
        messages: [{ role: 'system', content: arrangerSystemPrompt }, { role: 'user', content: JSON.stringify(input) }] }),
    };
    const result = await fetch(config?.endpoint ?? `${localAddress}/v1/chat/completions`, {
      ...request, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(provider.local ? 85000 : 65000)]),
    });
    if (!result.ok) {
      await result.body?.cancel();
      reply(res, 502, { error: arrangerModelApiError(result.status, provider.provider) });
      return;
    }
    let plan;
    try { plan = validateArrangerModelPlan(parseArrangerModelResponse(await result.json(), config?.protocol ?? 'chat'), ids); }
    catch (error) { reply(res, 502, { error: error instanceof SyntaxError ? '模型没有返回完整的编曲计划，请再试一次。' : error.message }); return; }
    reply(res, 200, { plan, provider: provider.provider, model: provider.model });
  } catch (error) {
    if (!abort.signal.aborted) reply(res, 502, { error: error.name === 'TimeoutError'
      ? '模型响应超时，可以重试或切到离线编曲。' : provider.local
        ? `无法连接 ${provider.provider}。请确认本机服务已启动并加载模型。` : `无法连接 ${provider.provider}。请检查网络后重试。` });
  } finally { pending--; }
}

createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!allowedHosts.has(req.headers.host)) { reply(res, 403, { error: '请从本机地址打开 Tabletop Melody。' }); return; }
  try {
    const { pathname } = new URL(req.url, `http://${req.headers.host}`);
    if (pathname === '/api/model' && req.method === 'GET') {
      reply(res, 200, { ...arrangerProviderInfo(), app: 'tabletop-melody', relay: true });
      return;
    }
    if (pathname === '/api/arrange') { await requestPlan(req, res); return; }
    if (!['GET', 'HEAD'].includes(req.method)) { reply(res, 405, { error: '不支持该请求方式。' }); return; }
    const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
    const file = resolve(root, relative);
    const type = types[extname(file).toLowerCase()] ?? (file.endsWith('.LICENSE') ? types['.txt'] : null);
    if (!file.startsWith(resolve(root) + sep) || !type) { reply(res, 404, { error: '页面不存在。' }); return; }
    const info = await stat(file);
    if (!info.isFile()) { reply(res, 404, { error: '页面不存在。' }); return; }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') res.end();
    else await pipeline(createReadStream(file), res);
  } catch {
    if (!res.headersSent && !res.destroyed) reply(res, 404, { error: '找不到请求的页面或音频。' });
  }
}).listen(port, host, () => {
  process.stdout.write(`Tabletop Melody http://${host}:${port}/ · ${arrangerProviderInfo().model ?? '离线编曲'}\n`);
});
