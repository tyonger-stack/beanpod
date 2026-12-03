#!/bin/bash
set -euo pipefail
# Upstream arm64 release, https://github.com/ggml-org/llama.cpp/releases/tag/b12919
archive="$SRCROOT/ThirdParty/llama.cpp/llama-b12919-bin-macos-arm64.tar.gz"
expected=73687ab3e5030cde08ce557d118018913841cedefff9f077cc953372545e4d2c
[[ "$(shasum -a 256 "$archive" | cut -d ' ' -f 1)" == "$expected" ]] || { echo "Invalid llama.cpp b12919 release archive" >&2; exit 1; }
dest="$TARGET_BUILD_DIR/$CONTENTS_FOLDER_PATH/Helpers/llama-asr"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
tar -xzf "$archive" -C "$tmp"
source_dir="$tmp/llama-b12919"
licenses="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/ThirdPartyLicenses"
mkdir -p "$dest" "$licenses"
cp -p "$source_dir/LICENSE" "$licenses/llama.cpp.txt"
cp -p "$source_dir/llama-server" "$source_dir/libllama-server-impl.dylib" "$dest/"
for library in ggml ggml-base ggml-metal ggml-blas ggml-cpu ggml-rpc llama llama-common mtmd; do
    cp -Pp "$source_dir"/lib"$library".*.dylib "$dest/"
done
find "$dest" -type f \( -name '*.dylib' -o -name 'llama-server' \) -exec /usr/bin/codesign --force --sign "${EXPANDED_CODE_SIGN_IDENTITY:--}" {} \;

speaker_stage="$tmp/speaker-diarization"
speaker_helpers="$TARGET_BUILD_DIR/$CONTENTS_FOLDER_PATH/Helpers/speaker-diarization"
speaker_resources="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/speaker-diarization"
python3 "$SRCROOT/scripts/prepare-speaker-diarization.py" --platform macos-arm64 --destination "$speaker_stage"
/usr/bin/codesign --force --sign "${EXPANDED_CODE_SIGN_IDENTITY:--}" "$speaker_stage/lib/libonnxruntime.dylib"
/usr/bin/codesign --force --sign "${EXPANDED_CODE_SIGN_IDENTITY:--}" "$speaker_stage/bin/sherpa-onnx-offline-speaker-diarization"
if [[ -d "$speaker_helpers" ]]; then
    mv "$speaker_helpers" "$tmp/old-speaker-helpers"
fi
mkdir -p "$speaker_helpers" "$speaker_resources"
mv "$speaker_stage/bin" "$speaker_stage/lib" "$speaker_helpers/"
cp -Rp "$speaker_stage/camplus.onnx" "$speaker_stage/segmentation.onnx" "$speaker_stage/licenses" "$speaker_resources/"
