import { deviceFileIdentity } from './device-file-identity.mjs';
import { stageClock } from './stage.mjs';
import { symbol } from './symbols.mjs';

export function createKeepCard(discardSaved, onKeep = () => {}) {
  const card = document.createElement('section');
  card.id = 'keep-card';
  card.hidden = true;
  card.setAttribute('aria-labelledby', 'keep-title');
  card.innerHTML = `<header><span aria-hidden="true" class="keep-icon"></span><div><h3 id="keep-title"></h3><p id="keep-meta"></p></div></header>
    <p id="keep-note"></p><div class="keep-actions"><button id="discard-recording">不要这条</button><button id="keep-recording" class="primary">留着</button><button id="undo-discard">撤销，还是留着</button></div>
    <button id="keep-device-files" type="button" hidden>查看密盒原件…</button><small id="keep-countdown"></small><progress max="1" aria-label="剩余时间"></progress>`;
  document.body.append(card);
  const get = id => card.querySelector('#' + id);
  let item, timer, deadline, discarding;
  function dismiss() {
    if (item) { if (discarding) void discardSaved(item.id); else onKeep(item); }
    clearInterval(timer);
    item = null;
    card.hidden = true;
  }
  function tick() {
    if (!item) return;
    const left = Math.max(0, deadline - Date.now());
    if (!left) {
      dismiss();
      return;
    }
    get('keep-countdown').textContent = Math.ceil(left / 1000) + (discarding ? ' 秒后移到最近删除' : ' 秒后自动留着');
    card.querySelector('progress').value = left / (discarding ? 5000 : 10000);
  }
  function chooseDiscard(value) {
    discarding = value;
    deadline = Date.now() + (value ? 5000 : 10000);
    get('keep-title').textContent = value ? '这条不要了' : '录好了';
    card.querySelector('.keep-icon').innerHTML = symbol(value ? 'trash' : 'waveform');
    get('keep-note').textContent = value ? '这条录音会移到最近删除，还可以从那里恢复。' : '留着的话，它会出现在录音列表里。';
    get('discard-recording').hidden = get('keep-recording').hidden = value;
    get('undo-discard').hidden = !value;
    const deviceCopy = Boolean(deviceFileIdentity(item)) || /^D3200 /.test(item?.origin || '');
    get('keep-device-files').hidden = !deviceCopy;
    if (deviceCopy) get('keep-note').textContent = value ? '仅本机副本将在 5 秒后移到最近删除；密盒原件保留。可撤销。删除原件请到密盒文件列表核对。' : '本机副本与密盒原件分别保留。「不要这条」只移除本机副本，密盒原件不会删除。';
    tick();
  }
  get('keep-device-files').onclick = () => { document.getElementById('show-device')?.click(); };
  get('keep-recording').onclick = dismiss;
  get('discard-recording').onclick = () => { chooseDiscard(true); get('undo-discard').focus(); };
  get('undo-discard').onclick = () => { chooseDiscard(false); get('keep-recording').focus(); };
  card.addEventListener('keydown', event => {
    if (discarding || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault(); get(event.key === 'ArrowLeft' ? 'discard-recording' : 'keep-recording').focus();
  });
  return {
    show(saved, sourceName) {
      dismiss();
      item = saved;
      get('keep-meta').textContent = stageClock(saved.duration) + ' · 来自 ' + sourceName;
      card.hidden = false;
      chooseDiscard(false);
      timer = setInterval(tick, 200);
    },
    dismiss
  };
}
