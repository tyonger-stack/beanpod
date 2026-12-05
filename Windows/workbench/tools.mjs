import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const win = process.platform === "win32";
const moduleFile=fileURLToPath(import.meta.url);
const resource = moduleFile.split(path.sep).includes("app.asar") && process.resourcesPath
  ? process.resourcesPath : path.resolve(path.dirname(moduleFile),"..");
export async function findTool(name) {
  if (
    !["ffmpeg", "yt-dlp", "lark-cli", "claude", "codex", "openclaw", "node"].includes(
      name,
    )
  )
    throw new Error("未知工具");
  const dirs = [
    path.join(resource, "media-tools"),
    ...(process.env.PATH || "").split(path.delimiter),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(os.homedir(), ".local", "bin"),
  ];
  if (win && process.env.LOCALAPPDATA)
    dirs.push(
      path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"),
    );
  if (win && process.env.APPDATA) dirs.push(path.join(process.env.APPDATA,"npm"), path.join(process.env.APPDATA, "beanpod-windows", "tools"));
  if (process.env.BEANPOD_USER_DATA_DIR) dirs.push(path.join(process.env.BEANPOD_USER_DATA_DIR, "tools"));
  const packageName={claude:"@anthropic-ai/claude-code",codex:"@openai/codex",openclaw:"openclaw","lark-cli":"@larksuite/cli"}[name];
  if (name === "lark-cli")
    dirs.unshift(
      path.join(
        process.env.APPDATA || path.join(os.homedir(), ".npm-global"),
        win ? "npm" : "lib",
        "node_modules",
        "@larksuite",
        "cli",
        "bin",
      ),
    );
  for (const dir of dirs.filter((dir) => dir && path.isAbsolute(dir))) {
    const exe = path.join(dir, name + (win ? ".exe" : ""));
    try {
      await access(exe, constants.X_OK);
      return exe;
    } catch {}
    if(win && packageName){
      const root=path.join(dir,"node_modules",packageName);
      try{
        const manifest=JSON.parse(await readFile(path.join(root,"package.json"),"utf8"));
        const relative=typeof manifest.bin==="string"?manifest.bin:manifest.bin?.[name];
        if(!relative)continue;
        const cli=path.resolve(root,relative);
        if(!cli.startsWith(root+path.sep) || !/\.(?:c?js|mjs|exe)$/i.test(cli))continue;
        await access(cli,constants.R_OK);return cli;
      }catch{}
    }
  }
  throw new Error(
    "未找到 " + name + "。请先安装并将它加入 PATH，然后重新打开密盒助手。",
  );
}

export function runTool(
  executable,
  args,
  { cwd, timeout = 120000, signal, limit = 4 * 1024 * 1024, onStderr, priority } = {},
) {
  if (!path.isAbsolute(executable)) throw new Error("需要工具的完整路径。");
  const nodeEntry=win && /\.(?:mjs|c?js)$/i.test(executable);
  if(nodeEntry){args=[executable,...args];executable=process.execPath;}
  if (signal?.aborted) throw new Error("操作已取消。");
  const guard = path.join(resource, "media-tools", "beanpod-job.exe");
  return new Promise((resolve, reject) => {
    const child = spawn(
      win ? guard : executable,
      win ? [String(process.pid), executable, ...args] : args,
      {
        cwd,
        env:nodeEntry?{...process.env,ELECTRON_RUN_AS_NODE:"1"}:process.env,
        shell: false,
        windowsHide: true,
        detached: !win,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    // The job guard starts its child without a priority class, so Windows lets the child inherit a lowered guard priority.
    if (priority != null && child.pid) {
      try { os.setPriority(child.pid, priority); } catch {}
    }
    let stdout = [],
      stderr = [],
      length = 0,
      settled = false;
    const terminate = () => {
      try {
        if (win) child.kill();
        else if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (err) {
        terminate();
        child.stdout.destroy();
        child.stderr.destroy();
        reject(err);
      } else resolve(value);
    };
    const abort = () => finish(new Error("操作已取消。"));
    const timer = setTimeout(
      () => finish(new Error("外部工具执行超时。")),
      timeout,
    );
    signal?.addEventListener("abort", abort, { once: true });
    for (const [stream, output] of [
      [child.stdout, stdout],
      [child.stderr, stderr],
    ])
      stream.on("data", (chunk) => {
        length += chunk.length;
        if (length > limit) finish(new Error("外部工具输出过长。"));
        else {
          output.push(chunk);
          if (stream === child.stderr && onStderr) {
            try { onStderr(chunk.toString("utf8")); } catch (error) { finish(error); }
          }
        }
      });
    child.on("error", (err) => finish(err));
    child.on("close", (code) => {
      const message = Buffer.concat(stderr).toString("utf8").trim();
      if (code !== 0)
        finish(new Error((message || "工具执行失败").slice(-600)));
      else finish(null, Buffer.concat(stdout).toString("utf8"));
    });
  });
}
