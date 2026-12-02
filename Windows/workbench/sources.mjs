import { clipboard, shell, BrowserWindow, session } from "electron";
import path from "node:path";
import {createPlatformResolver,platformPages,platformURL} from "./platforms.mjs";
import { promises as fs } from "node:fs";
import {
  mediaExtensions,
  importMaterial,
  importWeb,
  fetchMaterialVideo,
  exportConverted,
} from "./media.mjs";
import { registerConnections } from "./connections.mjs";
import { exportMacLibrary } from "./migration.mjs";
import {sharesDictation,setDictationSharing} from "../library/sharing.mjs";

const sites = {
  bilibili: ["https://www.bilibili.com", "bilibili.com"],
  youtube: ["https://www.youtube.com", "youtube.com"],
  douyin: ["https://www.douyin.com", "douyin.com"],
  red: ["https://www.xiaohongshu.com", "xiaohongshu.com"],
  channels: ["https://channels.weixin.qq.com", "weixin.qq.com"],
};
export async function registerSources({
  handle,
  settingsHandle,
  library,
  app,
  dialog,
  mainWindow,
}) {
  const file = path.join(app.getPath("userData"), "workbench.json");
  let options = {
    welcome: false,
    http: false,
    watchClipboard: false,
    keepVideo: "short",
  };
  const valid = (key, value) =>
    Object.hasOwn(options, key) &&
    (key === "keepVideo"
      ? ["always", "never", "short"].includes(value)
      : typeof value === "boolean");
  try {
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    for (const key of Object.keys(options))
      if (valid(key, saved[key])) options[key] = saved[key];
  } catch (e) {
    if (e.code !== "ENOENT") console.warn("无法读取工作台偏好。");
  }
  let writes = Promise.resolve();
  function saveOption(key, value) {
    if (!valid(key, value)) throw new Error("未知偏好。");
    const operation = writes.then(async () => {
      const next = { ...options, [key]: value };
      await fs.writeFile(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
      await fs.rename(file + ".tmp", file);
      options = next;
      return next;
    });
    writes = operation.catch(() => {});
    return operation;
  }
  const connectionStatus=registerConnections({
    handle,
    app,
    library,
    options: () => options,
    saveOption,
  });
  settingsHandle("workbench:settings", async (action, key, value) => {
    if (action === 'connections') {
      const loginPlatforms={};
      await Promise.all(Object.entries(sites).map(async ([id,[url]])=>{
        loginPlatforms[id]=(await profile(id).cookies.get({url})).length>0;
      }));
      return {...connectionStatus(),loginPlatforms};
    }
    if (action === "read") {
      const root=await library.root();const entries=await fs.readdir(root,{withFileTypes:true});
      const sizes=await Promise.all(entries.filter(e=>e.isFile()&&/^\d+\.video\.mp4$/.test(e.name)).map(async e=>(await fs.stat(path.join(root,e.name)).catch(()=>null))?.size||0));
      return {...options,shareDictation:await sharesDictation(library),videoStorageBytes:sizes.reduce((a,b)=>a+b,0)};
    }
    if(action==="set"&&key==="shareDictation")return setDictationSharing(library,value);
    if (action === "set" && ["watchClipboard", "keepVideo"].includes(key))
      return saveOption(key, value);
    if (action === "clean") {
      const root = await library.root();
      const ids = (await library.list()).map((r) => r.id);
      const assets = [];
      for (const id of ids) {
        const file = path.join(root, id + ".video.mp4");
        try {
          const stat = await fs.lstat(file);
          if (stat.isFile()) assets.push({ id, file, size: stat.size });
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
        }
      }
      if (!assets.length) return "没有保留的视频画面。";
      const choice = await dialog.showMessageBox(mainWindow(), {
        type: "question",
        buttons: ["取消", "清理画面"],
        defaultId: 0,
        cancelId: 0,
        message:
          "清理 " +
          assets.length +
          " 个视频画面（" +
          Math.ceil(assets.reduce((n, v) => n + v.size, 0) / 1048576) +
          " MB）？",
        detail: "音频和文字稿会保留。",
      });
      if (choice.response !== 1) return "已取消。";
      await library.mutate(async (rows) => {
        for (const asset of assets) {
          const row = rows.find((r) => r.id === asset.id);
          if (row) {
            await fs.rm(asset.file, { force: true });
            delete row.hasVideo;
          }
        }
      });
      return "画面已清理。";
    }
    if (
      action === "show" &&
      ["connect", "sources", "login", "welcome", "video"].includes(key)
    ) {
      const win = mainWindow();
      win.show();
      win.focus();
      win.webContents.send("workbench:shortcut", {
        type: "workbench",
        action: key,
      });
      return;
    }
    throw new Error("未知设置。");
  });
  handle("workbench:prefs", (key, value) =>
    key === undefined ? options : saveOption(key, value),
  );
  handle("workbench:clipboard", () =>
    options.watchClipboard ? clipboard.readText().trim().slice(0, 8192) : "",
  );
  handle("workbench:migrate",async()=>{
    const open=await dialog.showOpenDialog(mainWindow(),{properties:["openDirectory","createDirectory"],title:"导出原版 Mac 可读取的资料库"});
    return open.canceled ? null : exportMacLibrary(library,open.filePaths[0]);
  });
  const loginWindows = new Map();
  function profile(key) {
    return session.fromPartition("persist:beanpod-media-" + key);
  }
  handle("workbench:login", (key) => {
    if (!Object.hasOwn(sites, key)) throw new Error("未知平台。");
    const ses = profile(key);
    ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
    let child = loginWindows.get(key);
    if (child && !child.isDestroyed()) {
      child.focus();
      return;
    }
    child = new BrowserWindow({
      parent: mainWindow(),
      width: 880,
      height: 700,
      title: "平台登录",
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    loginWindows.set(key, child);
    const safe = (url) => {
      try {
        return new URL(url).protocol === "https:";
      } catch {
        return false;
      }
    };
    child.webContents.on("will-navigate", (e, url) => {
      if (!safe(url)) e.preventDefault();
    });
    child.webContents.setWindowOpenHandler(({ url }) => {
      if (safe(url)) void child.loadURL(url).catch(() => {});
      return { action: "deny" };
    });
    child.on("closed", () => loginWindows.delete(key));
    return child.loadURL(sites[key][0]);
  });
  handle("workbench:loginClear", async (key) => {
    if (!Object.hasOwn(sites, key)) throw new Error("未知平台");
    await profile(key).clearStorageData();
  });
  handle("workbench:link", async (url, keep, browserMode=false) => {
    const parsed=new URL(url);
    if(!['https:','http:'].includes(parsed.protocol))throw new Error('请输入网页链接。');
    const keepVideo=keep==="default" || keep==null ? options.keepVideo : (keep===true || keep==="always" ? "always" : "never");
    if(!browserMode)return {items:[await importWeb(library,url,{keepVideo})],errors:[]};
    const key=Object.keys(platformPages).find(name=>name!=='podcast' && platformURL(name,url)) || 'podcast';
    const partition=profile(key);
    const lookup=createPlatformResolver(key,partition,{consent:true,parent:mainWindow(),dialog});
    const selected=await lookup(url);
    if(!selected)return null;
    return {items:[await importWeb(library,url,{keepVideo,selected,mediaFetch:(u,opts)=>partition.fetch(u,opts)})],errors:[]};
  });
  async function importFiles(files) {
    if (!Array.isArray(files) || files.length > 250)
      throw new Error("每次最多导入 250 个文件。");
    const items = [],
      errors = [];
    for (const file of files) {
      try {
        if (typeof file !== "string" || !path.isAbsolute(file))
          throw new Error("文件路径无效");
        items.push(
          await importMaterial(library, file, { keepVideo: options.keepVideo }),
        );
      } catch (e) {
        errors.push(path.basename(String(file)) + "：" + e.message);
      }
    }
    return { items, errors };
  }
  handle("workbench:drop", importFiles);
  handle("workbench:files", async () => {
    const pick = await dialog.showOpenDialog(mainWindow(), {
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "录音、视频和文本", extensions: mediaExtensions }],
    });
    return pick.canceled ? null : importFiles(pick.filePaths);
  });
  handle("workbench:exportAudio", async (id, format) => {
    if (!["wav", "m4a"].includes(format)) throw new Error("未知音频格式。");
    const item = await library.get(id);
    const save = await dialog.showSaveDialog(mainWindow(), {
      defaultPath:
        (item.title || String(id))
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
          .slice(0, 100) +
        "." +
        format,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (save.canceled) return false;
    await exportConverted(library, id, save.filePath, format);
    return true;
  });
  handle("workbench:source", async (id, action, clipID) => {
    const item = await library.get(id);
    if (action === "copyTranscript" || action === "copySource") {
      const text = action === "copyTranscript" ? item.transcript : item.source;
      if (typeof text !== "string" || !text.trim()) throw new Error("没有可拷贝的文字。");
      clipboard.writeText(text);
      return true;
    }
    if (action === "playClip" || action === "exportClip") {
      const clip=item.videos?.find(v=>v.id===clipID);
      if(!clip || typeof clip.file!=="string" || !clip.file.startsWith(id+"-") || path.basename(clip.file)!==clip.file || !/\.mp4$/i.test(clip.file))throw new Error("成片文件名无效。");
      const file=path.join(await library.root(),clip.file);
      if(!(await fs.lstat(file)).isFile())throw new Error("成片不在资料库内。");
      if(action==="playClip"){const error=await shell.openPath(file);if(error)throw new Error(error);return true;}
      const output=await dialog.showSaveDialog(mainWindow(),{defaultPath:clip.file,filters:[{name:"MP4",extensions:["mp4"]}]});
      if(output.canceled)return false;
      if(path.resolve(output.filePath)===file)return true;
      const destination=await fs.realpath(path.dirname(output.filePath)),root=await library.root();
      if(destination===root||destination.startsWith(root+path.sep))throw new Error("请选择资料库以外的目录。");
      await fs.copyFile(file,output.filePath);return true;
    }
    if (action === "source") {
      const link = new URL(item.source);
      if (!["http:", "https:"].includes(link.protocol))
        throw new Error("来源网址无效。");
      return shell.openExternal(link.href);
    }
    if (action === "reveal")
      return shell.showItemInFolder(await library.audioPath(id));
    if (action === "fetchVideo") return fetchMaterialVideo(library,id);
    const video = path.join(await library.root(), item.id + ".video.mp4");
    if (!(await fs.lstat(video)).isFile())
      throw new Error("这条资料没有保留画面。");
    if (action === "video") return shell.openPath(video);
    if (action === "removeVideo") {
      return library.mutate(async (rows) => {
        const current = rows.find((r) => r.id === id);
        if (!current) throw new Error("资料已移走。");
        await fs.rm(video);
        delete current.hasVideo;
        return true;
      });
    }
    throw new Error("未知的资料操作。");
  });
}
