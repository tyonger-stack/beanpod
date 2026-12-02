import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { runTool } from '../workbench/tools.mjs';
import { normalizeAudio } from './audio.mjs';
const prefix = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Speech; ";
const command = script => ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(prefix + script, 'utf16le').toString('base64')];
export const appleSpeechExecutable = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../local-tools/darwin/BeanpodSpeech.app/Contents/MacOS/BeanpodSpeech');
const powershell = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const decoded = value => `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(value).toString('base64')}'))`;
export function parseSystemRecognizers(text) {
  const data = JSON.parse(text); const items = Array.isArray(data) ? data : data ? [data] : [];
  if (!items.every(item => item && typeof item.id === 'string' && typeof item.language === 'string' && typeof item.name === 'string')) throw new Error('系统识别器列表格式不正确');
  return items;
}
export async function listSystemRecognizers({ platform = process.platform, run = runTool } = {}) {
  if (platform === 'darwin') {
    try {
      const data = JSON.parse(await run(appleSpeechExecutable(), ['--list'], { timeout: 30000 }));
      const recognizers = parseSystemRecognizers(JSON.stringify(data.recognizers));
      return { available: recognizers.length > 0, recognizers, authorization: data.authorization, reason: recognizers.length ? 'Apple Speech 本机识别。检查语言不请求权限；首次转写时需要语音识别授权。' : 'Apple Speech 未发现本机识别语言。请安装听写语言，或选择 Whisper。' };
    } catch (error) { return { available: false, recognizers: [], reason: `Apple Speech 助手不可用。请在 Windows 目录运行 npm start 构建（需要 Xcode Command Line Tools）：${error.message}` }; }
  }
  if (platform !== 'win32') return { available: false, recognizers: [], reason: '此平台没有系统语音识别适配器。' };
  try {
    const output = await run(powershell(), command("$items=@([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | ForEach-Object { @{id=$_.Id;language=$_.Culture.Name;name=$_.Description} }); ConvertTo-Json -InputObject $items -Compress"), { timeout: 30000 });
    const recognizers = parseSystemRecognizers(output);
    return { available: recognizers.length > 0, recognizers, reason: recognizers.length ? '使用已安装的 Windows 离线听写识别器。' : '未找到桌面语音识别器。请在 Windows 语言设置安装语音功能后重试；部分系统仅提供在线语音。' };
  } catch (error) { return { available: false, recognizers: [], reason: `无法加载 Windows System.Speech：${error.message}` }; }
}
export function parseSystemTranscript(text) {
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.segments) || !data.segments.every(segment => typeof segment.text === 'string' && Number.isFinite(segment.start) && segment.start >= 0 && Number.isFinite(segment.end) && segment.end >= segment.start)) throw new Error('系统转写结果格式不正确');
  const transcript = typeof data.transcript === 'string' ? data.transcript.trim() : data.segments.map(segment => segment.text.trim()).join(' ').trim();
  if (!transcript) throw new Error('系统识别器没有识别出文字，请检查所选语言');
  return { transcript, segments: data.segments };
}
export async function runSystemSpeech(file, config, { signal } = {}) {
  if (!['win32', 'darwin'].includes(process.platform)) throw new Error('系统识别在此平台不可用');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'beanpod-system-speech-'));
  try {
    const audio = await normalizeAudio(file, directory, { signal });
    if (process.platform === 'darwin') return parseSystemTranscript(await runTool(appleSpeechExecutable(), ['--transcribe', config.recognizerId, audio], { signal, timeout: (config.timeoutSeconds || 300) * 1000 }));
    const script = `$recognizer=[System.Speech.Recognition.SpeechRecognitionEngine]::new(${decoded(config.recognizerId)}); try { $recognizer.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new()); $recognizer.InitialSilenceTimeout=[TimeSpan]::FromSeconds(300); $recognizer.BabbleTimeout=[TimeSpan]::FromSeconds(300); $recognizer.SetInputToWaveFile(${decoded(audio)}); $segments=@(); while ($null -ne ($result=$recognizer.Recognize())) { $start=$result.Audio.AudioPosition.TotalSeconds; $segments+=@{text=$result.Text;start=$start;end=$start+$result.Audio.Duration.TotalSeconds} }; ConvertTo-Json -InputObject @{segments=$segments} -Depth 5 -Compress } finally { $recognizer.Dispose() }`;
    const output = await runTool(powershell(), command(script), { signal, timeout: (config.timeoutSeconds || 300) * 1000 });
    return parseSystemTranscript(output);
  } finally { await rm(directory, { recursive: true, force: true }); }
}
