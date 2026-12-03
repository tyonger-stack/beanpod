# 录音模块对照

对照原生 Mac 0.1.27 和 Windows x64 0.2.10 的「录音」页面。

| 功能 | Windows 0.2.10 | 原生 Mac 对照 |
| --- | --- | --- |
| 浏览与筛选 | 按录音日期分组，显示条数、时长、来源、场景图标、标签和重点数。搜索、星标、待办、重点、来源和场景均可筛选。 | [录音列表](../App/Views.swift) |
| 录音详情 | 对齐标题、场景和来源、标签、快捷操作，以及纪要、文字稿、改写三页的布局。标题失焦自动保存，继续播放当前录音。 | [详情与工具栏](../App/Views.swift) |
| 原文、润色和纠错 | 阅读态点击一句即可回听。修改时可分别编辑原文和已有润色。替换可作用于当前录音或整个资料库，可同时记入词库。关键词纠正后提供全库替换入口。 | [文字稿和词库](../App/Views.swift) |
| 逐句回听 | 上一句、下一句、单次重听、单句循环、循环次数、播放高亮和跟随滚动。支持空格、Alt 方向键、Alt R 和 Alt L。波形可点击或拖动定位，显示分句刻度和重点。 | [文字稿播放与波形](../App/Views.swift) |
| 说话人和译文 | 点击说话人可选人、新增、改名、取消标记。只改说话人时保留译文。翻译入口在文字稿页，可切换原文、双语、译文。 | [说话人与翻译](../App/Views.swift) |
| 纪要和改写 | 整理后尝试逐句润色并保存原文。改写成品支持 Markdown 样式、复制、送入视频任务和单篇删除。 | [整理和改写](../Shared/Pipeline.swift) |
| 窗口与外观 | 录音页支持浅色、深色。Windows 标题栏右上角使用系统最小化、最大化或还原、关闭按钮。 | [Windows 窗口](client/main.mjs) |

界面回归用独立资料库和真实 WAV 文件覆盖编辑、回听和保存。翻译流程用本机测试服务验证请求和回写。Windows 真机的系统字体、缩放和密盒设备需要在对应环境验收。

## 屏幕顶边和后台功能对照

对照版本为原生 Mac 0.1.20（`3b7c549`）和 Windows x64 Electron 0.2.8。

| 使用情形 | Windows 版行为和验证 | 对照源码 |
| --- | --- | --- |
| 在其他窗口上方开始录音 | 主显示器顶边中央默认显示黑色录音条，移入展开，不激活主窗口。未连设备也能用电脑录音，可勾选电脑声音。经过真实系统指针、模拟麦克风和写入 WAV 的端到端验证。 | [原生面板](../App/NotchPanel.swift) · [桌面浮窗](workbench/notch-panel.mjs) · [录音接线](client/notch-bridge.mjs) |
| 移出、固定、结束提示 | 移开约 320 毫秒收起。单击面板空白处固定，可从托盘或录音菜单隐藏、重新打开。录音时显示计时、暂停和结束；开始和结束提示约 2.7 秒后收回。菜单中的预览不会创建录音。Windows 在固定期间检测面板外的点击，这一步待原生桌面验证。 | [原生提示](../App/NotchShow.swift) · [面板状态与位置](workbench/notch-panel.mjs) |
| 从顶边导入分享链接 | 启用剪贴板识别后，面板展开时才取链接。可识别抖音、B 站、小红书、YouTube、TikTok、X、微博、Instagram 和播客等来源。导入走与首页相同的服务。Windows 显示导入状态；Mac 还可显示逐项下载百分比。特定网站是否能下载取决于其当前提供的媒体。 | [原生分享链接](../Sources/BeanKit/Links.swift) · [链接识别](link/index.mjs) · [导入](workbench/media.mjs) |
| 关闭主窗口后继续使用 | 关闭主窗口会将窗口隐藏，托盘和顶边继续工作。托盘有打开主窗口、录音控制和退出。麦克风或混合来源、面板显示偏好可跨重启恢复。 | [原生命令与菜单栏](../App/BeanPodApp.swift) · [窗口生命周期](client/main.mjs) · [托盘](workbench/desktop.mjs) |
| 跨应用语音输入 | 支持按住说话、松开转写，或按键切换。可试说五秒、显示听写浮层，按设置保存历史、回听和转换为录音。自动输入前检查前台窗口及剪贴板。Windows 默认 F8，可选 F9、F10 或组合键；原生 Mac 可单独绑定修饰键。 | [原生口述](../App/Dictation.swift) · [全局按键](workbench/key-release.mjs) · [音源与识别](client/dictation-ui.mjs) |
| 小米语音键、方向键和断连 | 授权设备可在系统开放已配对记录时免弹窗恢复。松开语音键暂停，Enter 结束保存，意外断开时收尾。方向键和回车可导航，编辑框和模态对话框保留自己的按键。专用返回报告限定小米设备；若 Windows/Chromium 保留该键盘报告，使用 Esc 返回。已跑协议和界面测试，实体遥控器待验。 | [原生遥控器返回](../App/XiaomiRemoteBackButton.swift) · [Windows 返回键](client/xiaomi-back.mjs) · [重连](xiaomi/session.mjs) |
| 密盒下载、本机删除与设备原件 | 从资料库删设备原件时，按当前设备序列号和设备文件 ID 匹配，刷新清单并要求确认。设备文件 ID 与本机录音 ID 可以不同。录后「不要这条」提供五秒撤销，移走本机副本，设备原件保留，有单独删除入口。原生 Mac 对能绑定到刚录完文件的记录可连原件一起清除。 | [原生留存](../Shared/KeepOrDiscard.swift) · [设备记录匹配](client/device-file-identity.mjs) · [设备控制](client/device-controller.mjs) |
| 回听、补标记与倍速 | 按菜单快捷键可前后跳 15 秒，上下重点从标记前两秒开始播放。回听添加或删除标记单独落盘，编辑中的正文仍保留草稿。重启恢复上次选择的倍速。已用实际音频元素和隔离资料库回归。 | [原生回听](../Shared/BeanStore.swift) · [回听界面](client/library-view.mjs) · [标记与倍速](workbench/playback.mjs) |
| 素材画面 | 对已有来源的素材，可重新下载最高 720p 画面，保留原记录 ID、音频及编辑内容。移除画面同样保留声音与纪要。已用本地 HTTP 视频源和 FFmpeg 验证。 | [原生画面管理](../App/VideoKeep.swift) · [视频下载](workbench/media.mjs) |
| 自动处理与后台清理 | 外语素材可在整理后自动翻译；MCP 新写入的项目进入处理队列。最近删除在启动及运行中定期清理七天前的内容。设备自动下载、飞书增量同步各受独立开关控制，飞书真实账号和设备传输需外部环境。 | [原生流水线](../Shared/Pipeline.swift) · [处理队列](client/workbench-ui.mjs) · [飞书同步](workbench/integrations.mjs) · [最近删除](trash/index.mjs) |

本机长文改写从录音详情的八个改写模板进入。材料按 UTF-8 字节预算分段，逐段摘录，再按原顺序合并。上下文超限会从原文减半预算重试，摘录触及输出上限时会用更紧凑的要求重试一次。详见 [Mac 改写实现](../Shared/Analyzer.swift) 和 [Electron 改写实现](rewrite/local-material.mjs)。

## 仍有区别的工作流

- **电脑声音。** 原生 Mac 系统采集可以排除应用自身。Windows 回环采集期间会暂停应用内播放器；通过别的应用播放的声音仍会被录到。见 [原生系统声音](../App/SystemAudio.swift) 和 [Electron 录音](client/recording.mjs)。
- **辅助窗口。** 设置是独立窗口，录音舞台与原生版一样覆盖在工作台上。连接 AI 助手、视频和诊断在原生版另开系统窗口，Electron 目前使用应用内对话框。见 [原生窗口声明](../App/BeanPodApp.swift)、[连接助手](client/workbench-ui.mjs) 和 [视频任务](client/integration-ui.mjs)。
- **显示与硬件。** 原生 Mac 会量取实体刘海的宽高，Windows 使用主显示器顶边。品牌标识和密盒图片取自 Mac 资源。Windows 系统字体、可携带的工具图标及半透明材质仍有渲染差异。D3200、GSC10、小米遥控器、系统回环、跨应用粘贴和显卡驱动的最终体验需原生 Windows 环境验证。

## 对照画面与实测记录

[设置五页并排](../.omo/evidence/settings-022/comparison.html) · [录音舞台与听写浮层](../.omo/evidence/capture-layout-022/comparison.html) · [顶边录音截图](../.omo/evidence/notch-panel/integrated-hover.png) · [悬停到保存的记录](../.omo/evidence/notch-panel/integrated-results.json) · [设备删除核验](../.omo/evidence/device-delete-022/report.md) · [回听核验](../.omo/evidence/playback-native/results.json)
