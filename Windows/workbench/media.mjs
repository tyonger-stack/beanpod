import path from "node:path";
import os from "node:os";
import { promises as fs, constants, createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { findTool, runTool } from "./tools.mjs";
import { validateLink as publicLink } from "../link/index.mjs";

const audio = [
  "wav",
  "mp3",
  "m4a",
  "aac",
  "ogg",
  "oga",
  "opus",
  "flac",
  "webm",
  "aif",
  "aiff",
  "wma",
];
const video = ["mp4", "m4v", "mov", "mkv", "avi", "wmv", "mpeg", "mpg"];
const text = ["md", "txt", "srt", "vtt"];
export const mediaExtensions = [...audio, ...video, ...text];
const maxBytes = 1024 ** 3;
const extension = (filename) => path.extname(filename).toLowerCase().slice(1);
const xml = (s) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'");
async function temporary(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "beanpod-material-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
function subtitleText(raw) {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/<[^>]*>/g, "").trim());
  return lines
    .filter(
      (s, i) =>
        s &&
        s !== "WEBVTT" &&
        !/^\d+$|-->|^(?:NOTE|Kind:|Language:)/.test(s) &&
        s !== lines[i - 1],
    )
    .join("\n");
}
export async function wavDuration(file) {
  const handle = await fs.open(file, "r");
  try {
    const buf = Buffer.alloc(65536);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    let rate = 0;
    for (let at = 12; at + 8 <= bytesRead;) {
      const name = buf.toString("ascii", at, at + 4),
        size = buf.readUInt32LE(at + 4);
      if (name === "fmt " && size >= 16 && at + 24 <= bytesRead)
        rate = buf.readUInt32LE(at + 16);
      if (name === "data" && rate) return size / rate;
      at += 8 + size + (size % 2);
    }
    return 0;
  } finally {
    await handle.close();
  }
}
export async function convertAudio(input, output, format, options = {}) {
  if (!["wav", "m4a"].includes(format)) throw new Error("未知音频格式");
  const tool = await findTool("ffmpeg");
  const args = [
    "-nostdin",
    "-v",
    "error",
    "-protocol_whitelist",
    "file,pipe",
    "-i",
    input,
    "-map",
    "0:a:0",
    "-vn",
    "-map_metadata",
    "-1",
    "-c:a",
    format === "wav" ? "pcm_s16le" : "aac",
  ];
  if (format === "m4a") args.push("-b:a", "160k");
  await runTool(tool, [...args, "-n", output], { timeout: 900000, ...options });
  return output;
}
export async function importMaterial(
  library,
  filename,
  { title, origin = "导入", source, keepVideo = false, subtitle } = {},
) {
  const ext = extension(filename),
    name = title || path.basename(filename, path.extname(filename));
  if (!mediaExtensions.includes(ext)) throw new Error("不支持这种文件格式。");
  const info = await fs.lstat(filename);
  if (!info.isFile() || info.size > maxBytes)
    throw new Error("请选择 1 GiB 以内的普通文件。");
  if (text.includes(ext)) {
    if (info.size > 8 * 1024 * 1024) throw new Error("文本文件超过 8 MiB。");
    const raw = await fs.readFile(filename, "utf8");
    return library.importNote(
      ["srt", "vtt"].includes(ext) ? subtitleText(raw) : raw,
      { title: name },
    );
  }
  return temporary(async (dir) => {
    const wav = await convertAudio(
      filename,
      path.join(dir, "audio.wav"),
      "wav",
    );
    const duration = await wavDuration(wav);
    const retain =
      keepVideo === true ||
      keepVideo === "always" ||
      (keepVideo === "short" && duration <= 300);
    const retained =
      retain && video.includes(ext) ? path.join(dir, "video.mp4") : null;
    if (retained)
      await runTool(
        await findTool("ffmpeg"),
        [
          "-nostdin",
          "-v",
          "error",
          "-protocol_whitelist",
          "file,pipe",
          "-i",
          filename,
          "-map",
          "0:v:0",
          "-map",
          "0:a:0?",
          "-c",
          "copy",
          "-n",
          retained,
        ],
        { timeout: 900000 },
      );
    const item = await library.importAudio(wav, {
      title: name,
      origin,
      duration,
    });
    if (!source && !retained && !subtitle) return item;
    return library.mutate(async (rows, root) => {
      const current = rows.find((row) => row.id === item.id);
      if (!current) throw new Error("资料已移走。");
      if (retained) {
        await fs.copyFile(
          retained,
          path.join(root, item.id + ".video.mp4"),
          constants.COPYFILE_EXCL,
        );
        current.hasVideo = true;
      }
      if (source) current.source = source;
      if (subtitle) {
        current.transcript = subtitle;
        current.transcribedBy = "原始字幕";
      }
      return current;
    });
  });
}

async function fetchWeb(url, { headers = {}, signal,request=fetch } = {}) {
  let href = publicLink(url);
  for (let i = 0; i < 6; i++) {
    const res = await request(href, { redirect: "manual", signal, headers });
    if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
      await res.body?.cancel();
      href = publicLink(new URL(res.headers.get("location"), href).href);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error("下载服务返回 HTTP " + res.status);
    }
    return res;
  }
  throw new Error("链接重定向过多。");
}
async function boundedFile(response, out, limit) {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error("下载超过大小上限。");
  }
  let size = 0;
  await pipeline(
    response.body,
    new Transform({
      transform(chunk, _, next) {
        size += chunk.length;
        next(size > limit ? new Error("下载超过大小上限。") : null, chunk);
      },
    }),
    createWriteStream(out, { flags: "wx" }),
  );
}
const mimeExtension = {
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/flac": "flac",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "video/webm": "webm",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};
async function downloadWebMaterial(
  value,
  { keepVideo = false, selected, mediaFetch } = {},
  consume,
) {
  const source = publicLink(value),
    url = new URL(source),
    signal = AbortSignal.timeout(900000);
  return temporary(async (dir) => {
    if(selected){
      if(![...audio,...video].includes(selected.ext))throw new Error("这个网页未提供可读取的媒体格式。");
      const response=await fetchWeb(selected.url,{signal,headers:selected.headers,request:mediaFetch});
      const file=path.join(dir,"media."+selected.ext);
      await boundedFile(response,file,maxBytes);
      return consume(file,{title:selected.title,origin:url.hostname,source,keepVideo});
    }
    let response = await fetchWeb(source, { signal }).catch(() => null);
    let mime = response?.headers.get("content-type")?.split(";")[0] || "";
    let ext =
      mimeExtension[mime] ||
      (mime === "application/octet-stream" && extension(url.pathname));
    let title = decodeURIComponent(
      url.pathname.split("/").pop() || url.hostname,
    ).replace(/\.[a-z0-9]{2,5}$/i, "");
    let subtitle;
    if (!ext && response && /rss|atom|xml/.test(mime)) {
      const feed = path.join(dir, "feed.xml");
      await boundedFile(response, feed, 4 * 1024 ** 2);
      response = null;
      const raw = await fs.readFile(feed, "utf8"),
        entry = raw.match(/<item[\s>][\s\S]*?<\/item>/i)?.[0] || raw;
      const media = entry.match(
        /<enclosure\b[^>]*\burl=["']([^"']+)["']/i,
      )?.[1];
      if (media) {
        response = await fetchWeb(new URL(xml(media), url).href, { signal });
        ext =
          mimeExtension[response.headers.get("content-type")?.split(";")[0]] ||
          extension(new URL(xml(media), url).pathname);
        title = xml(
          (entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || title).replace(
            /<!\[CDATA\[|\]\]>/g,
            "",
          ),
        );
      }
    }
    if (!ext || ![...audio, ...video].includes(ext)) {
      await response?.body?.cancel();
      response = null;
      const extractor = await findTool("yt-dlp");
      const opts = [
        "--ignore-config",
        "--no-plugin-dirs",
        "--no-playlist",
        "--no-warnings",
        "--skip-download",
        "--dump-single-json",
        "--socket-timeout",
        "15",
        "--extractor-retries",
        "1",
        "-f",
        keepVideo === true || keepVideo === "always" || keepVideo === "short"
          ? "best[protocol=https]/best[protocol=http]"
          : "bestaudio[protocol=https]/best[protocol=https]/bestaudio[protocol=http]/best[protocol=http]",
      ];
      const meta = JSON.parse(
        await runTool(extractor, [...opts, "--", source], {
          cwd: dir,
          signal,
          limit: 16 * 1024 ** 2,
        }),
      );
      if (!["http", "https"].includes(meta.protocol) || !meta.url)
        throw new Error("这个平台没有可直接下载的音视频流。");
      const headers = {};
      for (const [key, v] of Object.entries(meta.http_headers || {}))
        if (
          ["user-agent", "referer", "origin"].includes(key.toLowerCase()) &&
          typeof v === "string"
        )
          headers[key] = v;
      response = await fetchWeb(meta.url, { headers, signal });
      ext = meta.ext;
      title = meta.title || title;
      const groups = meta.subtitles || {};
      const track = (
        groups["zh-Hans"] ||
        groups.zh ||
        groups.en ||
        Object.values(groups)[0] ||
        []
      ).find((t) => t.ext === "vtt" && t.url);
      if (track) {
        try {
          const sub = await fetchWeb(track.url, { signal });
          const out = path.join(dir, "sub.vtt");
          await boundedFile(sub, out, 4 * 1024 ** 2);
          subtitle = subtitleText(await fs.readFile(out, "utf8"));
        } catch {}
      }
    }
    if (!response || ![...audio, ...video].includes(ext)) {
      await response?.body?.cancel();
      throw new Error("链接未提供支持的音视频。");
    }
    const file = path.join(dir, "media." + ext);
    await boundedFile(response, file, maxBytes);
    return consume(file, {
      title,
      origin: url.hostname,
      source,
      keepVideo,
      subtitle,
    });
  });
}

export function importWeb(library,value,options={}) {
  return downloadWebMaterial(value,options,(file,metadata)=>importMaterial(library,file,metadata));
}

export async function fetchMaterialVideo(library,id) {
  const item=await library.get(id);
  if(!item.source)throw new Error('这条资料没有视频来源。');
  return downloadWebMaterial(item.source,{keepVideo:true},async file=>{
    const out=path.join(path.dirname(file),'retained.mp4');
    await runTool(await findTool('ffmpeg'),['-nostdin','-v','error','-protocol_whitelist','file,pipe','-i',file,'-map','0:v:0','-map','0:a:0?','-vf',"scale=-2:'min(720,ih)'",'-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-n',out],{timeout:900000});
    return library.mutate(async(rows,root)=>{
      const current=rows.find(row=>row.id===id);
      if(!current || current.source!==item.source)throw new Error('素材已移动或来源已更改。');
      const final=path.join(root,id+'.video.mp4');
      // Publish a complete file under the library lock. A retry can adopt it
      // if writing the library index failed after the transfer.
      const existing=await fs.lstat(final).catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(existing && (!existing.isFile() || !existing.size))throw new Error('已有画面文件无效。');
      if(!existing){
        const staging=path.join(root,'.video-'+crypto.randomUUID()+'.tmp');
        try{await fs.copyFile(out,staging,constants.COPYFILE_EXCL);await fs.rename(staging,final);}
        finally{await fs.rm(staging,{force:true});}
      }
      current.hasVideo=true;return current;
    });
  });
}

export async function exportConverted(library, id, destination, format) {
  const source = await library.audioPath(id);
  const temporary = path.join(
    path.dirname(destination),
    ".beanpod-export-" + crypto.randomUUID() + "." + format,
  );
  try {
    await convertAudio(source, temporary, format);
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
