"""Place the official x64 C++ runtime beside each app-local inference program."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import urllib.request
import xml.etree.ElementTree as ET

url = "https://download.visualstudio.microsoft.com/download/pr/78d061c5-9ef3-42ab-98ed-3309d1095dc4/9C02C9ED120F671B900E6B9471D890E3B2414117A7E53F4AE2E855466FA2B7C9/VC_redist.x64.exe"
digest = "9c02c9ed120f671b900e6b9471d890e3b2414117a7e53f4ae2e855466fa2b7c9"
parser=argparse.ArgumentParser()
parser.add_argument("--installer",type=Path)
args=parser.parse_args()
root=Path(__file__).resolve().parents[1]/"local-tools"

def extract(cab, folder):
    folder.mkdir(exist_ok=True)
    if os.name=="nt":
        subprocess.run(["expand.exe",str(cab),"-F:*",str(folder)],check=True,stdout=subprocess.DEVNULL)
        return
    source=shutil.which("7zz") or shutil.which("7z")
    if not source:
        source=next((Path.home()/"Library/Caches/electron-builder").glob("7zip*/**/7zz"),None)
    if not source:
        raise RuntimeError("7-Zip is required to extract the Microsoft redistributable on this build host.")
    subprocess.run([str(source),"x","-y","-o"+str(folder),str(cab)],check=True,stdout=subprocess.DEVNULL)

with tempfile.TemporaryDirectory() as work:
    tmp=Path(work)
    if args.installer: data=args.installer.read_bytes()
    else:
        with urllib.request.urlopen(url,timeout=120) as response: data=response.read()
    if hashlib.sha256(data).hexdigest()!=digest: raise ValueError("VC Redistributable checksum mismatch")
    offset=0
    while True:
        offset=data.find(b"MSCF\x00\x00\x00\x00",offset)
        if offset<0:break
        size=struct.unpack_from("<I",data,offset+8)[0]
        if 36<=size<=len(data)-offset:
            cab=tmp/(str(offset)+".cab");cab.write_bytes(data[offset:offset+size]);extract(cab,tmp/"bundle")
        offset+=8
    bundle=tmp/"bundle"
    payloads={n.get("FilePath","").replace("\\","/").lower():n.get("SourcePath") for n in ET.parse(bundle/"0").iter() if n.get("FilePath") and n.get("SourcePath")}
    minimum=next(name for name in payloads if "minimum" in name and name.endswith("/cab1.cab") and ("x64" in name or "amd64" in name))
    extract(bundle/payloads[minimum],tmp/"crt")
    for dest in [root,root/"llama",root/"funasr"]:
        dest.mkdir(parents=True,exist_ok=True)
        for file in (tmp/"crt").iterdir():
            name=file.name.lower().split(".dll")[0]+".dll"
            if file.name.lower().startswith(("msvcp140","vcruntime140","concrt140","vcomp140")):shutil.copyfile(file,dest/name)
        if not (dest/"vcruntime140_1.dll").is_file():raise RuntimeError("Missing x64 runtime library")
        (dest/"Microsoft-Visual-Cpp-runtime.txt").write_text("Microsoft Visual C++ v14 x64 Redistributable\nLicense supplied by Microsoft: https://aka.ms/VCRedistLicense\nInstaller source: "+url+"\nSHA-256: "+digest+"\n",encoding="utf-8")
