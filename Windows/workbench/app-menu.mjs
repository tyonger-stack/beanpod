import { translateUI } from '../client/i18n-core.mjs';
export function buildAppMenu({ send, platform = process.platform, language = 'system', locale = 'zh-CN', notchVisible=true, toggleNotch, previewNotch }) {
  const tr = value => translateUI(value, language, locale);
  const item = (label, action, accelerator) => ({ id: 'app-menu-' + action, label: tr(label), ...(accelerator ? {accelerator} : {}), click: () => send({type:'appMenu',action}) });
  // R/D/L/comma/period remain owned by recording.mjs; menu clicks call controls once.
  const hint = key => platform === 'darwin' ? `（⌘${key}）` : `（Ctrl+${key}）`;
  const template = [
    ...(platform === 'darwin' ? [{role:'appMenu'}] : []),
    {label:tr('文件'),submenu:[item('新建笔记','new-note','CommandOrControl+N'),item('导入音频…','import-audio'),item('导入笔记…','import-note'),item('从链接导入…','import-link','CommandOrControl+Shift+I'),{type:'separator'},item('设置…'+hint(','),'settings'),...(platform==='darwin'?[]:[{role:'quit',label:tr('退出')}])]},
    {label:tr('编辑'),submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]},
    {label:tr('前往'),submenu:[item('总览','overview'),item('录音','library'),item('素材','materials'),item('语音输入','dictation'),item('知识库','knowledge'),item('密盒','device'),item('最近删除','trash')]},
    {label:tr('录音'),submenu:[item('开始 / 暂停 / 继续'+hint('R'),'record'),item('用电脑麦克风录音','microphone','CommandOrControl+Alt+R'),item('标重点'+hint('D'),'mark'),item('结束录音'+hint('.'),'finish'),item('展开 / 收起录音舞台'+hint('L'),'stage'),
      {id:'app-menu-notch',label:tr(notchVisible?'隐藏刘海快捷面板':'显示刘海快捷面板'),click:()=>toggleNotch?.()},
      {type:'separator'},item('重命名选中的录音…','rename'),item('让 AI 给选中的录音重新起标题','retitle-record'),item('重新转写选中的录音','transcribe'),item('选中素材的画面…','source-video'),item('移到最近删除…','trash-record','CommandOrControl+Backspace'),item('从密盒删除选中的录音…','device-delete'),item('用 Wi-Fi 快传还没下载的录音…','wifi-transfer')]},
    {label:tr('回听'),submenu:[item('播放 / 暂停','play'),item('往回 15 秒','back','CommandOrControl+Alt+Left'),item('往后 15 秒','forward','CommandOrControl+Alt+Right'),item('上一个重点标记','previous-mark','CommandOrControl+Alt+Up'),item('下一个重点标记','next-mark','CommandOrControl+Alt+Down'),item('在播放的位置标重点','play-mark','CommandOrControl+Alt+D'),{type:'separator'},item('放慢','slower','CommandOrControl+['),item('加快','faster','CommandOrControl+]'),item('正常速度','normal','CommandOrControl+0')]},
    {label:tr('语音输入'),submenu:[item('打开语音输入','dictation'),item('试说 5 秒（只显示结果）','trial','CommandOrControl+Shift+D')]},
    {label:tr('预览'),submenu:[{id:'app-menu-notch-start',label:tr('预览录音开始提示'),click:()=>previewNotch?.(true)},{id:'app-menu-notch-end',label:tr('预览录音结束提示'),click:()=>previewNotch?.(false)}]},
    {label:tr('帮助'),submenu:[{label:tr('上手引导'),click:()=>send({type:'workbench',action:'welcome'})},{label:tr('连接 AI 助手…'),click:()=>send({type:'workbench',action:'connect'})},item('录音与使用检查','help')]}
  ];
  return template;
}
export function installAppMenu({ Menu, app, mainWindow, preferences = () => ({}), notch=()=>undefined }) {
  const send = event => { const win=mainWindow();if(!win||win.isDestroyed())return;win.show();win.focus();win.webContents.send('workbench:shortcut',event); };
  const menu=Menu.buildFromTemplate(buildAppMenu({send,language:preferences().language,locale:app.getLocale(),notchVisible:preferences().notchPanel!==false,toggleNotch:()=>notch()?.setVisible(preferences().notchPanel===false),previewNotch:started=>notch()?.preview(started)}));Menu.setApplicationMenu(menu);return menu;
}
