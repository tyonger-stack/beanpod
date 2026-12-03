#!/bin/bash
# usage: scripts/check-speaker-diarization.sh [证据目录]
#   把 App/SpeakerDiarization.swift 和 Tests/SpeakerDiarizationChecks.swift 单独编译起来跑，
#   检查说话人分离的输出解析（末段越界容忍 + 该拒绝的仍然拒绝）。
#   证据默认写 .omo/evidence/speaker-diarization/，可以用第一个参数换目录。
set -euo pipefail
cd "$(dirname "$0")/.."
evidence_dir="${1:-.omo/evidence/speaker-diarization}"
mkdir -p "$evidence_dir"
xcrun swiftc -swift-version 6 -default-isolation MainActor \
  App/SpeakerDiarization.swift Tests/SpeakerDiarizationChecks.swift \
  -o "$evidence_dir/speaker-diarization-checks" 2>&1 | tee "$evidence_dir/compile.log"
printf '%s\n' 'PASS 已编译 App/SpeakerDiarization.swift 和检查程序' | tee -a "$evidence_dir/compile.log"
"$evidence_dir/speaker-diarization-checks" 2>&1 | tee "$evidence_dir/checks.log"
