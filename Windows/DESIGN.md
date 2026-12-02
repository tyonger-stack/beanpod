# Windows visual contract (original 0.1.x design reference)

For the implemented scope see [the current desktop guide](README.md).

## Reference and scope
The source of truth is `Shared/Theme.swift`, `App/Views.swift` (Sidebar, SidebarRecord, RecordingList and RecordingDetail), `App/DashboardView.swift`, and the viewed screenshots `01-notes-list-and-summary.jpg`, `00-overview-mibox-hero-partial.jpg`, `06-device-connect-mibox-card.jpg`, `07-settings-models.jpg`. Windows preserves its implemented recording, importing, editing, export, cloud and D3200 flows. Knowledge, projects, local AI and tagging are not presented as working features. Remote recording controls use explicit device ACK results as documented below.

## Tokens
Light warm50 #fcfbfa, warm100 #f4f2ef, warm200 #e8e4df, warm300 #d7d1cb, warm400 #b8b0a6, warm500 #968c81, warm600 #7a7066, warm700 #615850, warm800 #4e4740, warm900 #3d3732; surface #fff. Accent #f43f5e, deep rose #e11d48, pale rose #fda4af; device amber #d97706; ready green #6bb878. These are rounded sRGB conversions from Theme.swift. Radius panel 10px, card/input/button 8px, chip 6px. One neutral 1px border, restrained 0 1px 3px shadow. Selection uses rose wash and glyph/text, without decorative accent borders. Dark values follow Theme.swift via prefers-color-scheme.

## Typography and spacing
System sans stack uses Segoe UI on Windows and Apple system font on macOS; Chinese uses Microsoft YaHei/PingFang SC. Body 13px, metadata 11–12px, sidebar brand 14px semibold, list heading 18px bold, detail title 24px bold. Spacing scale 4, 6, 8, 12, 16, 20, 24, 32px. Paragraph line-height 1.7.

## Layout and scroll
Full desktop has a 220px sidebar, 320px recording list, and flexible detail. Sidebar brand sits above a 44px rose recording action, navigation and imports; device/settings entry controls anchor the bottom. List header owns search and genuine type filters; list scrolls independently. Detail scrolls independently; audio controls remain at the bottom of its editor. Settings and device disclosures remain at the top of the content shell for compatibility with existing workflows, with sidebar shortcuts opening and scrolling to them. Expanded panels scroll with main content; they do not steal focus or discard editor state. At narrower windows sidebar becomes 176px, list 260px; below 800px the layout stacks to preserve usable fields and actions rather than clipping.

## Components
Brand card uses the real MiBox asset at 40px and two text lines. No screenshot background, decorative waveform, fake hardware battery or invented model state. Sidebar action rows are semantic buttons. List rows use scene glyph tile, title, duration/type metadata and transcript preview; selected row has a rose tint and aria-pressed. Empty list has one quiet sentence; detail carries the main onboarding message. Editor title and metadata form a header; summary and sections use warm50 cards, rose section glyphs and bullets. Editable transcript remains available alongside generated summary. Device connection uses numbered instructions in a centered card; actual status and download rows are below it. Model settings use grouped service, transcription and organization fields with session-only disclosure.

## States and interaction
Preserve every original DOM action ID and secure textContent rendering for user data. Recording phases retain exact action labels; recording action updates its label and disabled state for each phase. Hover is neutral warm wash; pressed uses darker wash; selected has rose text/wash. Focus-visible uses an accent outline. Disabled is 50% opacity. Search and type filtering change only displayed records. Disclosure shortcuts do not configure a service or initiate Bluetooth. Motion is limited to 120ms color/opacity feedback and respects reduced motion. Original confirmation, dirty-edit, cloud cancellation, explicit-upload and Bluetooth chooser semantics stay intact.

## Accessibility
Native buttons, labelled inputs, details/summary and audio controls retain keyboard behavior. Search and list have accessible names. Status is live; decorative SVGs are aria-hidden. Text and focus must remain visible in light/dark themes. Narrow layouts wrap actions. Unsupported Mac features are absent rather than inert controls.

## Accepted differences and verification
Windows uses Chromium native audio controls, not Mac waveform playback. Device artwork is the shared MiBox PNG, served through an explicit app-protocol allowlist entry. Windows service configuration is session-only; the model panel must not imply installed local models. Tests run the real Electron binary on macOS with fake microphone / simulated BLE and local cloud fixtures; this does not prove Windows runtime or physical hardware. Capture empty, selected, device and settings states and compare geometry, palette and component placement to the references. Existing client, device, cloud and regression smoke scripts must pass with captured logs.

## Implemented navigation and detail views
Sidebar provides 总览 and 录音. Overview derives counts, latest five records and unfinished todos from the same library records; selecting a recent record or todo opens its source without bypassing dirty-state confirmation. 纪要 and 文字稿 are real segmented views of stored analysis and editable text. Switching views preserves the live draft; a missing summary shows a truthful empty state. No unsupported 改写 action is shown.

## Final layout refinement
Overview follows DashboardView's paired columns. Pending todos occupy the left column with circular status marks and an explicit source-record label; recent records occupy the right with an icon, title, real summary/text preview and duration/type metadata. Todo rows navigate to their record and do not claim to toggle completion. Detail metadata and save/export actions share the top toolbar; the title and summary/text segments share the following row. On narrower layouts actions and tabs wrap to separate rows. CSS spacing tokens --space-1 through --space-8 and typography tokens --text-xs through --text-title encode the documented scale for these components.

## Source-specific selection and device control
The caller requested the exact native selected-row treatment from Views.swift:1392–1396. Selected rows therefore use the white surface with a 2px rose outline, overriding the generic no-accent-border guidance above. Overview's desktop hero uses a 210px image and 44px heading, reducing them at narrow sizes.

Device recording controls are separate from microphone recording. They call startDeviceRecording, pauseDeviceRecording and stopDeviceRecording only after explicit user clicks on an already connected device. All controls disable while any device operation is pending. Visible recording state updates only from validated main-process acknowledgement results. Connect/disconnect state events reset it to unknown. Errors remain visible without inventing a state transition. Physical device validation is still outstanding.

## Persistent header and todo completion
Desktop list/detail scroll within the remaining viewport. Detail header is sticky at the top of its own pane while summary cards scroll underneath; audio retains its bottom dock. Expanded service/device disclosures retain the existing main scroll behavior. Recent overview cards use a single-line real summary, compact 12px padding and numeric duration/type metadata.

Overview todo circles and summary todo circles are real completion buttons. They invoke atomic toggleTodo(recordID,todoID), wait for persistence before changing display, and disable while pending. Source links are separate buttons. A dirty or saving editor blocks completion with a save-first message; successful completion updates analysis without resetting the live title/transcript. This supersedes the earlier navigation-only todo limitation.

Device notifications also update confirmed state through the validated `{type: 'recording', recordingState}` event from the main process. Only recording/paused/idle values are accepted, and updates require an active connection. A disconnect clears the state to unknown. Delayed command acknowledgements and unsolicited physical-button notifications are exercised in the source device-controls smoke test.
