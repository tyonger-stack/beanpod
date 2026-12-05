import { symbol } from "./symbols.mjs";
import { transcriptRunOf } from "./transcript-run.mjs";
import { installIntegrationUI } from "./integration-ui.mjs";
import { installDictationUI } from "./dictation-ui.mjs";
import { installDictationHistory } from "./dictation-history.mjs";

const ui = window.beanpodUI,
  api = window.beanpod,
  work = window.workbench;
const invoke = (action, ...args) => work.invoke(action, ...args);
const $ = (id) => document.getElementById(id);
const el = (tag, text) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
};
function button(label, fn, id) {
  const b = el("button", label);
  b.type = "button";
  if (id) b.id = id;
  b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      const active = document.querySelector("dialog[open] .wb-status");
      if (active) active.textContent = e.message;
      ui.status(e.message);
    } finally {
      b.disabled = false;
    }
  });
  return b;
}
function field(parent, name, node) {
  const label = el("label", name);
  label.append(node);
  parent.append(label);
  return node;
}
function dropdown(options) {
  const s = el("select");
  for (const [v, name] of options) {
    const opt = el("option", name);
    opt.value = v;
    s.append(opt);
  }
  return s;
}
function sheet(title) {
  const d = el("dialog");
  d.className = "wb-sheet";
  const head = el("header");
  head.append(
    el("h2", title),
    button("关闭", () => d.close()),
  );
  const body = el("div");
  body.className = "wb-body";
  const status = el("p");
  status.className = "wb-status";
  status.setAttribute("role", "status");
  d.append(head, body, status);
  document.body.append(d);
  d.onclose = () => d.remove();
  d.showModal();
  return { d, body, status };
}
function navButton(label, icon, callback, id) {
  const b = button(label, callback, id);
  const s = el("span");
  s.innerHTML = symbol(icon);
  s.setAttribute("aria-hidden", "true");
  b.prepend(s);
  return b;
}
const scenes = {
  meeting: "会议",
  interview: "访谈",
  sales: "销售",
  talk: "沟通",
  call: "电话",
  media: "自媒体",
  conference: "大会",
  lesson: "课程",
  memo: "灵感",
  other: "其他",
};
const time = (s) =>
  Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
function seek(seconds, options) {
  if (Number.isFinite(seconds)) return ui.playback.playAt(seconds, options);
}
const knowledge = el("section");
knowledge.id = "knowledge-page";
knowledge.className = "wb-page";
knowledge.hidden = true;
document.querySelector("main").append(knowledge);
const kTitle = el("h1", "问问你的录音");
const kHero = el("div"); kHero.className = "knowledge-hero";
const kPhoto = el("img"); kPhoto.src = "assets/MiBox.png"; kPhoto.alt = "";
const kCopy = el("div"); kCopy.append(kTitle, el("p", "聊过的事，都有迹可循"));
kHero.append(kPhoto, kCopy); knowledge.append(kHero);
const kSearch = el("input");
kSearch.type = "search";
kSearch.placeholder = "比如「上周和王总谈的价格是多少」";
kSearch.setAttribute("aria-label", "搜索或向录音提问");
kSearch.id = "knowledge-search";
const filters = el("div");
filters.className = "wb-bar";
const scene = dropdown([["", "全部场景"], ...Object.entries(scenes)]),
  days = dropdown([
    ["", "全部时间"],
    ["7", "近 7 天"],
    ["30", "近 30 天"],
    ["90", "近 90 天"],
  ]),
  person = dropdown([["", "全部人物"]]),
  topic = dropdown([["", "全部话题"]]);
filters.append(scene, days, person, topic);
const queryOptions = () => ({
  scene: scene.value,
  days: Number(days.value),
  person: person.value,
  topic: topic.value,
});
const answer = el("section"),
  results = el("section");
answer.className = "wb-answer";
answer.hidden = true;
results.className = "wb-results";
answer.dataset.noI18n = "";
results.dataset.noI18n = "";
let answerRevision = 0;
function resetAnswer() {
  ++answerRevision;
  answer.hidden = true;
  answer.replaceChildren();
}
function closeKnowledge() {
  resetAnswer();
  knowledge.hidden = true;
  kNav.classList.remove("nav-selected");
}
function resultLink(hit) {
  const b = button(
    (hit.title || "未命名") +
      (Number.isFinite(hit.time) ? "　" + time(hit.time) : ""),
    async () => {
      if (!ui.allowDiscard()) return;
      closeKnowledge();
      if (hit.dictation) {
        await openDictationHistory(hit.id);
        return;
      }
      await ui.select(hit.id, true);
      if (ui.state.selected?.id === hit.id) seek(hit.time);
    },
  );
  b.className = "wb-hit";
  b.append(el("small", hit.excerpt?.slice(0, 200) || ""));
  return b;
}
let searchSerial = 0;
async function search() {
  const serial = ++searchSerial;
  const hits = await invoke("find", kSearch.value, queryOptions());
  if (serial !== searchSerial || knowledge.hidden) return;
  results.replaceChildren(...hits.map(resultLink));
  if (!hits.length) results.append(el("p", "没有找到匹配的资料。"));
}
const ask = button(
  "向知识库提问",
  async () => {
    const question = kSearch.value.trim();
    if (!question) {
      kSearch.focus();
      return;
    }
    const revision = ++answerRevision;
    answer.hidden = false;
    answer.textContent = "正在查阅资料…";
    try {
      const reply = await invoke("ask", question, queryOptions());
      if (revision !== answerRevision) return;
      answer.replaceChildren(
        el("p", reply.answer),
        ...reply.citations.map(resultLink),
      );
    } catch (e) {
      if (revision === answerRevision) answer.textContent = e.message;
    }
  },
  "knowledge-ask",
);
const questionBox = el("div"); questionBox.className = "knowledge-question";
const sparkle = el("span", "✦"); sparkle.setAttribute("aria-hidden", "true");
ask.textContent = "↑"; ask.setAttribute("aria-label", "向知识库提问"); ask.title = "提问（回车）";
kSearch.addEventListener("keydown", event => { if(event.key === "Enter") { event.preventDefault(); ask.click(); } });
questionBox.append(sparkle, kSearch, ask);
knowledge.append(questionBox, filters, answer, results);
const kNav = navButton(
  "知识库",
  "doc.text",
  async () => {
    for (const [node, key, label] of [
      [person, "people", "全部人物"],
      [topic, "tags", "全部话题"],
    ]) {
      const value = node.value;
      node.replaceChildren(
        ...dropdown([
          ["", label],
          ...[...new Set(ui.state.items.flatMap((r) => r[key] || []))]
            .sort()
            .map((t) => [t, t]),
        ]).children,
      );
      node.value = value;
    }
    document.querySelector(".workspace").hidden = true;
    $("overview").hidden = true;
    $("trash-panel").hidden = true;
    knowledge.hidden = false;
    document
      .querySelectorAll(".sidebar-nav .nav-selected")
      .forEach((x) => x.classList.remove("nav-selected"));
    kNav.classList.add("nav-selected");
    kSearch.focus();
    ui.action(search);
  },
  "show-knowledge",
);
$("show-trash").before(kNav);
for (const node of [scene, days, person, topic])
  node.onchange = () => {resetAnswer();ui.action(search);};
let debounce;
kSearch.oninput = () => {
  resetAnswer();
  clearTimeout(debounce);
  debounce = setTimeout(() => ui.action(search), 100);
};
const otherPages=[document.querySelector(".workspace"),$("overview"),$("trash-panel")];
const routeObserver=new MutationObserver(()=>{
  if(!knowledge.hidden && otherPages.some(view=>!view.hidden))closeKnowledge();
});
for(const view of otherPages)routeObserver.observe(view,{attributes:true,attributeFilter:["hidden"]});
document.addEventListener("beanpod-selection", closeKnowledge);

const activeReading = new Set();
async function reading(kind, inline = false) {
  const id = ui.state.selected?.id;
  if (id == null || !await ui.saveRecordingEdits() || ui.state.selected?.id !== id) return;
  const request = `${id}:${kind}`;
  if (activeReading.has(request)) { ui.status("正在处理…"); return; }
  const defaults=await api.getAutomation();
  if(id!==ui.state.selected?.id)return;
  const { d, body, status } = sheet(
    kind === "translation" ? "逐句翻译" : "英语学习",
  );
  const output = el("section");
  output.className = "wb-reading";
  output.dataset.noI18n = "";
  const controls = el("div");
  controls.className = "wb-bar";
  const lang = el("input");
  lang.value = ui.state.selected.translation?.language || defaults.translationLanguage || "简体中文";
  const styles = dropdown(
    Object.entries({
      general: "通用",
      tech: "科技",
      fiction: "小说",
      academic: "学术",
      news: "新闻",
      forum: "社交论坛",
      spoken: "口播字幕",
      custom: "自定义",
    }),
  );
  const custom = el("input");
  custom.placeholder = "翻译要求";
  custom.value = defaults.translationPrompt || "";
  custom.hidden = true;
  styles.onchange = () => (custom.hidden = styles.value !== "custom");
  const style = ui.state.selected.translation?.style || defaults.translationStyle;
  styles.value = [...styles.options].find(option => option.value === style || option.text === style)?.value || "general";
  styles.onchange();
  function lineButton(row, t) {
    if (Number.isFinite(t))
      row.append(
        button("回听 " + time(t), () => {
          d.close();
          seek(t, { once: kind === "study" });
        }),
      );
  }
  let level;
  function render(record) {
    output.replaceChildren();
    if (kind === "translation" && Array.isArray(record.translation?.lines)) {
      const raw = record.segments?.length
        ? record.segments.map((s) => s.clean || s.text)
        : [record.transcript];
      if (record.translation.lines.length !== raw.length) return;
      output.append(el("h3", record.translation.language));
      record.translation.lines.forEach((v, i) => {
        const row = el("article");
        row.append(el("small", raw[i]), el("p", v));
        lineButton(row, record.segments?.[i]?.start);
        output.append(row);
      });
    }
    if (kind === "study" && record.study) {
      const s = record.study;
      output.append(
        el(
          "h3",
          [
            s.overall,
            s.note,
            s.wordsPerMinute ? s.wordsPerMinute + " 词/分钟" : "",
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      for (const [key, label] of [
        ["words", "重点词汇"],
        ["phrases", "短语搭配"],
        ["sentences", "难句解析"],
      ]) {
        output.append(el("h3", label));
        for (const item of Array.isArray(s[key]) ? s[key] : []) {
          if (!item || typeof item !== "object") continue;
          if (key === "words" && level.value && item.level !== level.value)
            continue;
          const row = el("article");
          row.append(
            el("strong", item.word || item.phrase || item.text),
            el(
              "p",
              [
                item.phonetic,
                item.pos,
                item.level,
                item.meaning || item.translation,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
            el(
              "small",
              [item.example, item.structure, item.points]
                .filter(Boolean)
                .join("\n"),
            ),
          );
          lineButton(row, item.time);
          output.append(row);
        }
      }
    }
  }
  if (kind === "translation") {
    field(controls, "目标语言", lang);
    field(controls, "翻译风格", styles);
    controls.append(custom);
  } else {
    level = dropdown([
      ["", "全部等级"],
      ...["A1", "A2", "B1", "B2", "C1", "C2"].map((v) => [v, v]),
    ]);
    field(controls, "词汇等级", level);
    level.onchange = async () => render(await api.get(id));
  }
  const generate = button(kind === "translation" ? "生成译文" : "生成学习笔记", async () => {
    if (activeReading.has(request)) return;
    const revision = ui.state.editRevision;
    activeReading.add(request);
    generate.disabled = true;
    status.textContent = "正在处理…";
    try {
      const item = await invoke("read", id, kind, {
        language: lang.value,
        style: styles.value,
        custom: custom.value,
      });
      if (ui.state.selected?.id === id && ui.state.editRevision === revision) ui.applySelectedUpdate(item);
      if (d.isConnected) {
        if (inline) d.close();
        else { render(item); status.textContent = "已保存。"; }
      }
      await ui.refresh();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      activeReading.delete(request);
      generate.disabled = false;
    }
  });
  controls.append(generate);
  body.append(controls, output);
  render(ui.state.selected);
}
ui.openRecordingTranslation = () => reading("translation", true);
const detail = document.querySelector("#detail-more");
detail.append(
  button("翻译", () => reading("translation"), "translate-record"),
  button("英语学习", () => reading("study"), "study-record"),
  button("AI 起标题", async () => {
    if (ui.state.dirty || ui.state.saving) throw new Error("请先保存文字稿。");
    const id = ui.state.selected.id;
    await invoke("read", id, "retitle", {});
    await ui.refresh(ui.state.selected?.id === id ? id : undefined);
  }, "retitle-record"),
);

async function afterImport(response, revision) {
  if (!response) return;
  const { items = [], errors = [] } = response;
  if (items.length) {
    const sameDraft = ui.state.editRevision === revision && !ui.state.saving;
    if(sameDraft)ui.state.dirty=false;
    await ui.refresh(sameDraft ? items[0].id : undefined);
    for (const item of items) acceptImported(item);
  }
  ui.status(
    [items.length ? "已导入 " + items.length + " 条资料。" : "", ...errors]
      .filter(Boolean)
      .join(" "),
  );
}
const add = button(
  "导入文件…",
  async () => {
    if (!ui.allowDiscard()) return;
    const revision=ui.state.editRevision;
    await afterImport(await invoke("files"),revision);
  },
  "import-files",
);
add.className = "sidebar-action";
$("import-audio").before(add);
$("import-audio").hidden = true;
$("import-note").hidden = true;
$("overview-import").onclick = () => add.click();
function linkSheet(initial = "") {
  const { d, body, status } = sheet("从链接导入");
  const input = el("input");
  input.type = "url";
  input.value = initial;
  input.placeholder = "粘贴音频、视频或播客链接";
  field(body, "链接", input);
  const video = dropdown([["default","按设置保留视频"],["always","保留视频"],["never","仅保留音频"]]);
  const authenticated=el("input");authenticated.type="checkbox";
  field(body,"在已登录的网页中选择媒体",authenticated);
  const help=el("small","打开网页后，播放媒体并从右键菜单选择导入。视频号可由你在腾讯元宝中打开预览。");help.hidden=true;body.append(help);authenticated.onchange=()=>help.hidden=!authenticated.checked;
  field(body, "视频画面", video);
  const account = dropdown([
    ["bilibili", "哔哩哔哩"],
    ["youtube", "YouTube"],
    ["douyin", "抖音"],
    ["red", "小红书"],
    ["channels", "视频号"],
  ]);
  const logins = el("div");
  logins.className = "wb-bar";
  logins.append(
    account,
    button("平台登录", () => invoke("login", account.value)),
    button("退出平台账号", async () => {
      if (window.confirm("清除这个平台在密盒助手中的登录状态？"))
        await invoke("loginClear", account.value);
    }),
  );
  body.append(logins);
  body.append(
    button("导入", async () => {
      if (!ui.allowDiscard()) return;
      status.textContent = "正在下载并导入…";
      const revision=ui.state.editRevision;
      const r = await invoke("link", input.value, video.value,authenticated.checked);
      await afterImport(r,revision);
      d.close();
    }),
  );
  input.focus();
}
const link = button("从链接导入…", () => linkSheet(), "import-link");
link.className = "sidebar-action";
add.after(link);
document.addEventListener("dragover", (e) => {
  if (e.dataTransfer.types.includes("Files")) e.preventDefault();
});
document.addEventListener("drop", (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  const revision=ui.state.editRevision;
  if (ui.allowDiscard())
    ui.action(async () =>
      afterImport(await work.importDropped([...e.dataTransfer.files]),revision),
    );
});
const pending = new Set();
const explicit = new Set();
const failures = new Map();
let active;
function snapshot() {
  return {active:active ? {...active} : null, pending:[...pending], failed:[...failures].map(([id,message])=>({id,message}))};
}
function notifyQueue() {
  document.dispatchEvent(new CustomEvent("beanpod-processing-state",{detail:snapshot()}));
}
function enqueue(id) {
  if(!Number.isInteger(id)) throw new Error("无效的资料编号。");
  if(id===activeId)return;
  explicit.add(id);
  failures.delete(id);
  queue(id);
}
window.beanpodProcessing = Object.freeze({snapshot,enqueue,retry:enqueue});
const received = new Set();
async function readInbox() {
  const next=(await invoke("inbox")).filter(id=>!received.has(id));
  if(!next.length)return;
  await ui.refresh();
  for (const id of next) {
    received.add(id);
    acceptImported(ui.state.items.find(item => item.id === id) || { id });
  }
}
let running = false,
  activeId;
function queue(id) {
  if (Number.isInteger(id) && id !== activeId) {
    pending.add(id);
    notifyQueue();
    void drain();
  }
}
async function drain() {
  if (running) return;
  running = true;
  try {
    while (pending.size) {
      const [id] = pending;
      if(ui.state.cloudBusy){setTimeout(drain,350);break;}
      pending.delete(id);
      activeId = id;
      active = {id,phase:"preparing",startedAt:Date.now()};
      notifyQueue();
      const prefs = await api.getAutomation();
      const manual = explicit.delete(id);
      if (!manual && !prefs.autoProcess) {
        if(received.delete(id))await invoke("inbox",id);
        continue;
      }
      if (ui.state.selected?.id === id && (ui.state.saving || ui.state.dirty)) {
        const editing = await api.get(id).catch(() => null);
        if (transcriptRunOf(editing) !== "open") {
          failures.set(id,"资料正在编辑，保存后可以重试。");
          ui.status("资料正在编辑，可在保存后点转写或整理。");
        }
        continue;
      }
      ui.state.cloudBusy=true;
      try {
        const record = await api.get(id);
        if(!record.transcript?.trim() && !record.audioAvailable)throw new Error("资料缺少可读取的音频或文字稿。");
        const run = transcriptRunOf(record);
        const tasks = [];
        let closed = false;
        if ((!record.transcript?.trim() || run) && record.audioAvailable)
          tasks.push("transcribe");
        for (const task of tasks) {
          active.phase=task;
          notifyQueue();
          if (task === "transcribe") { ui.state.transcribingId = id; document.dispatchEvent(new CustomEvent("beanpod-transcript-mark")); }
          ui.status("正在转写…");
          const token = await api.runCloud(id, task, run ? { resume: true } : undefined);
          if (token == null) { closed = true; break; }
          if (
            ui.state.selected?.id === id &&
            (ui.state.saving || ui.state.dirty)
          ) {
            await api.cancelCloud();
            throw new Error("正文正在编辑，已保留草稿。");
          }
          await api.applyCloud(token);
        }
        if (closed) break;
        const latest = tasks.length ? await api.get(id) : record;
        if ((latest.transcript || "").trim().length >= 8 && !transcriptRunOf(latest) && !(latest.summary || "").trim()) {
          active.phase = "analyze";
          notifyQueue();
          ui.status("正在自动整理…");
          const token = await api.runCloud(id, "analyze");
          if (token == null) break;
          if (ui.state.selected?.id === id && (ui.state.saving || ui.state.dirty)) {
            await api.cancelCloud();
            throw new Error("正文正在编辑，已保留草稿。");
          }
          await api.applyCloud(token);
          tasks.push("analyze");
        }
        const translated = record.source && prefs.autoTranslate && await invoke("read", id, "autoTranslate");
        if (tasks.length || translated) {
          await ui.refresh(ui.state.selected?.id === id ? id : undefined);
          ui.status("自动处理完成。");
        }
        if(received.delete(id))await invoke("inbox",id);
      } catch (e) {
        failures.set(id,e.message);
        ui.status("自动处理未完成。" + e.message);
      } finally {
        ui.state.cloudBusy=false;
        $("transcribe").disabled=!ui.state.selected?.audioAvailable;
        $("analyze").disabled=$("rewrite-run").disabled=false;
      }
    }
  } catch (e) {
    if(activeId!=null)failures.set(activeId,e.message);
    ui.status(e.message);
  } finally {
    running = false;
    activeId = undefined;
    active = null;
    notifyQueue();
  }
}
function acceptImported(detail) {
  const id = detail?.id;
  if (detail?.summarize === true || detail?.process === true || detail?.textOnly === false || detail?.audioAvailable === true) explicit.add(id);
  queue(id);
}
document.addEventListener("beanpod-imported", (e) => acceptImported(e.detail));
const mediaButton = button("音频与来源", () => {
  const record = ui.state.selected;
  if (!record) return;
  const { body, status, d } = sheet("音频与来源");
  if (record.audioAvailable) {
    const fmt = dropdown([
      ["wav", "WAV"],
      ["m4a", "M4A"],
    ]);
    field(body, "导出格式", fmt);
    body.append(
      button("导出音频…", async () => {
        if (await invoke("exportAudio", record.id, fmt.value))
          status.textContent = "音频已导出。";
      }),
      button("显示音频文件", () => invoke("source", record.id, "reveal")),
    );
  }
  if (record.source)
    body.append(
      button("打开原始链接", () => invoke("source", record.id, "source")),
    );
  for(const clip of Array.isArray(record.videos)?record.videos:[]){
    if(!clip?.file)continue;
    const row=el("article");
    row.append(el("h3",clip.summary || "成片"),button("播放成片",()=>invoke("source",record.id,"playClip",clip.id)),button("导出成片…",()=>invoke("source",record.id,"exportClip",clip.id)));
    body.append(row);
  }
  if(record.source && !record.hasVideo){
    const fetchVideo=button("下载画面（最高 720p）",async()=>{
      fetchVideo.disabled=true;status.textContent="正在下载画面…";
      try{await invoke("source",record.id,"fetchVideo");d.close();await ui.refresh(record.id);}
      catch(error){status.textContent=error.message;}
      finally{fetchVideo.disabled=false;}
    });
    body.append(fetchVideo);
  }
  if (record.hasVideo)
    body.append(
      button("播放原始画面", () => invoke("source", record.id, "video")),
      button("删除保留的画面", async () => {
        if (window.confirm("删除画面并保留音频和纪要？")) {
          await invoke("source", record.id, "removeVideo");
          d.close();
          await ui.refresh(record.id);
        }
      }),
    );
}, "source-video");
detail.append(mediaButton);
function connections() {
  const { body, status } = sheet("连接 AI 助手");
  const controls = el("div");
  controls.className = "wb-bar";
  const client = dropdown(
    [
      "Claude Desktop",
      "Claude Code",
      "Codex",
      "OpenClaw",
      "TeleAgent",
      "Grok Bot",
    ].map((v) => [v, v]),
  );
  controls.append(client);
  for (const [action, name] of [
    ["status", "检测"],
    ["connect", "连接"],
    ["test", "测试"],
    ["disconnect", "断开"],
  ]) {
    controls.append(
      button(name, async () => {
        if (
          action === "disconnect" &&
          !window.confirm("断开这个助手与密盒助手的连接？")
        )
          return;
        status.textContent = await invoke("connect", client.value, action);
      }),
    );
  }
  const http = el("input");
  http.type = "checkbox";
  field(body, "启动本地 MCP 服务，重启后保持此选择", http);
  http.onchange = async () => {
    try {
      const state = await invoke("http", http.checked);
      http.checked = state.running;
      status.textContent = state.url;
    } catch (e) {
      http.checked = !http.checked;
      status.textContent = e.message;
    }
  };
  invoke("http")
    .then((s) => {
      http.checked = s.running;
      status.textContent = s.url;
    })
    .catch((e) => (status.textContent = e.message));
  body.append(controls);
}
async function optionsSheet() {
  const options = await invoke("prefs");
  const { body, status } = sheet("资料与连接");
  for (const [key, name] of [
    ["watchClipboard", "返回应用时识别剪贴板中的链接"],
  ]) {
    const check = el("input");
    check.type = "checkbox";
    check.checked = options[key];
    field(body, name, check);
    check.onchange = async () => {
      try {
        await invoke("prefs", key, check.checked);
      } catch (e) {
        check.checked = !check.checked;
        status.textContent = e.message;
      }
    };
  }
  const retain = dropdown([
    ["short", "保留 5 分钟以内的画面"],
    ["always", "都保留"],
    ["never", "都不保留"],
  ]);
  retain.value = options.keepVideo;
  field(body, "视频画面", retain);
  retain.onchange = () =>
    invoke("prefs", "keepVideo", retain.value).catch(
      (e) => (status.textContent = e.message),
    );
  body.append(
    button("导出原版 Mac 资料库…",async()=>{const folder=await invoke("migrate");if(folder)status.textContent="资料库已导出到 "+folder;}),
    button("连接 AI 助手…", connections),
    button("上手引导…", () => welcome(false)),
  );
}
let welcomeOpen = false;
function welcome(first) {
  if (welcomeOpen) return;
  welcomeOpen = true;
  const { body, d, status } = sheet("上手引导");
  const steps = [
    ["欢迎使用密盒助手", "你可以使用录音设备，也可以直接用这台电脑录音。"],
    ["录音设备", "连接密盒、得到录音卡或小米遥控器。"],
    ["语音转写", "选择本机识别或配置转写服务。"],
    ["整理纪要", "选择整理模型，并设置是否自动整理录音。"],
    [
      "系统权限",
      "首次录音时，系统会请求麦克风权限。系统声音录制还需要屏幕录制或系统声音访问权限。",
    ],
    ["开始使用", "可以录下第一段话，或导入已有的音频、视频和笔记。"],
  ];
  let index = 0;
  const draw = () => {
    const [title, copy] = steps[index];
    body.replaceChildren(el("h3", title), el("p", copy));
    if (index === 1)
      body.append(
        button("查看设备", () => {
          d.close();
          $("show-device").click();
        }),
      );
    if (index === 2 || index === 3)
      body.append(button("打开模型设置", () => api.openSettings("models")));
    const actions = el("div");
    actions.className = "wb-bar";
    if (index > 0)
      actions.append(
        button("上一步", () => {
          index--;
          draw();
        }),
      );
    actions.append(
      button(index === steps.length - 1 ? "开始使用" : "下一步", async () => {
        if (index === steps.length - 1) d.close();
        else {
          index++;
          draw();
        }
      }),
      button("跳过引导", () => d.close()),
    );
    body.append(actions);
    status.textContent = index + 1 + " / " + steps.length;
  };
  d.addEventListener("close", () => {
    welcomeOpen = false;
    if (first)
      void invoke("prefs", "welcome", true).catch((e) => ui.status(e.message));
  });
  draw();
}
const preferencesButton = button(
  "资料与连接…",
  optionsSheet,
  "workbench-options",
);
preferencesButton.className = "sidebar-action";
$("new-note").after(preferencesButton);
let lastLink = "";
window.addEventListener("focus", async () => {
  try {
    const input = await invoke("clipboard");
    if (
      !document.querySelector("dialog[open]") &&
      input !== lastLink &&
      /^https?:\/\/\S+$/i.test(input)
    ) {
      lastLink = input;
      linkSheet(input);
    }
  } catch (e) {
    ui.status(e.message);
  }
});
work.onShortcut((event) => {
  if(event?.type==="inbox"){void readInbox().catch(e=>ui.status(e.message));return;}
  if (event?.type === "workbench") {
    if (event.action === "connect") connections();
    else if (event.action === "sources") void optionsSheet();
    else if (event.action === "login") linkSheet();
    else if (event.action === "welcome") welcome(false);
    else if (event.action === "video")
      document.querySelector("#video-jobs")?.click();
  }
});
installIntegrationUI(ui, work);
installDictationUI(ui, work, api);
const openDictationHistory = installDictationHistory(ui, work);
void readInbox().catch(e=>ui.status(e.message));
async function resumeOpenTranscripts() {
  const items = await api.list();
  for (const item of items) {
    if (transcriptRunOf(item) !== "open" || !item.audioAvailable || item.textOnly) continue;
    if (ui.state.selected?.id === item.id && (ui.state.dirty || ui.state.saving)) continue;
    queue(item.id);
  }
}
void resumeOpenTranscripts().catch(e=>ui.status(e.message));
Promise.all([invoke("prefs"), api.list()])
  .then(([options, items]) => {
    if (
      api.platform !== "win32" &&
      !options.welcome &&
      !items.length &&
      !document.querySelector("dialog[open]")
    )
      welcome(true);
  })
  .catch((e) => ui.status(e.message));
export async function importDashboardLink(url) {
  if (!ui.allowDiscard()) return;
  const revision=ui.state.editRevision;
  await afterImport(await invoke("link",url,"default",false),revision);
}
export { button, el, sheet, field, dropdown, linkSheet };
