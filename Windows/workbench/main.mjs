import { askKnowledge, needsMaterialTranslation, processReading, searchKnowledge } from "./knowledge.mjs";
import { registerIntegrations } from "./integrations.mjs";
import { registerSources } from "./sources.mjs";
import { watch } from "node:fs";
import {sharesDictation} from "../library/sharing.mjs";

export async function registerWorkbench({
  handle,
  settingsHandle,
  library,
  analysisConfig,
  preferences,
  app,
  dialog,
  mainWindow,
}) {
  registerIntegrations({ handle, library, app, mainWindow, preferences });
  await registerSources({
    handle,
    settingsHandle,
    library,
    app,
    dialog,
    mainWindow,
  });
  handle("workbench:inbox", async id=>{
    if(id===undefined)return (await library.list()).filter(row=>row.inboxPending).map(row=>row.id);
    if(!Number.isInteger(id))throw new Error("无效的资料编号。");
    return library.mutate(rows=>{const item=rows.find(row=>row.id===id);if(item)delete item.inboxPending;});
  });
  let timer;
  const changes=watch(await library.root(),(_event,name)=>{
    if(name!=="library.json")return;
    clearTimeout(timer);timer=setTimeout(()=>{const target=mainWindow();if(target&&!target.isDestroyed())target.webContents.send("workbench:shortcut",{type:"inbox"});},200);
  });
  changes.on("error",()=>changes.close());
  app.once("before-quit",()=>{changes.close();clearTimeout(timer);});
  handle("workbench:find", async (query, filters) =>
    searchKnowledge(await library.list(), String(query || "").slice(0, 4000), {
      ...filters,
      includeDictation: await sharesDictation(library),
    }),
  );
  handle("workbench:ask", async (question, filters) =>
    askKnowledge(
      await library.list(),
      question,
      { ...filters, includeDictation: await sharesDictation(library) },
      await analysisConfig(),
    ),
  );
  handle("workbench:read", async (id, kind, options) => {
    if (kind === 'autoTranslate') {
      const prefs = preferences();
      if (!prefs.autoTranslate || !needsMaterialTranslation(await library.get(id), prefs.translationLanguage)) return false;
      await processReading(library, id, 'translation', {language:prefs.translationLanguage,style:prefs.translationStyle,custom:prefs.translationPrompt}, await analysisConfig());
      return true;
    }
    return processReading(library, id, kind, options, await analysisConfig());
  });
}
