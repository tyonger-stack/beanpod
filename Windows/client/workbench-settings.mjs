const api = window.beanpod.workbenchSettings;
const status = document.getElementById("settings-status");
const settings = await api("read");
for (const control of document.querySelectorAll("[data-material-setting]")) {
  const key = control.dataset.materialSetting;
  if (control.type === "checkbox") control.checked = settings[key];
  else control.value = settings[key];
  control.addEventListener("change", async () => {
    try {
      await api(
        "set",
        key,
        control.type === "checkbox" ? control.checked : control.value,
      );
      status.textContent = "设置已保存。";
    } catch (e) {
      status.textContent = e.message;
    }
  });
}
for (const control of document.querySelectorAll("[data-workbench-action]")) {
  control.addEventListener("click", async () => {
    try {
      const action = control.dataset.workbenchAction;
      status.textContent =
        (action === "clean" ? await api("clean") : await api("show", action)) ||
        "";
    } catch (e) {
      status.textContent = e.message;
    }
  });
}
