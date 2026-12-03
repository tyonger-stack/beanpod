"""Prepare the pinned offline speaker diarizer for a desktop build."""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
from urllib.request import Request, urlopen
from zipfile import ZipFile


SHERPA = "k2-fsa/sherpa-onnx"
VERSION = "v2.0.3"
CLI = "sherpa-onnx-offline-speaker-diarization"
SEGMENTATION = "sherpa-onnx-pyannote-segmentation-3-0"
CAMPLUS = "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx"
RUNTIMES = {
    "macos-arm64": (
        "sherpa-onnx-v2.0.3-osx-arm64-shared-no-tts",
        "611aee84500fbc8a1295c05c15afeefa74380602ddc1a212e8a703cfe76981fd",
        (f"bin/{CLI}", "lib/libonnxruntime.dylib"),
    ),
    "windows-x64": (
        "sherpa-onnx-v2.0.3-win-x64-shared-MD-Release-no-tts",
        "88adaac47d3b3fe5b341634fd17f8287340d1b99e23ba1b5a57ffc0a2a38d0bc",
        (f"bin/{CLI}.exe", "bin/onnxruntime.dll"),
    ),
}
ONNX_REPO = "csukuangfj/onnxruntime-libs"
ONNX_VERSION = "1.28.2"
ONNX_ARCHIVES = {
    "macos-arm64": ("onnxruntime-osx-arm64-1.28.2", ".zip",
                    "d9e5c0c79929e201f5b8eb095e6809a91ce78be9866a1bca0dfab7e20b40ae40"),
    "windows-x64": ("onnxruntime-win-x64-MD-Release-1.28.2", ".tar.bz2",
                    "cdb3c68e317db991f85504e0f0ce5959528fba2c240b6c22e93366e80b3d2d58"),
}
VC_FILES = ("msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll")


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def cached_file(cache, name, url, digest, gh_args):
    path = cache / name
    if path.is_file() and sha256(path) == digest:
        return path
    with tempfile.TemporaryDirectory(dir=cache) as work:
        temporary = Path(work) / name
        try:
            with urlopen(Request(url, headers={"User-Agent": "BeanPod build"}), timeout=60) as response, temporary.open("wb") as file:
                shutil.copyfileobj(response, file)
        except OSError:
            gh = shutil.which("gh")
            if not gh:
                raise
            with temporary.open("wb") as file:
                subprocess.run([gh, *gh_args], stdout=file, check=True)
        if sha256(temporary) != digest:
            raise ValueError(f"Speaker diarization asset checksum mismatch: {name}")
        temporary.replace(path)
    return path


def release(cache, tag, name, digest, repo=SHERPA):
    return cached_file(
        cache, name, f"https://github.com/{repo}/releases/download/{tag}/{name}", digest,
        ["release", "download", tag, "--repo", repo, "--pattern", name, "--output", "-"],
    )


def license_file(cache, repo, revision, name, digest):
    return cached_file(
        cache, name, f"https://raw.githubusercontent.com/{repo}/{revision}/LICENSE", digest,
        ["api", "-H", "Accept: application/vnd.github.raw+json", f"repos/{repo}/contents/LICENSE?ref={revision}"],
    )


def extract_files(archive, directory, entries, destination):
    with tarfile.open(archive, "r:bz2") as data:
        for source, target in entries.items():
            member = data.getmember(f"{directory}/{source}")
            if not member.isfile():
                raise ValueError(f"Unexpected archive member: {member.name}")
            output = destination / target
            output.parent.mkdir(parents=True, exist_ok=True)
            with data.extractfile(member) as stream, output.open("wb") as file:
                shutil.copyfileobj(stream, file)
            output.chmod(member.mode & 0o755)


def stage_onnx_notices(platform, cache, destination):
    name, extension, digest = ONNX_ARCHIVES[platform]
    archive = release(cache, "v" + ONNX_VERSION, name + extension, digest, repo=ONNX_REPO)
    entries = {"LICENSE": "licenses/ONNX-Runtime-LICENSE.txt",
               "ThirdPartyNotices.txt": "licenses/ONNX-Runtime-ThirdPartyNotices.txt"}
    if extension == ".zip":
        with ZipFile(archive) as data:
            for source, target in entries.items():
                (destination / target).write_bytes(data.read(f"{name}/{source}"))
    else:
        extract_files(archive, name, entries, destination)


def prepare(platform, destination, cache, vc_runtime):
    runtime, digest, files = RUNTIMES[platform]
    runtime_archive = release(cache, VERSION, runtime + ".tar.bz2", digest)
    segmentation = release(cache, "speaker-segmentation-models", SEGMENTATION + ".tar.bz2",
                           "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488")
    embedding = release(cache, "speaker-recongition-models", CAMPLUS,
                        "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b")
    sherpa_license = license_file(cache, SHERPA, VERSION, "sherpa-onnx-LICENSE.txt",
                                  "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30")
    camplus_license = license_file(cache, "modelscope/3D-Speaker", "065629c313eaf1a01c65c640c46d77e61e9607b4",
                                   "CAMPlus-LICENSE.txt", "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4")
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as work:
        stage = Path(work)
        extract_files(runtime_archive, runtime, dict(zip(files, files)), stage)
        extract_files(segmentation, SEGMENTATION,
                      {"model.onnx": "segmentation.onnx", "LICENSE": "licenses/Pyannote-LICENSE.txt"}, stage)
        shutil.copyfile(embedding, stage / "camplus.onnx")
        for source in (sherpa_license, camplus_license):
            shutil.copyfile(source, stage / "licenses" / source.name)
        stage_onnx_notices(platform, cache, stage)
        if platform == "windows-x64":
            if vc_runtime is None:
                raise ValueError("Specify the Microsoft x64 runtime directory with --vc-runtime")
            for filename in VC_FILES:
                shutil.copyfile(vc_runtime / filename, stage / "bin" / filename)
            shutil.copyfile(vc_runtime / "Microsoft-Visual-Cpp-runtime.txt",
                            stage / "licenses/Microsoft-Visual-Cpp-runtime.txt")
        (stage / "licenses" / "Sources.txt").write_text(
            "sherpa-onnx " + VERSION + " (Apache-2.0)\nhttps://github.com/k2-fsa/sherpa-onnx/releases/tag/" + VERSION
            + f"\n\nONNX Runtime {ONNX_VERSION} (MIT), distributed with sherpa-onnx\nhttps://github.com/{ONNX_REPO}/releases/tag/v{ONNX_VERSION}"
            + "\n\nCAM++ (Apache-2.0)\nhttps://modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced"
            + "\n\nPyannote segmentation 3.0 (MIT)\nhttps://huggingface.co/pyannote/segmentation-3.0\n",
            encoding="utf-8",
        )
        for file in stage.rglob("*"):
            if file.is_file():
                output = destination / file.relative_to(stage)
                output.parent.mkdir(parents=True, exist_ok=True)
                file.replace(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", choices=RUNTIMES, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    parser.add_argument("--vc-runtime", type=Path)
    cache_default = Path.home() / ".cache" / "beanpod-speaker-diarization"
    parser.add_argument("--cache", type=Path, default=os.environ.get("BEANPOD_SPEAKER_ASSET_CACHE", cache_default))
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    prepare(args.platform, args.destination, args.cache, args.vc_runtime)
