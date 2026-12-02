"""Prepare the pinned x64 media helpers distributed alongside Beanpod.exe."""
import hashlib
import shutil
import tempfile
import urllib.request
import zipfile
from pathlib import Path

out = Path(__file__).resolve().parents[1] / "media-tools"
out.mkdir(exist_ok=True)
ffmpeg = "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n8.1.3-1018-g945159fc5b-win64-lgpl-8.1.zip"
ytdlp = "https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp_win.zip"

def download(url, dest, expected):
    with urllib.request.urlopen(url, timeout=120) as response, dest.open("wb") as target:
        shutil.copyfileobj(response, target)
    with dest.open("rb") as target:
        digest = hashlib.file_digest(target, "sha256").hexdigest()
    if digest != expected:
        raise ValueError(f"Unexpected digest for {url}")

with tempfile.TemporaryDirectory() as temp:
    temp = Path(temp)
    download(ffmpeg, temp / "ffmpeg.zip", "a38f0e8a61686838186ac51e7b81afe3e23a5950b5e9346b38114689da8e02bc")
    with zipfile.ZipFile(temp / "ffmpeg.zip") as archive:
        for name in archive.namelist():
            leaf = Path(name).name
            if leaf in {"ffmpeg.exe", "LICENSE.txt", "COPYING.LGPLv2.1", "COPYING.LGPLv3"}:
                destination = out / (leaf if leaf == "ffmpeg.exe" else "FFmpeg-" + leaf)
                with archive.open(name) as src, destination.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
    download(ytdlp, temp / "yt-dlp.zip", "824860984b96ca01de09f98f7bfd74ed7bbdce72a3340b51af8b9dc5ee037a5f")
    with zipfile.ZipFile(temp / "yt-dlp.zip") as archive:
        archive.extractall(out)
    for filename in ("LICENSE", "THIRD_PARTY_LICENSES.txt"):
        with urllib.request.urlopen("https://raw.githubusercontent.com/yt-dlp/yt-dlp/2026.11.23/" + filename, timeout=60) as src:
            (out / ("yt-dlp-" + filename)).write_bytes(src.read())
