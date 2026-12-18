#!/usr/bin/python3
"""Briefcase recorder bridge to the Astra command line.

Chrome starts this program when the recorder extension asks for it, and talks to it in
length-prefixed JSON over stdin and stdout (Chrome's native messaging). It does one job:
run the editor's command line (Codex, on the Astra model) on a handoff prompt, inside the
folder the recording is in. It never runs a command taken from a message. The only things
a message can choose are the prompt text and which recording to work on.

Optional settings live in config.json beside this file:
  { "cli": "/full/path/to/codex", "model": "gpt-6.3-astra" }
"""

import json
import os
import shutil
import signal
import struct
import subprocess
import sys
import threading

HOST_VERSION = "1"
DEFAULT_MODEL = "gpt-6.3-astra"
HERE = os.path.dirname(os.path.realpath(__file__))
HOME = os.path.realpath(os.path.expanduser("~"))
EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin", os.path.join(HOME, ".local", "bin")]
CLI_CANDIDATES = [
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
    "/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex",
    "/Applications/Codex.app/Contents/Resources/codex",
]
MAX_LINE_CHARACTERS = 8000
MAX_REPORT_CHARACTERS = 200000

write_lock = threading.Lock()
process = None
cancelled = False


def search_path():
    return os.pathsep.join(EXTRA_PATH + [os.environ.get("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")])


def load_config():
    path = os.environ.get("BRIEFCASE_RECORDER_CONFIG") or os.path.join(HERE, "config.json")
    try:
        with open(path, encoding="utf-8") as handle:
            config = json.load(handle)
        return config if isinstance(config, dict) else {}
    except (OSError, ValueError):
        return {}


def find_cli(config):
    configured = config.get("cli")
    if isinstance(configured, str) and configured:
        expanded = os.path.expanduser(configured)
        return expanded if os.access(expanded, os.X_OK) else ""
    on_path = shutil.which("codex", path=search_path())
    if on_path:
        return on_path
    for candidate in CLI_CANDIDATES:
        if os.access(candidate, os.X_OK):
            return candidate
    return ""


def cli_version(cli):
    try:
        result = subprocess.run([cli, "--version"], capture_output=True, text=True, timeout=10)
        return (result.stdout or result.stderr).strip().splitlines()[0][:80]
    except (OSError, subprocess.SubprocessError, IndexError):
        return ""


def send(message):
    data = json.dumps(message).encode("utf-8")
    with write_lock:
        sys.stdout.buffer.write(struct.pack("<I", len(data)))
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


def read_message():
    header = sys.stdin.buffer.read(4)
    if len(header) < 4:
        return None
    (length,) = struct.unpack("<I", header)
    body = sys.stdin.buffer.read(length)
    if len(body) < length:
        return None
    try:
        message = json.loads(body.decode("utf-8"))
    except ValueError:
        return {}
    return message if isinstance(message, dict) else {}


def inside(path, folder):
    return path == folder or path.startswith(folder + os.sep)


def ping(config):
    cli = find_cli(config)
    send(
        {
            "type": "pong",
            "version": HOST_VERSION,
            "model": config.get("model") or DEFAULT_MODEL,
            "cli": {"found": bool(cli), "path": cli, "version": cli_version(cli) if cli else ""},
            "tools": {"ffmpeg": shutil.which("ffmpeg", path=search_path()) or ""},
        }
    )


def pump(child, report):
    for raw in child.stdout:
        text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
        send({"type": "output", "text": text[:MAX_LINE_CHARACTERS]})
    code = child.wait()
    if report and os.path.isfile(report):
        try:
            with open(report, encoding="utf-8", errors="replace") as handle:
                text = handle.read(MAX_REPORT_CHARACTERS).strip()
            if text:
                send({"type": "report", "text": text})
        except OSError:
            pass
    if cancelled:
        send({"type": "error", "message": "Stopped."})
    else:
        send({"type": "done", "code": code})


def run(config, message):
    global process, cancelled
    if process is not None and process.poll() is None:
        send({"type": "error", "message": "An edit is already running."})
        return
    cli = find_cli(config)
    if not cli:
        send({"type": "error", "message": "The Astra command line (codex) was not found on this Mac."})
        return
    prompt = message.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        send({"type": "error", "message": "There was no prompt to send."})
        return
    folder = os.path.realpath(str(message.get("folder") or ""))
    recording = os.path.realpath(str(message.get("recording") or ""))
    if not os.path.isdir(folder) or not inside(folder, HOME) or folder == HOME:
        send({"type": "error", "message": "The recording's folder was not found, or is not a folder inside your home folder."})
        return
    if not os.path.isfile(recording) or os.path.dirname(recording) != folder:
        send({"type": "error", "message": "The recording was not found where it was saved. Has it been moved?"})
        return
    report = os.path.realpath(str(message.get("report") or ""))
    if os.path.dirname(report) != folder or not report.endswith("-edit-report.md"):
        report = ""
    if report and os.path.isfile(report):
        os.remove(report)
    command = [
        cli, "exec",
        "--model", config.get("model") or DEFAULT_MODEL,
        "--sandbox", "workspace-write",
        "--skip-git-repo-check",
        "--color", "never",
        "--cd", folder,
    ]
    if report:
        command += ["--output-last-message", report]
    command.append("-")
    environment = dict(os.environ)
    environment["PATH"] = search_path()
    try:
        process = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            cwd=folder,
            env=environment,
            start_new_session=True,
        )
    except OSError as error:
        send({"type": "error", "message": "The Astra command line could not be started: %s" % error})
        return
    cancelled = False
    send({"type": "started", "command": " ".join(command[:-1]) + " < the handoff prompt"})
    threading.Thread(target=pump, args=(process, report), daemon=True).start()
    try:
        process.stdin.write(prompt.encode("utf-8"))
        process.stdin.close()
    except OSError:
        pass


def cancel():
    global cancelled
    if process is None or process.poll() is not None:
        return
    cancelled = True
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except OSError:
        pass


def main():
    config = load_config()
    while True:
        message = read_message()
        if message is None:
            break
        kind = message.get("type")
        if kind == "ping":
            ping(config)
        elif kind == "run":
            run(config, message)
        elif kind == "cancel":
            cancel()
    # Chrome closed the connection: the page that asked for the edit has gone.
    cancel()
    if process is not None:
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass


if __name__ == "__main__":
    main()
