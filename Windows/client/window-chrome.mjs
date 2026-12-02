const host = document.querySelector('[data-window-controls]');
const api = window.beanpod;
if (host && api) {
  document.documentElement.dataset.host = api.platform;
  const settings = location.pathname.endsWith('/settings.html');
  if (api.platform !== 'darwin' && api.platform !== 'win32') {
    for (const [action,label,mark] of [['close','关闭窗口','×'],['minimize','最小化','−'],['zoom','最大化或还原','↗']]) {
      const control = document.createElement('button');
      control.type='button'; control.dataset.action=action;control.className='window-dot';
      control.setAttribute('aria-label',label);control.title=label;
      control.textContent=mark;control.disabled=settings && action!=='close';
      control.addEventListener('click',()=>api.windowAction(action));
      host.append(control);
    }
  }
}
