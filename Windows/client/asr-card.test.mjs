import test from 'node:test';
import assert from 'node:assert/strict';
import { asrRouteStatus, supportsManagedQwen } from './model-runtime-ui.mjs';
const local = {provider:'qwen-asr',modelPath:'/target',executable:'/runtime'};
const ready = {modelStatus:{asrLocal:{filesAvailable:false}},qwenASR:{effective:{ready:true,runtimeAvailable:true,tier:'0.6B',draftEnabled:false}}};
for (const [name, settings, runtime, ok, detail] of [
 ['empty local route',{asrMode:'local'},undefined,false,'还没选模型'],
 ['uninspected local',{asrMode:'local',models:{asrLocal:local}},undefined,false,'文件待检查'],
 ['effective target only overrides stale saved files',{asrMode:'local',qwenDraftEnabled:false,models:{asrLocal:local}},ready,true,'所选模型文件和运行程序已就绪。'],
 ['effective missing draft',{asrMode:'local',models:{asrLocal:local}},{qwenASR:{effective:{ready:false,runtimeAvailable:true}}},false,'模型文件缺失'],
 ['effective runtime missing',{asrMode:'local',models:{asrLocal:local}},{qwenASR:{effective:{ready:false,runtimeAvailable:false}}},false,'运行环境未就绪'],
 ['system not yet checked',{asrMode:'system',models:{asrSystem:{provider:'system',recognizerId:'zh'}}},undefined,false,'系统识别器待检查'],
 ['system installed',{asrMode:'system',models:{asrSystem:{provider:'system',recognizerId:'zh'}}},{systemRecognizers:{recognizers:[{id:'zh'}]}},true,'已找到所选系统识别器，首次转写可能需要系统授权。'],
 ['system uninstalled',{asrMode:'system',models:{asrSystem:{provider:'system',recognizerId:'zh'}}},{systemRecognizers:{recognizers:[{id:'en'}]}},false,'未找到所选系统识别器，请重新检查并选择语言。'],
 ['invalid cloud url',{asrMode:'cloud',models:{asrCloud:{baseURL:'bad',model:'test'}}},undefined,false,'服务地址无效'],
 ['gateway config',{asrMode:'gateway',models:{asrGateway:{baseURL:'http://localhost:8080/v1',model:'test'}}},undefined,true,'服务已配置，尚未验证实际转写。'],
]) test(name,()=>{ const value=asrRouteStatus(settings,runtime); assert.equal(value.ok,ok); assert.equal(value.label[0],ok?'已就绪':'还差一步'); assert.equal(value.detail[0],detail); });

for (const [platform, catalog, expected] of [
  ['darwin', [{id:'qwen3-asr'}], false],
  ['darwin', [{id:'qwen3-asr-dflash-0.6B'},{id:'qwen3-asr-dflash-1.7B'}], false],
  ['win32', [{id:'qwen3-asr'}], false],
  ['win32', [{id:'qwen3-asr-dflash-0.6B'},{id:'qwen3-asr-dflash-1.7B'}], true],
]) test(`managed Qwen catalog ${platform} ${expected} ${catalog[0].id}`,()=>assert.equal(supportsManagedQwen(platform,catalog),expected));
