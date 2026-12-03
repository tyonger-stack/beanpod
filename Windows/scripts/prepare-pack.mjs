import {stat,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const exists=async file=>Boolean((await stat(path.join(root,file)).catch(()=>null))?.isFile());
const speakerDir='local-tools/speaker-diarization';
const groups=[
  ['fetch-local-tools.py',['local-tools/ggml-base.bin','local-tools/whisper-cli.exe','local-tools/whisper.dll','local-tools/llama/llama-completion.exe','local-tools/llama/llama-mtmd-cli.exe','local-tools/llama/llama-server.exe','local-tools/funasr/llama-funasr-paraformer.exe','local-tools/funasr/llama-funasr-cli.exe','local-tools/funasr/FunASR-LICENSE.txt']],
  ['fetch-vc-runtime.py',['local-tools','local-tools/llama','local-tools/funasr'].flatMap(folder=>['msvcp140.dll','msvcp140_1.dll','vcruntime140.dll','vcruntime140_1.dll','Microsoft-Visual-Cpp-runtime.txt'].map(name=>folder+'/'+name))],
  ['../../scripts/prepare-speaker-diarization.py',['bin/sherpa-onnx-offline-speaker-diarization.exe','bin/onnxruntime.dll','bin/msvcp140.dll','bin/msvcp140_1.dll','bin/vcruntime140.dll','bin/vcruntime140_1.dll','segmentation.onnx','camplus.onnx','licenses/Sources.txt','licenses/ONNX-Runtime-LICENSE.txt','licenses/ONNX-Runtime-ThirdPartyNotices.txt'].map(name=>speakerDir+'/'+name),
    ['--platform','windows-x64','--destination',path.join(root,speakerDir),'--vc-runtime',path.join(root,'local-tools')]],
  ['fetch-llama-vulkan.py',['llama-completion.exe','llama-mtmd-cli.exe','llama-server.exe','ggml-vulkan.dll','msvcp140.dll','vcruntime140_1.dll','runtime-manifest.json'].map(name=>'local-tools/llama-vulkan/'+name)],
  ['fetch-media-tools.py',['media-tools/ffmpeg.exe','media-tools/yt-dlp.exe','media-tools/_internal/base_library.zip','media-tools/yt-dlp-THIRD_PARTY_LICENSES.txt']]
];
for(const [script,files,options=[]] of groups){
  if((await Promise.all(files.map(exists))).every(Boolean))continue;
  const windows=process.platform==='win32';
  const launcher=windows && spawnSync('py',['-3','--version']).status===0?'py':'python3';
  const args=[...(launcher==='py'?['-3']:[]),path.join(root,'scripts',script),...options];
  console.log('准备 Windows 组件',script);
  const result=spawnSync(launcher,args,{stdio:'inherit'});
  if(result.error || result.status!==0)throw new Error('无法准备依赖。需要 Python 3.11+ 和网络连接。',{cause:result.error});
  for(const file of files)if(!await exists(file))throw new Error('缺少打包组件 '+file);
}
for(const file of ['mcp/beanpod-cli.exe','media-tools/beanpod-job.exe','media-tools/beanpod-key-release.exe'])
  if(!await exists(file))throw new Error('缺少 Windows 启动程序 '+file+'。详见 README。');
const model=await readFile(path.join(root,'local-tools/ggml-base.bin'));
if(createHash('sha256').update(model).digest('hex')!=='60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe')throw new Error('Whisper base 权重校验失败。');
