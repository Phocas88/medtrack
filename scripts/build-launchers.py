"""Build the Windows download and the local Android preview."""

import argparse
import hashlib
import os
import re
import shutil
import struct
import subprocess
import tempfile
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DOWNLOADS = ROOT / "public" / "downloads"
ANDROID_PREVIEWS = ROOT / "build" / "android-preview"
WINDOWS_NAME = "invexiqs-wms-windows-preview.exe"
ANDROID_NAME = "invexiqs-wms-android-preview.apk"
ICON = ROOT / "public" / "branding" / "invexiqs-192.png"


def run(*args):
    subprocess.run([str(arg) for arg in args], check=True, cwd=ROOT)


def write_windows_icon(path):
    png = ICON.read_bytes()
    # ICO supports an embedded PNG. Keep the existing Invexiqs app icon bytes intact.
    width, height = struct.unpack_from(">II", png, 16)
    if not (0 < width < 256 and 0 < height < 256):
        raise ValueError("The PNG icon must be smaller than 256 pixels per side")
    header = struct.pack("<HHH", 0, 1, 1)
    entry = struct.pack("<BBBBHHII", width, height, 0, 0, 1, 32, len(png), 22)
    path.write_bytes(header + entry + png)


def build_windows(directory, workspace_url):
    sources = ROOT / "installers" / "windows"
    compiler = os.environ.get("INVEXIQS_MAKENSIS", "makensis")
    icon = directory / "invexiqs.ico"
    launcher = directory / "Invexiqs-WMS.exe"
    installer = directory / WINDOWS_NAME
    write_windows_icon(icon)
    run(compiler, "-V2", f"-DOUTPUT={launcher}", f"-DAPP_ICON={icon}",
        f"-DWORKSPACE_URL={workspace_url}", sources / "launcher.nsi")
    run(compiler, "-V2", f"-DOUTPUT={installer}", f"-DAPP_ICON={icon}",
        f"-DLAUNCHER={launcher}", sources / "setup.nsi")
    return installer


def build_android(directory, workspace_url):
    sources = ROOT / "installers" / "android"
    android_jar = Path(os.environ["INVEXIQS_ANDROID_JAR"])
    tools = Path(os.environ["INVEXIQS_ANDROID_BUILD_TOOLS"])
    keystore = Path(os.environ["INVEXIQS_ANDROID_KEYSTORE"])
    alias = os.environ["INVEXIQS_ANDROID_KEY_ALIAS"]
    if not os.environ.get("INVEXIQS_ANDROID_KEYSTORE_PASSWORD"):
        raise ValueError("Set INVEXIQS_ANDROID_KEYSTORE_PASSWORD for the Android signing key")

    java = directory / "MainActivity.java"
    java.write_text((sources / "MainActivity.java").read_text().replace("__INVEXIQS_WORKSPACE_URL__", workspace_url))
    classes = directory / "classes"
    dex = directory / "dex"
    drawable = directory / "res" / "drawable-nodpi"
    for path in (classes, dex, drawable):
        path.mkdir(parents=True)
    shutil.copyfile(ICON, drawable / "invexiqs.png")

    compiler_jar = os.environ.get("INVEXIQS_ECJ_JAR")
    compiler = ["java", "-jar", compiler_jar] if compiler_jar else ["javac"]
    run(*compiler, "-source", "8", "-target", "8", "-proc:none", "-bootclasspath", android_jar,
        "-d", classes, java)
    run(tools / "d8", "--release", "--min-api", "26", "--lib", android_jar,
        "--output", dex, *sorted(classes.rglob("*.class")))

    resources = directory / "resources.zip"
    unsigned = directory / "unsigned.apk"
    aligned = directory / "aligned.apk"
    signed = directory / ANDROID_NAME
    run(tools / "aapt2", "compile", "--no-crunch", "--dir", drawable.parent, "-o", resources)
    run(tools / "aapt2", "link", "-I", android_jar, "--manifest", sources / "AndroidManifest.xml",
        "-o", unsigned, resources)
    with zipfile.ZipFile(unsigned, "a", compression=zipfile.ZIP_DEFLATED) as apk:
        apk.write(dex / "classes.dex", "classes.dex")
    run(tools / "zipalign", "-f", "4", unsigned, aligned)
    run(tools / "apksigner", "sign", "--ks", keystore, "--ks-key-alias", alias,
        "--ks-pass", "env:INVEXIQS_ANDROID_KEYSTORE_PASSWORD", "--out", signed, aligned)
    run(tools / "apksigner", "verify", signed)
    return signed


def main(windows_only=False):
    origin = os.environ.get("INVEXIQS_LAUNCHER_ORIGIN", "https://invexiqs.com").rstrip("/")
    if not re.fullmatch(r"https://[a-zA-Z0-9.-]+", origin):
        raise ValueError("Use an HTTPS origin with no port, user information, or path")
    workspace_url = origin + "/dashboard"
    DOWNLOADS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="invexiqs-launchers-") as working:
        directory = Path(working)
        windows = build_windows(directory, workspace_url)
        if not windows_only:
            android = build_android(directory, workspace_url)
            ANDROID_PREVIEWS.mkdir(parents=True, exist_ok=True)
            android_preview = ANDROID_PREVIEWS / android.name
            shutil.copyfile(android, android_preview)
            print(f"Android preview available for local review at {android_preview}")

        windows_bytes = windows.read_bytes()
        (DOWNLOADS / windows.name).write_bytes(windows_bytes)
        (DOWNLOADS / "invexiqs-wms-preview-sha256.txt").write_text(
            f"{hashlib.sha256(windows_bytes).hexdigest()}  {windows.name}\n"
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--windows-only", action="store_true", help="Build the Windows download.")
    main(windows_only=parser.parse_args().windows_only)
