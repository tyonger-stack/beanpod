export async function waitForAppWindow(app, pageName = 'index.html', timeout = 15000) {
  const expected = 'beanpod://app/' + pageName;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const page = app.windows().find(candidate => !candidate.isClosed() && candidate.url().split(/[?#]/)[0] === expected);
    if (page) {
      await page.waitForFunction(() => Boolean(window.beanpod), null, {timeout:Math.max(1,deadline-Date.now())});
      return page;
    }
    await new Promise(resolve => setTimeout(resolve,50));
  }
  throw new Error('Application window did not load: ' + expected);
}
