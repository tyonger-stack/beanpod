const node = (tag, text, props = {}) => Object.assign(document.createElement(tag), { textContent: text, ...props });
const button = (text, action) => { const element = node('button', text, { type: 'button' }); element.onclick = action; return element; };
export function installIntegrationUI(ui, api = window.workbench) {
  const invoke = (method, ...args) => api.invoke(method, ...args);
  const modal = node('dialog', '', { className: 'workbench-dialog' });
  const title = node('h2', ''), body = node('div', ''), message = node('p', '', { role: 'status' });
  modal.append(title, body, message, button('关闭', () => modal.close())); document.body.append(modal);
  let polling;
  modal.addEventListener('close', () => { clearInterval(polling); polling = undefined; });
  const act = async (target, work) => { target.disabled = true; message.textContent = ''; try { await work(); } catch (error) { message.textContent = error.message; } finally { target.disabled = false; } };
  async function showMinutes() {
    title.textContent = '飞书妙记'; body.replaceChildren(); message.textContent = '正在读取飞书妙记…'; modal.showModal();
    try {
      const items = await invoke('minutes'); message.textContent = items.length ? '导入会从已授权的飞书账号下载所选录音；无音频权限时导入文字稿。' : '最近 30 天没有找到妙记。';
      for (const item of items) {
        const row = node('div', '', { className: 'row' }); row.append(node('span', `${item.title} · ${Math.round(item.duration)} 秒`));
        const importButton = button(item.imported ? '已导入' : '导入', () => act(importButton, async () => {
          const result = await invoke('pullMinute', item.token); importButton.textContent = '已导入'; item.imported = result.id;
          await ui.refresh(); document.dispatchEvent(new CustomEvent('beanpod-imported', { detail: { id: result.id } })); message.textContent = result.textOnly ? '已导入文字稿。飞书未提供音频。' : '录音已导入。';
        }).then(() => { importButton.disabled = Boolean(item.imported); }));
        importButton.disabled = Boolean(item.imported); row.append(importButton); body.append(row);
      }
    } catch (error) { message.textContent = error.message; }
  }
  const minutesButton = button('飞书妙记', () => showMinutes()); minutesButton.id = 'feishu-minutes';
  ui.$('import-note')?.after(minutesButton);
  ui.openRewriteVideo = text => {
    const record = ui.state.selected; if (!record) return;
    title.textContent = '交给 TeleAgent 制作视频'; body.replaceChildren(); message.textContent = '准备工程不花积分。在 TeleAgent 发送任务后会先报价，经你确认才开始生成。';
    const script = node('textarea', '', { rows: 8, value: text ?? record.rewrites?.[0]?.text ?? record.transcript ?? '', ariaLabel: '口播稿' });
    const host = node('input', '', { placeholder: '已在 Renoise 上传并审核通过的主播素材编号', ariaLabel: '主播素材编号', maxLength: 200 });
    const style = node('select', '', { ariaLabel: '包装风格' });
    for (const [value, text] of [['premium', '高级 · 网感'], ['restrained', '高级 · 克制'], ['variety', '综艺花字']]) style.add(new Option(text, value));
    const ratio = node('select', '', { ariaLabel: '视频比例' }); for (const value of ['9:16', '16:9']) ratio.add(new Option(value, value));
    const create = button('准备工程', () => act(create, async () => {
      const job = await invoke('video', record.id, { script: script.value, host: host.value.trim(), style: style.value, ratio: ratio.value });
      const task = node('textarea', '', { readOnly: true, value: job.prompt, rows: 5, ariaLabel: 'TeleAgent 任务指令' });
      body.replaceChildren(node('p', '在 TeleAgent 新建会话，选择工程目录，粘贴以下指令。报价确认在 TeleAgent 中完成。'), task,
        button('复制任务指令', async () => { try { await navigator.clipboard.writeText(job.prompt); message.textContent = '已复制任务指令。'; } catch { task.select(); message.textContent = '请按 Ctrl+C 复制。'; } }),
        button('打开工程目录', () => invoke('openJob', job.id).catch(error => { message.textContent = error.message; })));
      message.textContent = '工程已准备。尚未提交或消耗积分。';
    }));
    body.append(node('label', '口播稿'), script, node('label', '主播素材'), host, style, ratio, create); modal.showModal();
  };
  const videoButton = button('制作视频', () => ui.openRewriteVideo()); videoButton.id = 'make-video';
  document.querySelector('.editor-heading footer')?.append(videoButton);
  const jobsButton = button('视频进度', async () => {
    title.textContent = '视频任务'; body.replaceChildren(); message.textContent = ''; modal.showModal();
    const refresh = async () => {
      try {
        const jobs = await invoke('jobs'); body.replaceChildren();
        if (!jobs.length) body.append(node('p', '还没有视频任务。'));
        const names = { waiting: '等待 TeleAgent 报价', quoted: '已报价，等待你在 TeleAgent 确认', producing: '制作中', finished: '已交付到资料库', failed: '制作失败' };
        for (const job of jobs) {
          const row = node('section', '', { className: 'model-card' });
          row.append(node('h3', job.title), node('p', names[job.phase] || job.phase));
          if (job.quote?.credits != null) row.append(node('p', `报价 ${job.quote.credits} 积分`));
          if (job.progress) row.append(node('p', job.progress.detail || job.progress.step));
          if (job.result?.error || job.quote?.error) row.append(node('p', job.result?.error || job.quote?.error));
          row.append(button('打开工程目录', () => invoke('openJob', job.id).catch(error => { message.textContent = error.message; }))); body.append(row);
        }
      } catch (error) { message.textContent = error.message; }
    };
    await refresh(); polling = setInterval(refresh, 3000);
  }); jobsButton.id = 'video-jobs'; minutesButton.after(jobsButton);
  api.onShortcut(event => { if (event?.type === 'feishuImported') { void ui.refresh(); document.dispatchEvent(new CustomEvent('beanpod-imported', { detail: { id: event.id } })); } else if (event?.type === 'feishuSyncError') ui.status(event.message); });
  return { showMinutes };
}
