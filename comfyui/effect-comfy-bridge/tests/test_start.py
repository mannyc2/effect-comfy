"""The starter, with a small program in place of ComfyUI."""

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

START = Path(__file__).parent.parent / "on_demand" / "start.py"

# Says what it was given, and ends as ComfyUI does: on the signal of a Ctrl-C.
MAIN = """
import os, sys, time
print("arguments", sys.argv[1:], "in", os.getcwd(), flush=True)
if "--broken" in sys.argv:
    raise ImportError("no such node")
try:
    while True:
        time.sleep(0.05)
except KeyboardInterrupt:
    print("Stopped server", flush=True)
"""


class Starter:
    def __init__(self, folder):
        self.folder = folder / "comfy"
        self.folder.mkdir()
        (self.folder / "main.py").write_text(MAIN)
        self.environment = {**os.environ, "XDG_STATE_HOME": str(folder / "state")}
        self.log = folder / "state" / "effect-comfy" / "comfyui" / "8188.log"
        self.lock = self.log.with_suffix(".lock")

    def run(self, *arguments, **options):
        command = [sys.executable, str(START), "run", "8188", str(self.folder), *arguments]
        return subprocess.Popen(command, env=self.environment, stdout=subprocess.PIPE, text=True, **options)

    def stop(self):
        return subprocess.run([sys.executable, str(START), "stop", "8188"], env=self.environment, timeout=20).returncode

    def until(self, done):
        for _ in range(400):
            if done():
                return
            time.sleep(0.02)
        raise TimeoutError

    def started(self):
        self.until(lambda: self.log.exists() and "arguments" in self.log.read_text())
        return int(self.lock.read_text())


@pytest.fixture
def starter(tmp_path):
    starter = Starter(tmp_path)
    yield starter
    starter.stop()


def alive(process):
    try:
        os.kill(process, 0)
    except ProcessLookupError:
        return False
    return True


def test_stop_is_done_when_a_program_that_waited_starts_the_next(starter):
    first = starter.run()
    comfyui = starter.started()
    # Does as effect-comfy does: when the ComfyUI it waited for has ended, it starts one.
    line = '"$0" "$@"; exec "$0" "$@"'
    command = [sys.executable, str(START), "run", "8188", str(starter.folder)]
    second = subprocess.Popen(["sh", "-c", line, *command], env=starter.environment, stdout=subprocess.DEVNULL)
    time.sleep(0.3)
    before = time.monotonic()
    assert starter.stop() == 0
    assert time.monotonic() - before < 5
    assert first.wait(5) == 0
    assert not alive(comfyui)
    starter.until(lambda: starter.lock.read_text() not in ("", str(comfyui)))
    assert alive(int(starter.lock.read_text()))
    assert starter.stop() == 0
    second.wait(5)
    assert starter.stop() == 3


def test_what_outlives_comfyui_does_not_keep_its_place(starter):
    (starter.folder / "main.py").write_text("import os\nos.fork()\n" + MAIN)
    starter.run().stdout.close()
    comfyui = starter.started()
    os.kill(comfyui, signal.SIGKILL)
    starter.until(lambda: not alive(comfyui))
    # The other process still has the lock.
    waiting = starter.run()
    assert waiting.wait(15) == 3
    waiting.stdout.close()

    starter.log.write_text("")
    starter.run().stdout.close()
    comfyui = starter.started()
    os.kill(comfyui, signal.SIGKILL)
    starter.until(lambda: not alive(comfyui))
    before = time.monotonic()
    assert starter.stop() == 0
    assert time.monotonic() - before < 5


def test_what_outlives_comfyui_in_a_group_of_its_own_is_named_and_left_alone(starter):
    other = starter.folder / "other"
    lines = f"import os\nif os.fork() == 0:\n    os.setsid()\n    open({str(other)!r}, 'w').write(str(os.getpid()))\n"
    (starter.folder / "main.py").write_text(lines + MAIN)
    starter.run().stdout.close()
    comfyui = starter.started()
    starter.until(lambda: other.exists() and other.read_text())
    try:
        os.kill(comfyui, signal.SIGKILL)
        starter.until(lambda: not alive(comfyui))
        waiting = starter.run(stderr=subprocess.STDOUT)
        assert starter.stop() == 1
        said, _ = waiting.communicate(timeout=20)
        assert waiting.returncode == 1
        assert f"holds {starter.lock}" in said
        assert alive(int(other.read_text()))
    finally:
        os.kill(int(other.read_text()), signal.SIGKILL)


def test_comfyui_goes_on_when_the_starter_is_killed(starter):
    running = starter.run("--port", "8188")
    comfyui = starter.started()
    running.kill()
    running.wait()
    time.sleep(0.2)
    assert alive(comfyui)
    assert f"arguments ['--port', '8188'] in {starter.folder}" in starter.log.read_text()
    assert starter.stop() == 0
    assert not alive(comfyui)
    assert "Stopped server" in starter.log.read_text()


def test_a_comfyui_that_fails_says_why(starter):
    running = starter.run("--broken")
    said, _ = running.communicate(timeout=20)
    assert running.returncode == 1
    assert "ImportError: no such node" in said


def test_a_folder_without_comfyui_says_so(starter):
    (starter.folder / "main.py").unlink()
    running = starter.run()
    said, _ = running.communicate(timeout=20)
    assert running.returncode != 0
    assert "main.py" in said


def test_only_one_of_many_starters_starts_it(starter):
    many = [starter.run() for _ in range(6)]
    comfyui = starter.started()
    time.sleep(0.5)
    assert all(one.poll() is None for one in many)
    assert starter.stop() == 0
    assert not alive(comfyui)
    codes = sorted(one.wait(timeout=20) for one in many)
    assert codes == [0, 3, 3, 3, 3, 3]
    assert starter.log.read_text().count("arguments") == 1


def test_stopping_what_does_not_run_kills_nothing(starter):
    bystander = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        starter.run("--broken").wait(timeout=20)
        # As if the system had given the number to another process since.
        starter.lock.write_text(str(bystander.pid))
        assert starter.stop() == 3
        assert bystander.poll() is None
    finally:
        bystander.kill()


def test_can_be_stopped_when_a_shell_started_it_in_the_background(starter):
    ignoring = starter.run(preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_IGN))
    comfyui = starter.started()
    assert starter.stop() == 0
    assert not alive(comfyui)
    assert ignoring.wait(timeout=20) == 0


def test_starts_again_after_it_was_killed(starter):
    starter.run()
    os.kill(starter.started(), signal.SIGKILL)
    starter.until(lambda: not alive(int(starter.lock.read_text())))
    starter.log.unlink()
    again = starter.run()
    starter.started()
    assert again.poll() is None
