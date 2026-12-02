"""Fetch the pinned, CPU-only speech and text runtimes for the x64 package."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile

root = Path(__file__).resolve().parents[1] / "local-tools"
root.mkdir(exist_ok=True)
whisper = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip"
llama = "https://github.com/ggml-org/llama.cpp/releases/download/b12919/llama-b12919-bin-win-cpu-x64.zip"
model = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin"

def fetch(url, target, digest):
    if target.exists() and hashlib.file_digest(target.open("rb"), "sha256").hexdigest() == digest:
        return
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
        name = Path(tmp.name)
    try:
        try:
            subprocess.run(["curl","--fail","--location","--retry","2","--max-time","300","--silent","--show-error","--output",str(name),url],check=True)
        except (OSError, subprocess.CalledProcessError):
            with urllib.request.urlopen(url, timeout=300) as src, name.open("wb") as dst:
                shutil.copyfileobj(src, dst)
        with name.open("rb") as data:
            if hashlib.file_digest(data,"sha256").hexdigest() != digest:
                raise ValueError(f"Checksum mismatch for {target.name}")
        os.replace(name,target)
    finally:
        name.unlink(missing_ok=True)

with tempfile.TemporaryDirectory() as tmp:
    for repo, tag, url, folder, digest in [
        ("whisper.cpp","b5907",whisper,root,"ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b"),
        ("llama.cpp","b12919",llama,root/"llama","c096f968acf46d457e881bef2854d6b694e8c44eb006faabbfd03d47964464e5")]:
        archive=Path(tmp)/(repo+".zip")
        fetch(url,archive,digest)
        folder.mkdir(exist_ok=True)
        with zipfile.ZipFile(archive) as z:
            for name in z.namelist():
                leaf=Path(name).name
                if leaf.endswith(".dll") or leaf in {"whisper-cli.exe","llama-cli.exe","llama-completion.exe","llama-server.exe","llama-mtmd-cli.exe"} or leaf.lower().startswith("license"):
                    with z.open(name) as src,(folder/leaf).open("wb") as dst:
                        shutil.copyfileobj(src,dst)
        with urllib.request.urlopen(f"https://raw.githubusercontent.com/ggml-org/{repo}/{tag}/LICENSE", timeout=30) as src:
            (folder/(repo+"-LICENSE.txt")).write_bytes(src.read())
    fetch(model,root/"ggml-base.bin","60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe")
    with urllib.request.urlopen("https://raw.githubusercontent.com/openai/whisper/main/LICENSE",timeout=30) as src:
        (root/"Whisper-weights-LICENSE.txt").write_bytes(src.read())
    tag="runtime-llamacpp-v0.2.6"
    archive=Path(tmp)/"funasr.zip"
    fetch(f"https://github.com/modelscope/FunASR/releases/download/{tag}/funasr-llamacpp-windows-x64.zip",archive,"f6a73a548413ba9fbaf2145263ea66ec53cbdad1fb11790dbeeee493e339492e")
    funasr = root / "funasr"
    funasr.mkdir(exist_ok=True)
    with zipfile.ZipFile(archive) as z:
        for name in ("llama-funasr-cli.exe","llama-funasr-paraformer.exe"):
            with z.open(name) as src,(funasr/name).open("wb") as dst:
                shutil.copyfileobj(src,dst)
    with urllib.request.urlopen(f"https://raw.githubusercontent.com/modelscope/FunASR/{tag}/LICENSE",timeout=30) as src:
        (funasr/"FunASR-LICENSE.txt").write_bytes(src.read())
    for name in ("llama-funasr-cli.exe", "llama-funasr-paraformer.exe", "FunASR-LICENSE.txt"):
        (root / "llama" / name).unlink(missing_ok=True)
