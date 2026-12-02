export function selectModel(models, kind, mode = 'selected') {
  const selected = models[kind];
  const previousLocal = models[kind+'Local'];
  const local = (previousLocal?.provider !== 'system' ? previousLocal : null) || (selected?.provider && selected.provider !== 'system' ? selected : null);
  const cloud = models[kind + 'Cloud'] || (!selected?.provider ? selected : null);
  if (['system','cloud','gateway'].includes(mode)) {
    const entry=mode==='system' ? models.asrSystem || [previousLocal,selected].find(v=>v?.provider==='system') : mode==='gateway' ? models[kind+'Gateway'] : cloud;
    if(!entry)throw new Error(mode==='system'?'请先选择系统识别语言。':mode==='gateway'?'请先设置高阶网关服务。':'请先配置云端服务。');
    return {...entry};
  }
  if (mode === 'local') { if (!local) throw new Error('请先选择本机模型'); return { ...local }; }
  if (mode === 'cloudFirst') {
    if (kind === 'analysis' && cloud && !local) return { ...cloud };
    if (!local) throw new Error('请先配置备用本机模型');
    return cloud ? { ...cloud, fallback: { ...local } } : { ...local };
  }
  if (!selected) throw new Error('请先设置模型'); return { ...selected };
}
export async function executeWithFallback(config, signal, execute, { useModelTimeout = true } = {}) {
  signal?.throwIfAborted();
  const attempt = async model => {
    let attemptSignal = signal;
    if (useModelTimeout) {
      const timeout = AbortSignal.timeout((model.timeoutSeconds || 120) * 1000);
      attemptSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    }
    return { value: await execute(model, attemptSignal), model: model.model };
  };
  try { return await attempt(config); }
  catch (error) { if (signal?.aborted || !config.fallback) throw error; return attempt(config.fallback); }
}
