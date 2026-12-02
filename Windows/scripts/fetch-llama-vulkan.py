"""Install the optional pinned Vulkan runtime beside the CPU runtime."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

TAG = "b12919"
URL = f"https://github.com/ggml-org/llama.cpp/releases/download/{TAG}/llama-{TAG}-bin-win-vulkan-x64.zip"
SHA256 = "1089e2e53fdfd988fc3c1705d40980aab0b86b936a646506efab13463dee887c"
ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, help="Use a local archive after verifying the pinned hash")
    parser.add_argument("--destination", type=Path, default=ROOT / "local-tools" / "llama-vulkan")
    args = parser.parse_args()
    required_crt = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"]
    cpu = ROOT / "local-tools" / "llama"
    if not all((cpu / name).is_file() for name in required_crt):
        raise SystemExit("Run python3 Windows/scripts/fetch-vc-runtime.py before provisioning Vulkan.")
    destination = args.destination.resolve()
    if destination == cpu.resolve() or destination in cpu.resolve().parents:
        raise SystemExit("The optional runtime must not overwrite the CPU runtime or its parent.")
    if destination.exists() and any(destination.iterdir()):
        manifest_file = destination / "runtime-manifest.json"
        if not manifest_file.is_file() or json.loads(manifest_file.read_text()).get("backend") != "vulkan":
            raise SystemExit("Destination contains files not owned by this Vulkan provisioner.")
    args.destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="beanpod-vulkan-") as work:
        archive = args.archive or Path(work) / "vulkan.zip"
        if not args.archive:
            subprocess.run(["curl", "--fail", "--location", "--retry", "2", "--max-time", "300", "--output", str(archive), URL], check=True)
        with archive.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest != SHA256:
            raise SystemExit("Vulkan archive checksum mismatch; existing runtime was not changed.")
        stage = Path(work) / "runtime"
        stage.mkdir()
        with zipfile.ZipFile(archive) as package:
            for member in package.infolist():
                name = Path(member.filename).name
                if member.is_dir():
                    continue
                if name.endswith(".dll") or name in {"llama-completion.exe", "llama-cli.exe", "llama-mtmd-cli.exe", "llama-server.exe", "LICENSE-LLVM-OpenMP"}:
                    with package.open(member) as src, (stage / name).open("wb") as dst:
                        shutil.copyfileobj(src, dst)
        for pattern in ("msvcp140*.dll", "vcruntime140*.dll", "*LICENSE*", "*license*", "Microsoft-Visual-Cpp-runtime.txt"):
            for source in cpu.glob(pattern):
                if source.is_file():
                    shutil.copyfile(source, stage / source.name)
        required = ["ggml-vulkan.dll", "ggml-base.dll", "ggml.dll", "llama.dll", "llama-completion.exe", "llama-mtmd-cli.exe", "llama-server.exe", *required_crt]
        for name in required:
            if not (stage / name).is_file():
                raise SystemExit(f"Vulkan archive is missing {name}; existing runtime was not changed.")
        manifest = {"backend": "vulkan", "version": TAG, "url": URL, "archiveSha256": SHA256,
                    "platform": "windows-x64", "driver": "A Vulkan GPU driver from the GPU vendor is required.",
                    "files": {file.name: hashlib.sha256(file.read_bytes()).hexdigest() for file in stage.iterdir() if file.is_file()}}
        (stage / "runtime-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        if args.destination.exists():
            shutil.rmtree(args.destination)
        shutil.copytree(stage, args.destination)
        print(f"Installed optional {TAG} Vulkan runtime at {args.destination}; CPU runtime unchanged.")


if __name__ == "__main__":
    main()
