const errorPanel = document.getElementById('startup-error');
try {
  await import('./renderer.js');
  const heroImage = document.querySelector('.overview-hero img');
  if (heroImage) await heroImage.decode().catch(() => { heroImage.hidden = true; });
  delete document.documentElement.dataset.startup;
} catch (error) {
  console.error('Workbench startup failed', error);
  errorPanel.querySelector('p').textContent = error.message;
  errorPanel.querySelector('button').onclick = () => location.reload();
  errorPanel.hidden = false;
}
window.beanpod.presentWorkbench(errorPanel.hidden);
