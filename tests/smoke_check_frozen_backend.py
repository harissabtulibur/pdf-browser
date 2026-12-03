"""Smoke-test frozen uol-backend.exe via JSON-RPC over stdio without global PATH."""
from __future__ import annotations

import json
import os
import subprocess
import sys


def main() -> int:
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: smoke_check_frozen_backend.py <backend_exe_path> <temp_db_path>\n")
        return 2

    exe_path = sys.argv[1]
    db_path = sys.argv[2]

    env = os.environ.copy()
    sys_root = env.get("SystemRoot") or r"C:\Windows"
    env["PATH"] = f"{sys_root}\\System32;{sys_root}"
    for key in ("UOL_OCR_DIR", "UOL_RESOURCES_DIR", "UOL_TESSDATA_DIR", "TESSDATA_PREFIX"):
        env.pop(key, None)

    rpc_input = (
        '{"action":"ping","requestId":1}\n'
        '{"action":"get_ocr_capabilities","requestId":2}\n'
    )

    proc = subprocess.run(
        [exe_path, "--db", db_path],
        input=rpc_input,
        text=True,
        capture_output=True,
        timeout=60,
        env=env,
        check=False,
    )

    if proc.returncode != 0:
        sys.stderr.write(
            f"Smoke test uol-backend.exe gagal (exit code {proc.returncode}):\n"
            f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}\n"
        )
        return 1

    responses: dict[object, dict] = {}
    for line in proc.stdout.splitlines():
        line = line.strip()
        if line.startswith("{"):
            msg = json.loads(line)
            responses[msg.get("requestId")] = msg

    ping_resp = responses.get(1)
    if not ping_resp or not ping_resp.get("ok"):
        sys.stderr.write(
            f"uol-backend.exe gagal merespons ping:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}\n"
        )
        return 1

    ocr_resp = responses.get(2)
    if not ocr_resp or not ocr_resp.get("ok") or not (ocr_resp.get("data") or {}).get("ready"):
        sys.stderr.write(
            "uol-backend.exe gagal mendeteksi bundel OCR terinstal (ind+eng):\n"
            f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}\n"
        )
        return 1

    print("Smoke test uol-backend.exe + bundled OCR OK:", ocr_resp["data"].get("tesseract_path"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
