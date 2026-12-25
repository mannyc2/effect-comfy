"""Starts ComfyUI from a folder so that it goes on after this, and stops it again.

    python start.py run <name> <folder> [ComfyUI's arguments]
    python start.py stop <name>

It is run with ComfyUI's own Python, which every ComfyUI has, and needs nothing
else of it. The effect-comfy library runs it, and has Docker do the same for an
image.

ComfyUI holds a lock on a file for as long as it runs. The system takes the lock
away when a process ends, however it ends, so the file never says that something
runs which does not, and of two programs that start ComfyUI at once one gets to.

`run` ends when ComfyUI does, with the end of its log, whichever program started
it: a caller waits for either that or ComfyUI's first answer. Ending `run` itself
leaves ComfyUI alone. Exit codes: 0 when it stopped by itself or `stop` was done,
1 when it failed, 3 when another program had started it.
"""

import fcntl
import os
import signal
import sys
import time
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

LOG_LINES = 40

# How long ComfyUI may take to end by itself before it is made to, in seconds.
PATIENCE = 30.0


def files(name: str) -> tuple[Path, Path]:
    state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "effect-comfy" / "comfyui"
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    return state / f"{name}.lock", state / f"{name}.log"


@contextmanager
def opened(path: Path) -> Iterator[int]:
    lock = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        yield lock
    finally:
        os.close(lock)


def taken(lock: int) -> bool:
    """Takes the lock, unless somebody has it. `False` when it is now this process's."""
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    return False


def ended(log: Path) -> None:
    with open(log, errors="replace") as lines:
        sys.stdout.write("".join(deque(lines, LOG_LINES)))


def become(lock: int, log: Path, folder: str, arguments: list[str]) -> None:
    """Turns this process into ComfyUI, in a session of its own."""
    os.setsid()
    # A shell has the commands it runs in the background ignore this, and Python
    # then leaves it ignored: ComfyUI could not be stopped.
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    out = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.dup2(os.open(os.devnull, os.O_RDONLY), 0)
    os.dup2(out, 1)
    os.dup2(out, 2)
    os.pwrite(lock, str(os.getpid()).encode(), 0)
    # The lock is the open file's, so it goes with this into ComfyUI.
    os.set_inheritable(lock, True)
    os.chdir(folder)
    os.execv(sys.executable, [sys.executable, "-u", "main.py", *arguments])


def run(name: str, folder: str, arguments: list[str]) -> int:
    path, log = files(name)
    with opened(path) as lock:
        if taken(lock):
            fcntl.flock(lock, fcntl.LOCK_SH)
            ended(log)
            return 3
        # Of the ComfyUI before this one.
        os.truncate(lock, 0)
        child = os.fork()
        if child == 0:
            try:
                become(lock, log, folder, arguments)
            except BaseException as error:
                os.write(2, f"{type(error).__name__}: {error}\n".encode())
            os._exit(1)
    _, status = os.waitpid(child, 0)
    ended(log)
    return 0 if status == 0 else 1


def holder(lock: int) -> int | None:
    """The process that is ComfyUI, or `None` when none is."""
    while taken(lock):
        # A `run` that waited has the lock for an instant after ComfyUI ended, and
        # one that starts it has not written the number yet.
        number = os.pread(lock, 32, 0)
        time.sleep(0.05)
        if number and taken(lock) and os.pread(lock, 32, 0) == number:
            return int(number)
    return None


def stop(name: str) -> int:
    path, _ = files(name)
    with opened(path) as lock:
        process = holder(lock)
        if process is None:
            return 0
        os.kill(process, signal.SIGINT)
        until = time.monotonic() + PATIENCE
        while taken(lock):
            if time.monotonic() > until:
                os.killpg(process, signal.SIGKILL)
                until = float("inf")
            time.sleep(0.1)
    return 0


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["run", name, folder, *arguments]:
            sys.exit(run(name, folder, arguments))
        case ["stop", name]:
            sys.exit(stop(name))
        case _:
            sys.exit(__doc__)
