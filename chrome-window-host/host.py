import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

HOST_DIR = Path(__file__).resolve().parent
SNAPSHOT_PATH = HOST_DIR / "windows.json"
MAX_RESPONSE = 1024 * 1024
MAX_REQUEST = 64 * 1024 * 1024


def read_message(stream):
    header = stream.read(4)
    if len(header) != 4:
        raise ValueError("Missing native message header.")
    size = struct.unpack("=I", header)[0]
    if size > MAX_REQUEST:
        raise ValueError("Native message exceeds Chrome's size limit.")
    data = stream.read(size)
    if len(data) != size:
        raise ValueError("Incomplete native message.")
    message = json.loads(data.decode("utf-8"))
    if not isinstance(message, dict):
        raise ValueError("Native message must be an object.")
    return message


def write_message(stream, message):
    data = json.dumps(message, ensure_ascii=False).encode("utf-8")
    if len(data) > MAX_RESPONSE:
        data = json.dumps({"error": "Snapshot exceeds Chrome's 1 MB native message limit."}).encode("utf-8")
    stream.write(struct.pack("=I", len(data)) + data)
    stream.flush()


def parent_window(arguments):
    values = [arg.split("=", 1)[1] for arg in arguments if arg.startswith("--parent-window=")]
    if len(values) != 1 or not values[0].isdigit() or int(values[0]) == 0:
        raise ValueError("Chrome did not provide a native window handle.")
    return int(values[0])


def window_name(action, name, arguments):
    request = {"handle": parent_window(arguments), "action": action, "name": name}
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
         "-File", str(HOST_DIR / "window_name.ps1")],
        input=json.dumps(request, ensure_ascii=False), capture_output=True,
        encoding="utf-8", timeout=30, check=False,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode:
        raise RuntimeError(f"Chrome window-name automation failed: {result.stderr.strip()}")
    return json.loads(result.stdout)


def handle_message(message, arguments):
    action = message.get("action")
    if action == "get-name":
        return window_name("get", None, arguments)
    if action == "set-name":
        if not isinstance(message.get("name"), str):
            raise ValueError("Window name must be a string.")
        return window_name("set", message["name"], arguments)
    if action == "save":
        snapshot = message.get("snapshot")
        if not isinstance(snapshot, dict):
            raise ValueError("Snapshot must be an object.")
        temp_path = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=HOST_DIR, prefix=".windows-", suffix=".tmp",
                delete=False,
            ) as file:
                temp_path = Path(file.name)
                json.dump(snapshot, file, ensure_ascii=False, indent=2)
                file.flush()
                os.fsync(file.fileno())
            os.replace(temp_path, SNAPSHOT_PATH)
        finally:
            if temp_path is not None and temp_path.exists():
                temp_path.unlink()
        return {"path": str(SNAPSHOT_PATH)}
    if action == "load":
        with SNAPSHOT_PATH.open(encoding="utf-8") as file:
            return {"snapshot": json.load(file)}
    raise ValueError("Unknown native messaging action.")


def main():
    if os.name == "nt":
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    try:
        response = handle_message(read_message(sys.stdin.buffer), sys.argv[1:])
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        response = {"error": str(error)}
    write_message(sys.stdout.buffer, response)


if __name__ == "__main__":
    main()
