import subprocess
import tempfile
import time
import shutil
import sys
import re
import os
from pathlib import Path
from typing import Literal, TypedDict

CompilerLanguage = Literal["python", "c", "cpp", "java", "javascript"]


class SandboxResult(TypedDict):
    stdout: str
    stderr: str
    runtime: str
    memory: str


class SandboxExecutionError(Exception):
    pass


def _candidate_search_dirs() -> list[str]:
    dirs: list[str] = []

    # 1) Existing PATH entries first.
    path_env = os.environ.get("PATH", "")
    if path_env:
        dirs.extend([p for p in path_env.split(os.pathsep) if p])

    # 2) Common MinGW/LLVM install paths on Windows.
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    program_files = os.environ.get("ProgramFiles", r"C:\Program Files")
    program_files_x86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")

    common_dirs = [
        r"C:\mingw64\bin",
        r"C:\mingw\bin",
        r"C:\msys64\mingw64\bin",
        r"C:\msys64\ucrt64\bin",
        r"C:\msys64\clang64\bin",
        os.path.join(local_app_data, "Programs", "mingw-w64", "bin"),
        os.path.join(program_files, "LLVM", "bin"),
        os.path.join(program_files_x86, "LLVM", "bin"),
    ]
    dirs.extend(common_dirs)

    # Keep order stable while removing duplicates.
    seen = set()
    uniq: list[str] = []
    for d in dirs:
        key = d.lower()
        if key in seen:
            continue
        seen.add(key)
        uniq.append(d)
    return uniq


def _find_executable(names: list[str]) -> str | None:
    """Find an executable by trying PATH lookup and common Windows compiler dirs."""
    # First attempt standard PATH-based lookup.
    for name in names:
        found = shutil.which(name)
        if found:
            return found

    # Manual probing helps when backend process was started without updated PATH.
    for d in _candidate_search_dirs():
        for name in names:
            direct = os.path.join(d, name)
            if os.path.isfile(direct):
                return direct
            if not name.lower().endswith(".exe"):
                exe = f"{direct}.exe"
                if os.path.isfile(exe):
                    return exe
    return None


def _detect_java_major(java_bin: str, cwd: Path) -> int | None:
    """Detect installed Java runtime major version (e.g. 8, 11, 17, 21)."""
    try:
        proc = subprocess.run(
            [java_bin, "-version"],
            text=True,
            capture_output=True,
            cwd=str(cwd),
            timeout=2,
        )
    except Exception:
        return None

    out = (proc.stderr or "") + "\n" + (proc.stdout or "")
    # Typical outputs:
    # java version "1.8.0_421"
    # openjdk version "17.0.10" 2024-01-16
    m = re.search(r'"([0-9][^"\s]*)"', out)
    if not m:
        return None
    ver = m.group(1)
    if ver.startswith("1."):
        # 1.8.x -> 8
        parts = ver.split(".")
        if len(parts) > 1 and parts[1].isdigit():
            return int(parts[1])
        return None

    first = ver.split(".")[0]
    return int(first) if first.isdigit() else None


_LANG_CONFIG = {
    "python": {
        "image": "python:3.11-alpine",
        "filename": "main.py",
        "run_cmd": "python3 -B /workspace/main.py",
    },
    "c": {
        "image": "gcc:13",
        "filename": "main.c",
        "run_cmd": "gcc /workspace/main.c -O2 -std=c17 -o /tmp/a.out && /tmp/a.out",
    },
    "cpp": {
        "image": "gcc:13",
        "filename": "main.cpp",
        "run_cmd": "g++ /workspace/main.cpp -O2 -std=c++17 -o /tmp/a.out && /tmp/a.out",
    },
    "java": {
        "image": "eclipse-temurin:21-jdk",
        "filename": "Main.java",
        "run_cmd": "javac /workspace/Main.java -d /tmp && java -cp /tmp Main",
    },
    "javascript": {
        "image": "node:20-alpine",
        "filename": "main.js",
        "run_cmd": "node /workspace/main.js",
    },
}


def _run_local_fallback(language: CompilerLanguage, code: str, user_input: str) -> SandboxResult:
    """Best-effort local fallback when Docker is unavailable.

    Security isolation is weaker than Docker; timeout is still enforced.
    """
    with tempfile.TemporaryDirectory(prefix="animamentor-compiler-local-") as tmpdir:
        tmp_path = Path(tmpdir)
        cfg = _LANG_CONFIG[language]
        source_path = tmp_path / cfg["filename"]
        source_path.write_text(code, encoding="utf-8")

        start = time.perf_counter()

        def _run(cmd: list[str], *, timeout_sec: float, stdin_data: str | None = None) -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                cmd,
                input=stdin_data,
                text=True,
                capture_output=True,
                cwd=str(tmp_path),
                timeout=timeout_sec,
            )

        try:
            if language == "python":
                proc = _run([sys.executable, "-B", str(source_path)], timeout_sec=3, stdin_data=user_input)
            elif language == "javascript":
                node = _find_executable(["node", "node.exe"])
                if not node:
                    raise SandboxExecutionError("Node.js is not installed for JavaScript execution.")
                proc = _run([node, str(source_path)], timeout_sec=3, stdin_data=user_input)
            elif language == "c":
                cc = _find_executable(["gcc", "gcc.exe", "clang", "clang.exe"])
                if not cc:
                    raise SandboxExecutionError("No C compiler found. Install GCC or Clang for C execution.")
                exe = tmp_path / "a.out.exe"
                comp = _run([cc, str(source_path), "-O2", "-std=c17", "-o", str(exe)], timeout_sec=3)
                if comp.returncode != 0:
                    elapsed = time.perf_counter() - start
                    return {
                        "stdout": "",
                        "stderr": comp.stderr or "Compilation failed.",
                        "runtime": f"{elapsed:.3f}s",
                        "memory": "local fallback",
                    }
                proc = _run([str(exe)], timeout_sec=3, stdin_data=user_input)
            elif language == "cpp":
                cxx = _find_executable(["g++", "g++.exe", "clang++", "clang++.exe"])
                if not cxx:
                    raise SandboxExecutionError("No C++ compiler found. Install G++ or Clang++ for C++ execution.")
                exe = tmp_path / "a.out.exe"
                comp = _run([cxx, str(source_path), "-O2", "-std=c++17", "-o", str(exe)], timeout_sec=3)
                if comp.returncode != 0:
                    elapsed = time.perf_counter() - start
                    return {
                        "stdout": "",
                        "stderr": comp.stderr or "Compilation failed.",
                        "runtime": f"{elapsed:.3f}s",
                        "memory": "local fallback",
                    }
                proc = _run([str(exe)], timeout_sec=3, stdin_data=user_input)
            elif language == "java":
                javac = _find_executable(["javac", "javac.exe"])
                java = _find_executable(["java", "java.exe"])
                if not javac or not java:
                    raise SandboxExecutionError("JDK (javac/java) is not installed for Java execution.")

                runtime_major = _detect_java_major(java, tmp_path)
                compile_cmd = [javac]
                if runtime_major is not None:
                    # Compile class files compatible with the installed runtime.
                    compile_cmd.extend(["--release", str(runtime_major)])
                compile_cmd.append(str(source_path))

                comp = _run(compile_cmd, timeout_sec=3)
                # If --release isn't supported by this javac, fallback to plain compile.
                if comp.returncode != 0 and "--release" in (comp.stderr or ""):
                    comp = _run([javac, str(source_path)], timeout_sec=3)
                if comp.returncode != 0:
                    elapsed = time.perf_counter() - start
                    return {
                        "stdout": "",
                        "stderr": comp.stderr or "Compilation failed.",
                        "runtime": f"{elapsed:.3f}s",
                        "memory": "local fallback",
                    }
                proc = _run([java, "-cp", str(tmp_path), "Main"], timeout_sec=3, stdin_data=user_input)
            else:
                raise SandboxExecutionError(f"Unsupported language: {language}")
        except subprocess.TimeoutExpired:
            return {
                "stdout": "",
                "stderr": "Execution timed out after 3 seconds.",
                "runtime": "3.00s",
                "memory": "local fallback",
            }

        elapsed = time.perf_counter() - start
        stderr = proc.stderr or ""
        if proc.returncode != 0 and not stderr.strip():
            stderr = f"Execution failed with exit code {proc.returncode}."

        return {
            "stdout": proc.stdout or "",
            "stderr": stderr,
            "runtime": f"{elapsed:.3f}s",
            "memory": "local fallback",
        }


def run_code_in_sandbox(language: CompilerLanguage, code: str, user_input: str) -> SandboxResult:
    if language not in _LANG_CONFIG:
        raise SandboxExecutionError(f"Unsupported language: {language}")

    cfg = _LANG_CONFIG[language]

    with tempfile.TemporaryDirectory(prefix="animamentor-compiler-") as tmpdir:
        tmp_path = Path(tmpdir)
        source_path = tmp_path / cfg["filename"]
        source_path.write_text(code, encoding="utf-8")

        docker_cmd = [
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            "--read-only",
            "--memory",
            "128m",
            "--cpus",
            "0.5",
            "--pids-limit",
            "64",
            "--tmpfs",
            "/tmp:rw,noexec,nosuid,size=64m",
            "--mount",
            f"type=bind,source={tmp_path},target=/workspace,readonly",
            "-i",
            cfg["image"],
            "sh",
            "-lc",
            cfg["run_cmd"],
        ]

        started = time.perf_counter()
        try:
            proc = subprocess.run(
                docker_cmd,
                input=user_input,
                text=True,
                capture_output=True,
                timeout=3,
            )
        except subprocess.TimeoutExpired:
            return {
                "stdout": "",
                "stderr": "Execution timed out after 3 seconds.",
                "runtime": "3.00s",
                "memory": "128MB limit",
            }
        except FileNotFoundError as exc:
            # Docker CLI missing: fallback to local subprocess execution.
            return _run_local_fallback(language, code, user_input)

        # Docker installed but daemon unavailable/denied: fallback to local mode.
        if proc.returncode != 0 and (
            "Cannot connect to the Docker daemon" in (proc.stderr or "")
            or "is the docker daemon running" in (proc.stderr or "")
            or "docker desktop" in (proc.stderr or "").lower()
        ):
            return _run_local_fallback(language, code, user_input)

        elapsed = time.perf_counter() - started
        stderr = proc.stderr or ""
        if proc.returncode != 0 and not stderr.strip():
            stderr = f"Execution failed with exit code {proc.returncode}."

        return {
            "stdout": proc.stdout or "",
            "stderr": stderr,
            "runtime": f"{elapsed:.3f}s",
            "memory": "128MB limit",
        }
