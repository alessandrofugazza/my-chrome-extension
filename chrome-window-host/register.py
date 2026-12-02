import json
from pathlib import Path
import re
import sys
import winreg

HOST_NAME = "com.my_chrome_extension.windows"
HOST_DIR = Path(__file__).resolve().parent


def main():
    if len(sys.argv) != 2 or not re.fullmatch(r"[a-p]{32}", sys.argv[1]):
        raise SystemExit("Usage: python register.py <32-character Chrome extension ID>")
    extension_id = sys.argv[1]
    launcher = HOST_DIR / "launch_host.cmd"
    launcher.write_bytes(
        f'@echo off\r\nchcp 65001 >nul\r\n"{sys.executable}" "{HOST_DIR / "host.py"}" %*\r\n'.encode("utf-8"),
    )
    manifest_path = HOST_DIR / "host_manifest.json"
    manifest_path.write_text(json.dumps({
        "name": HOST_NAME,
        "description": "Chrome window snapshot helper",
        "path": str(launcher),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{extension_id}/"],
    }, indent=2), encoding="utf-8")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Google\Chrome\NativeMessagingHosts\{HOST_NAME}") as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(manifest_path))
    print(f"Registered {HOST_NAME} for {extension_id}. Snapshot: {HOST_DIR / 'windows.json'}")


if __name__ == "__main__":
    main()
