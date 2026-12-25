"""Starts ComfyUI from a folder so that it goes on after this, and stops it again.

    python start.py run <name> <folder> [ComfyUI's arguments]
    python start.py stop <name>

It is run with ComfyUI's own Python, which every ComfyUI has, and needs nothing
else of it. The effect-comfy library runs it, and has Docker do the same for an
image.

ComfyUI holds a lock on a file for as long as it runs. The system takes the lock
away when it and all that has the lock from it have ended, however they did, so the
file never says that something runs which does not, and of two programs that start
ComfyUI at once one gets to.

`run` ends when ComfyUI does, with the end of its log, whichever program started
it: a caller waits for either that or ComfyUI's first answer. Ending `run` itself
leaves ComfyUI alone. Exit codes: 0 when it stopped by itself or `stop` was done,
1 when it failed, 3 when another program had started it, or when there was none to
stop.
"""

import fcntl
import os
import signal
import sys
import time
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import NoReturn

LOG_LINES = 40

# How long ComfyUI may take to end by itself before it is made to, in seconds.
PATIENCE = 30.0

# The same for a program it started, once ComfyUI itself has ended.
PATIENCE_AFTER = 3.0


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


def holder(lock: int) -> int | None:
    """The process that became ComfyUI, or `None` when one is only about to."""
    number = os.pread(lock, 32, 0)
    return int(number) if number else None


def alive(process: int) -> bool:
    try:
        os.kill(process, 0)
    # The system can give the number to another user's process once ComfyUI ended.
    except (ProcessLookupError, PermissionError):
        return False
    return True


def kill(process: int) -> None:
    """Ends ComfyUI and all it started, which are a group of their own."""
    with suppress(ProcessLookupError, PermissionError):
        os.killpg(process, signal.SIGKILL)


def give_up(path: Path) -> NoReturn:
    """For a program that a custom node started in a group of its own."""
    sys.exit(f"ComfyUI has ended, but a program that it started goes on and holds {path}. End that program first.")


def wait(lock: int, path: Path) -> None:
    """Until ComfyUI has ended.

    A program that a custom node started can outlive ComfyUI and have its lock, and
    nothing could be started at this port again.
    """
    seen = time.monotonic()
    while taken(lock):
        process = holder(lock)
        gone = time.monotonic() - seen
        if process is None or alive(process):
            seen = time.monotonic()
        elif gone > 2 * PATIENCE_AFTER:
            give_up(path)
        elif gone > PATIENCE_AFTER:
            kill(process)
        time.sleep(0.1)


def ended(log: Path) -> None:
    # There is none when nothing was ever started.
    with suppress(FileNotFoundError), open(log, errors="replace") as lines:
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
            wait(lock, path)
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


def found(lock: int) -> int | None:
    """The ComfyUI that runs, or `None` when none does."""
    while taken(lock):
        # A `run` that waited has the lock for an instant after ComfyUI ended, and
        # one that starts it has not written the number yet.
        process = holder(lock)
        time.sleep(0.05)
        if process is not None and taken(lock) and holder(lock) == process:
            return process
    return None


def stop(name: str) -> int:
    path, _ = files(name)
    with opened(path) as lock:
        process = found(lock)
        if process is None:
            return 3
        with suppress(ProcessLookupError):
            os.kill(process, signal.SIGINT)
        until = time.monotonic() + PATIENCE
        # Another number is of the next ComfyUI, for a program that waited.
        while taken(lock) and holder(lock) == process:
            now = time.monotonic()
            if not alive(process):
                until = min(until, now + PATIENCE_AFTER)
                if now > until + PATIENCE_AFTER:
                    give_up(path)
            if now > until:
                kill(process)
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
