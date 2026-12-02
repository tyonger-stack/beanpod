import { mkdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
if (process.platform !== 'darwin') process.exit(0);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'local/apple-speech/main.swift');
const bundle = path.join(root, 'local-tools/darwin/BeanpodSpeech.app');
const contents = path.join(bundle, 'Contents');
const executable = path.join(contents, 'MacOS/BeanpodSpeech');
const info = path.join(contents, 'Info.plist');
try { if ((await stat(executable)).mtimeMs > Math.max((await stat(source)).mtimeMs, (await stat(fileURLToPath(import.meta.url))).mtimeMs)) process.exit(0); } catch {}
await mkdir(path.dirname(executable), { recursive: true });
await writeFile(info, `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.beanpod.speech</string><key>CFBundleName</key><string>Beanpod Speech</string><key>CFBundleExecutable</key><string>BeanpodSpeech</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>LSUIElement</key><true/><key>NSSpeechRecognitionUsageDescription</key><string>Beanpod uses Apple Speech for offline transcription only when you select the system speech model and transcribe audio.</string></dict></plist>`);
execFileSync('/usr/bin/xcrun', ['swiftc', '-swift-version', '5', '-O', source, '-o', executable, '-framework', 'Speech', '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', info], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', bundle], { stdio: 'inherit' });
console.log(`Built optional Apple Speech helper: ${bundle}`);
