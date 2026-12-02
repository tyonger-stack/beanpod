import path from 'node:path';
import {stat} from 'node:fs/promises';
import {benchmarkLlamaRuntime,probeLlamaRuntime,lastLlamaInference,resetLlamaRuntimeFailures} from './llama-runtime.mjs';
import {downloadModel,platformModels} from './download.mjs';
import {prepareModelConfig} from './asr-install.mjs';
import {assessQwenHardware} from './asr-profile.mjs';
import {lastAsrDraft} from './asr-server.mjs';
import {lastAsrCalibration} from './asr-calibration.mjs';

const diagnostic={ filename:'stories260K.gguf',bytes:1185376,sha256:'270cba1bd5109f42d03350f60406024560464db173c0e387d91f0426d3bd256d',url:'https://huggingface.co/ggml-org/models/resolve/499bc8821c6b12b4e53c5bffcb21ec206f212d81/tinyllamas/stories260K.gguf' };
const hasFile=async(p,bytes)=>{if(!p)return false;const file=await stat(p).catch(()=>null);return Boolean(file?.isFile() && (bytes ? file.size===bytes : file.size>0));};
export function registerRuntimeSettings({handle,models,preferences,modelDirectory,runtimeRoot,findRuntime,fetchImpl,installCatalogModel}){
  const downloadableModels = platformModels();
  const options={resourcesPath:path.dirname(runtimeRoot)};
  const filesFor=model=>Object.fromEntries(model.files.map(f=>[f.role,path.join(modelDirectory,model.storageID||model.id,f.filename)]));
  async function modelStatus(){
    const result={};
    for(const slot of ['asrLocal','analysisLocal']){
      const config=models().models[slot];
      const missing=[];
      if(config){for(const p of [config.executable,config.modelPath,config.encoderPath,config.projectorPath,config.draftPath,config.serverPath].filter(Boolean))if(!await hasFile(p))missing.push(path.basename(p));}
      result[slot]={configured:Boolean(config),filesAvailable:Boolean(config?.modelPath)&&!missing.length,missing};
    }
    await Promise.all(downloadableModels.map(async model=>{
      const selected=models().models[model.provider==='llama'?'analysisLocal':'asrLocal'];
      const paths=filesFor(model),missing=[];
      for(const f of model.files)if(!await hasFile(paths[f.role],f.bytes))missing.push(f.filename);
      result[model.id]={configured:selected?.modelPath===paths.modelPath,filesAvailable:!missing.length,missing};
    }));
    return result;
  }
  async function config(){
    const chosen=models().models.analysisLocal;
    const executable=chosen?.executable || await findRuntime('llama-completion');
    return {executable,runtimeMode:preferences().llamaAcceleration||'auto',modelPath:chosen?.modelPath};
  }
  handle('models:runtime',async force=>{
    if(force===true)resetLlamaRuntimeFailures();
    const selected=await config();
    const [text,audio,status]=await Promise.all([probeLlamaRuntime(selected,options),probeLlamaRuntime({executable:await findRuntime('llama-mtmd-cli'),provider:'qwen-asr',runtimeMode:selected.runtimeMode},{...options,kind:'asr'}),modelStatus()]);
    const last=lastLlamaInference();
    const draftProfile = process.platform === 'win32' ? assessQwenHardware(audio, force === true) : null;
    const calibration = lastAsrCalibration();
    if (draftProfile && calibration?.mode === selected.runtimeMode) {
      draftProfile.calibration = calibration;
      if (calibration.highAttempt || (calibration.testedTier === '1.7B' && calibration.tier === '0.6B')) {
        draftProfile.tier = '0.6B';
        draftProfile.id = 'qwen3-asr-dflash-0.6B';
      }
    }
    return {platform:process.platform,draftProfile,lastAsrDraft:lastAsrDraft(),available:text.available&&audio.available,backend:text.backend,gpuDetected:Boolean(text.enumerated || text.detectedDevices?.length),backendUsable:text.usable??null,requested:selected.runtimeMode,devices:text.detectedDevices?.length?text.detectedDevices:text.devices,modelStatus:status,reason:[...new Set([text.reason,audio.reason].filter(Boolean))].join(' '),tools:[{id:'llama-completion',path:text.executable,available:text.available},{id:'llama-mtmd-cli',path:audio.executable,available:audio.available}],lastInference:last?{...last,observedAt:last.date}:null};
  });
  handle('models:selectDownloaded',async id=>{
    const model=downloadableModels.find(item=>item.id===id);if(!model)throw new Error('未知模型。');
    const available=await modelStatus();
    if(!available[id]?.filesAvailable)throw new Error('模型尚未完整下载。');
    if (model.tier) return installCatalogModel(id);
    const executable=await findRuntime(model.runtime);if(!executable)throw new Error('未找到对应的推理程序。');
    const paths=filesFor(model);
    for(const f of model.files)await downloadModel(f,path.dirname(paths[f.role]),{fetchImpl:()=>{throw new Error('校验失败，请重新下载此模型。');}});
    const config = await prepareModelConfig(model,paths,executable,findRuntime);
    await models().save(model.provider==='llama'?'analysis':'asr',config);return true;
  });
  let running=false;
  handle('models:benchmark',async()=>{
    if(running)throw new Error('正在测试推理，请稍候。');
    running=true;
    try{
      const selected=await config();
      if(!selected.modelPath)selected.modelPath=await downloadModel(diagnostic,path.join(modelDirectory,'diagnostics'),{fetchImpl});
      const requested=selected.runtimeMode;
      const baseline=await benchmarkLlamaRuntime({...selected,runtimeMode:'cpu'},options);
      const probe=await probeLlamaRuntime(selected,options);
      if(requested==='vulkan'&&!probe.available)throw new Error(probe.reason);
      const measured=requested!=='cpu' && probe.available && probe.backend!=='cpu' ? await benchmarkLlamaRuntime(selected,options) : baseline;
      const cpu=baseline.observation,actual=measured.observation;
      return {...actual,observedAt:actual.date,cpu,requested,reason:measured.fallbackReason || measured.reason || probe.reason,validationCommand:measured.validationCommand,
        speedup:actual.verifiedGpuOffload && cpu.evalTokensPerSecond>0 && actual.evalTokensPerSecond>0?actual.evalTokensPerSecond/cpu.evalTokensPerSecond:null};
    }finally{running=false;}
  });
}
