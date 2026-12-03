import test from 'node:test';
import assert from 'node:assert/strict';
import { analysisRouteStatus } from './model-runtime-ui.mjs';
import { modelPresets } from '../cloud/settings.mjs';
import { selectModel } from '../cloud/router.mjs';

const cloud = { baseURL: 'https://api.minimaxi.com/v1', model: 'MiniMax-M3.1', hasKey: true };
const local = { provider: 'llama', executable: '/runtime', modelPath: '/qwen.gguf', model: 'Qwen3' };
const ready = { available: false, backendUsable: true, tools: [{ id: 'llama-completion', available: true }, { id: 'llama-mtmd-cli', available: false }], modelStatus: { analysisLocal: { filesAvailable: true } } };
const cases = [
  ['cloud first without local fallback', 'cloudFirst', { analysisCloud: cloud }, undefined, true, '已配置'],
  ['cloud first with missing fallback files', 'cloudFirst', { analysisCloud: cloud, analysisLocal: local }, { ...ready, modelStatus: { analysisLocal: { filesAvailable: false } } }, true, '已配置'],
  ['cloud first with only local model', 'cloudFirst', { analysisLocal: local }, ready, true, '文件已就绪'],
  ['cloud first with missing key uses local fallback', 'cloudFirst', { analysisCloud: { ...cloud, hasKey: false }, analysisLocal: local }, ready, true, '本机备用已就绪'],
  ['cloud first without usable primary or fallback', 'cloudFirst', { analysisCloud: { ...cloud, hasKey: false }, analysisLocal: local }, undefined, false, '缺少服务密钥'],
  ['cloud only ignores local fallback', 'cloud', { analysisCloud: { ...cloud, hasKey: false }, analysisLocal: local }, ready, false, '缺少服务密钥'],
  ['legacy selected cloud in cloud mode', 'cloud', { analysis: cloud }, undefined, true, '已配置'],
  ['selected cloud', 'selected', { analysis: cloud }, undefined, true, '已配置'],
  ['gateway keyless loopback', 'gateway', { analysisGateway: { baseURL: 'http://localhost:8080/v1', model: 'gateway', hasKey: false } }, undefined, true, '已配置'],
  ['local files pending inspection', 'local', { analysisLocal: local }, undefined, false, '文件待检查'],
  ['local missing files', 'local', { analysisLocal: local }, { ...ready, modelStatus: { analysisLocal: { filesAvailable: false } } }, false, '模型或程序缺失'],
  ['local unavailable text runtime', 'local', { analysisLocal: local }, { ...ready, tools: [] }, false, '运行环境未就绪'],
  ['local unusable backend', 'local', { analysisLocal: local }, { ...ready, backendUsable: false }, false, '运行环境未就绪'],
  ['text model unaffected by audio runtime failure', 'local', { analysisLocal: local }, ready, true, '文件已就绪'],
  ['legacy local selected configuration', 'selected', { analysis: local }, ready, true, '文件已就绪'],
  ['local selection not checked by unrelated file status', 'selected', { analysis: { ...local, modelPath: '/other.gguf' }, analysisLocal: local }, ready, false, '文件待检查'],
  ['incomplete cloud configuration', 'cloud', { analysisCloud: { ...cloud, model: '' } }, undefined, false, '服务配置不完整'],
  ['invalid cloud address', 'cloud', { analysisCloud: { ...cloud, baseURL: 'invalid' } }, undefined, false, '服务地址无效'],
  ['empty route', 'cloudFirst', {}, undefined, false, '还没选模型'],
];
for (const [name, analysisMode, models, runtime, ok, label] of cases) {
  test(name, () => {
    const result = analysisRouteStatus({ analysisMode, models, modelPresets }, runtime);
    assert.equal(result.ok, ok);
    assert.equal(result.label[0], label);
    if (ok) assert.ok(selectModel(models, 'analysis', analysisMode));
  });
}
