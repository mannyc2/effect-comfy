import sys
import threading
import time
from types import CodeType

import pytest

from bridge import looking
from bridge.looking import Looker, Places, codes_of
from bridge.watching import Watching


def frame_of(*names):
    """The innermost frame of functions that call each other, by file and name, the outermost first."""
    found = {}

    def innermost():
        found["frame"] = sys._getframe(1)

    call = innermost
    for name in reversed(names):
        file, function = name.rsplit(":", 1)

        def outer(call=call):
            call()

        code: CodeType = outer.__code__.replace(co_filename=file, co_name=function)
        call = type(outer)(code, globals(), function, (call,), outer.__closure__)
    call()
    return found["frame"]


LOOP = ("/comfyui/main.py:prompt_worker", "/comfyui/execution.py:execute")
SAMPLER = (*LOOP, "/comfyui/nodes.py:sample", "/comfyui/comfy/samplers.py:sample")


@pytest.mark.parametrize(
    ("names", "what"),
    [
        ((*LOOP, "/comfyui/nodes.py:load_checkpoint", "/comfyui/comfy/utils.py:load_torch_file"), "reads"),
        ((*LOOP, "/comfyui/comfy/sd.py:load_checkpoint_guess_config", "/x/torch/nn/modules/module.py:_load"), "reads"),
        (
            (*SAMPLER, "/comfyui/comfy/ops.py:cast_modules_with_vbar", "/x/comfy_aimdo/vbar.py:fault"),
            "casts",
        ),
        ((*SAMPLER, "/comfyui/comfy/model_management.py:load_models_gpu"), "moves"),
        (
            (*LOOP, "/x/huggingface_hub/file_download.py:http_get", "/x/httpx/_client.py:stream", "/x/ssl.py:read"),
            "downloads",
        ),
        ((*LOOP, "/x/torch/hub.py:download_url_to_file", "/x/http/client.py:read"), "downloads"),
        ((*LOOP, "/x/urllib/request.py:urlretrieve", "/x/urllib/request.py:urlopen"), "downloads"),
        # An answer from elsewhere, whatever it is.
        (
            (*LOOP, "/comfyui/custom_nodes/chat/nodes.py:ask", "/x/requests/api.py:post", "/x/socket.py:readinto"),
            "waits",
        ),
        ((*LOOP, "/x/urllib/request.py:urlopen", "/x/http/client.py:getresponse"), "waits"),
        (
            (*LOOP, "/x/huggingface_hub/inference/_client.py:chat_completion", "/x/httpcore/_sync/http11.py:read"),
            "waits",
        ),
        ((*LOOP, "/x/torch/hub.py:_load_local", "/comfyui/custom_nodes/depth/hubconf.py:model"), None),
        ((*LOOP, "/x/subprocess.py:_communicate", "/x/selectors.py:select"), "program"),
        ((*LOOP, "/comfyui/custom_nodes/mine/nodes.py:run", "/x/safetensors/torch.py:load_file"), "reads"),
        ((*LOOP, "/x/torch/serialization.py:_load", "/x/torch/serialization.py:persistent_load"), "reads"),
        # Saving is the node's own work.
        ((*LOOP, "/comfyui/comfy/utils.py:save_torch_file", "/x/safetensors/torch.py:save_file"), None),
        ((*LOOP, "/x/torch/serialization.py:_save", "/x/torch/serialization.py:persistent_id"), None),
        ((*LOOP, "C:\\x\\subprocess.py:wait"), "program"),
        ((*SAMPLER, "/x/torch/_dynamo/convert_frame.py:_compile", "/x/sympy/core/cache.py:wrapper"), "compiles"),
        (("/x/asyncio/base_events.py:run_forever", "/x/selectors.py:select"), "waits"),
        (("C:\\x\\asyncio\\windows_events.py:select", "C:\\x\\asyncio\\windows_events.py:_poll"), "waits"),
        # Its own work, and that of ComfyUI at the end of a node, where it waits for the GPU.
        ((*SAMPLER, "/x/torch/nn/functional.py:linear"), None),
        ((*LOOP, "/comfyui/comfy/model_management.py:reset_cast_buffers"), None),
        # A model that was compiled before, and what ComfyUI does to tell of a step.
        ((*SAMPLER, "/x/torch/_dynamo/eval_frame.py:compile_wrapper", "/comfyui/comfy/ldm/model.py:forward"), None),
        ((*SAMPLER, "/comfyui/server.py:send_sync", "/x/asyncio/base_events.py:call_soon_threadsafe"), None),
        # What is beyond ComfyUI's loop says nothing of a node.
        (("/x/subprocess.py:run", *LOOP, "/comfyui/custom_nodes/mine/nodes.py:run"), None),
    ],
)
def test_a_stack_says_what_its_thread_is_busy_with(names, what):
    assert Places().of(codes_of(0, lambda: {0: frame_of(*names)})) == what


class Worker:
    """Stands for ComfyUI's worker, whose stack is what a test says."""

    def __init__(self):
        self.now = 0.0
        self.watching = Watching(lambda: self.now, wall=lambda: 0.0)
        self.names = SAMPLER
        self.bytes = 0
        self.looker = Looker(
            self.watching, ram=lambda: (4, 8), frames=lambda: {0: frame_of(*self.names)}, read=lambda: self.bytes
        )
        self.watching.begin("p")
        self.watching.start("p", "3", None, None, [])

    def look(self, at, *names):
        self.now = at
        self.names = (*LOOP, *names)
        self.looker.tick(self.watching.going(), at)

    def told(self):
        return self.watching.look("p")


READS = "/comfyui/comfy/utils.py:load_torch_file"


def test_what_is_seen_counts_since_the_last_look():
    worker = Worker()
    for at in (0.05, 0.10, 0.15):
        worker.look(at, READS)
    worker.look(0.20, "/comfyui/nodes.py:sample")
    assert worker.told()["nodes"]["3"]["spent"] == {"reads": 150}
    assert worker.told()["spans"] == [{"node": "3", "what": "reads", "at": 0, "ms": 150}]


def test_what_a_node_did_last_it_did_to_its_end():
    worker = Worker()
    worker.look(0.05, READS)
    worker.now = 0.08
    worker.watching.finish("p", "3", [])
    worker.now = 0.09
    worker.watching.start("p", "4", None, None, [])
    worker.look(0.10, READS)
    nodes = worker.told()["nodes"]
    assert (nodes["3"]["spent"], nodes["4"]["spent"]) == ({"reads": 80}, {"reads": 10})


def test_a_node_that_goes_on_after_others_did_only_what_it_does_then():
    worker = Worker()
    worker.look(0.05, "/x/selectors.py:select")
    worker.now = 0.06
    worker.watching.start("p", "4", None, None, [])
    worker.look(2.00, "/comfyui/nodes.py:sample")
    worker.now = 2.04
    worker.watching.finish("p", "4", [])
    worker.look(2.05, READS)
    assert worker.told()["nodes"]["3"]["spent"] == {"reads": 50}


def test_a_call_that_is_timed_itself_is_not_counted_twice():
    worker = Worker()
    worker.look(0.05, "/comfyui/nodes.py:sample")
    worker.looker.timed = True
    worker.look(0.10, READS)
    worker.looker.timed, worker.looker.timed_until = False, 0.12
    worker.look(0.15, READS)
    assert worker.told()["nodes"]["3"]["spent"] == {"reads": 30}


def test_the_loop_between_two_nodes_is_no_waiting():
    worker = Worker()
    worker.look(0.05, "/x/selectors.py:select")
    assert "spent" not in worker.told()["nodes"]["3"]
    worker.look(0.10, "/x/selectors.py:select")
    assert worker.told()["nodes"]["3"]["spent"] == {"waits": 50}


def test_nodes_that_wait_at_the_same_time_all_say_so():
    worker = Worker()
    worker.now = 0.02
    worker.watching.start("p", "4", None, None, [])
    for at in (0.05, 0.10, 0.15):
        worker.look(at, "/x/selectors.py:select")
    worker.now = 0.16
    worker.watching.finish("p", "3", [])
    worker.look(0.20, "/x/selectors.py:select")
    nodes = worker.told()["nodes"]
    assert (nodes["3"]["spent"], nodes["4"]["spent"]) == ({"waits": 100}, {"waits": 150})
    # Each moment is told of one of them.
    assert worker.told()["spans"] == [{"node": "4", "what": "waits", "at": 50, "ms": 150}]


def test_the_least_memory_is_told_of_the_prompt_whose_node_ran():
    worker = Worker()
    worker.watching.begin("q")
    worker.look(0.05, "/comfyui/nodes.py:sample")
    assert worker.told()["memory"]["ram"]["node"] == "3"
    assert "memory" not in worker.watching.look("q")


def test_bytes_from_the_disk_go_to_the_node_that_ran():
    worker = Worker()
    worker.look(0.05, READS)
    worker.bytes = 500_000_000
    worker.look(0.10, READS)
    assert worker.told()["nodes"]["3"]["read"] == 500_000_000
    assert worker.told()["memory"] == {"ram": {"least": 4, "total": 8, "node": "3"}}


def test_how_long_the_bytes_came_is_told_beside_them():
    worker = Worker()
    worker.look(0.05, READS)
    for at in (0.10, 0.15):
        worker.bytes += 500_000_000
        worker.look(at, READS)
    # The rest of the file is in the computer's memory.
    worker.look(0.90, READS)
    worker.watching.finish("p", "3", [])
    worker.now = 0.93
    worker.watching.start("p", "4", None, None, [])
    worker.bytes += 500_000_000
    worker.look(0.95, READS)
    nodes = worker.told()["nodes"]
    assert (nodes["3"]["read"], nodes["3"]["reading"], nodes["3"]["spent"]) == (1_000_000_000, 100, {"reads": 900})
    assert nodes["4"]["reading"] == 20


def until(done):
    for _ in range(400):
        if done():
            return
        time.sleep(0.005)
    raise TimeoutError


def test_the_thread_looks_while_a_prompt_runs_and_then_rests():
    others = set(threading.enumerate())
    watching = Watching()
    looks = []
    looker = Looker(watching, frames=lambda: looks.append(1) or sys._current_frames(), read=lambda: None)
    for prompt in ("a", "b"):
        before = len(looks)
        watching.begin(prompt)
        watching.start(prompt, "3", None, None, [])
        looker.wake()
        until(lambda before=before: len(looks) > before + 1)
        watching.end(prompt, None, [])
        until(lambda: not looker._going.is_set())
    assert [thread.name for thread in threading.enumerate() if thread not in others] == ["effect-comfy-looks"]


def test_nothing_of_the_workers_is_let_go_on_the_thread_that_looks(monkeypatch):
    """A frame has the tensors of its function. Whoever holds one when the function returns frees them, and ComfyUI can
    abort when that is not its worker."""
    monkeypatch.setattr(looking, "EVERY", 0.0)
    monkeypatch.setattr(looking, "MOMENT", float("inf"))
    # The two threads take turns as often as they can, as on a computer that has too much to do.
    interval = sys.getswitchinterval()
    freed, looks, over = set(), [], threading.Event()

    class Tensor:
        def __del__(self):
            freed.add(threading.current_thread().name)

    def layer(depth):
        held = Tensor()
        return layer(depth - 1) if depth else held

    watching = Watching()
    looker = Looker(watching, read=lambda: looks.append(1))

    def work():
        watching.begin("p")
        watching.start("p", "3", None, None, [])
        looker.wake()
        while not over.is_set():
            layer(20)
        watching.end("p", None, [])

    worker = threading.Thread(target=work, name="worker")
    sys.setswitchinterval(1e-6)
    try:
        worker.start()
        until(lambda: len(looks) > 8000 or watching.off)
    finally:
        over.set()
        worker.join()
        sys.setswitchinterval(interval)
    assert watching.off == {}
    assert freed == {"worker"}


def test_an_error_of_its_own_ends_the_looking_and_nothing_else(caplog):
    watching = Watching()

    def fail():
        raise RuntimeError("no frames here")

    looker = Looker(watching, frames=fail, read=lambda: None)
    watching.begin("p")
    watching.start("p", "3", None, None, [])
    looker.wake()
    until(lambda: "places" in watching.off)
    assert watching.look("p")["off"] == ["places"]


def test_a_look_that_takes_too_long_stops_for_that_prompt(monkeypatch):
    monkeypatch.setattr(looking, "MOMENT", 0.0)
    monkeypatch.setattr(looking, "MOST", 0.0)
    watching = Watching()
    looker = Looker(watching, read=lambda: None)
    watching.begin("p")
    watching.start("p", "3", None, None, [])
    looker.wake()
    until(lambda: watching.look("p")["off"] == ["places"])
    assert watching.off == {}


def test_what_it_saw_before_it_stopped_is_not_told_of_what_comes_after(monkeypatch):
    monkeypatch.setattr(looking, "EVERY", 0.001)
    monkeypatch.setattr(looking, "MOMENT", 0.0)
    monkeypatch.setattr(looking, "MOST", 0.0)
    now, read, worker = [1.0], [0], threading.get_ident()
    watching = Watching(lambda: now[0])
    looker = Looker(watching, frames=lambda: {worker: frame_of(*LOOP, READS)}, read=lambda: read[0])
    # Two at once: the first one's node goes on when the second is over.
    for prompt in ("q", "p"):
        watching.begin(prompt)
        watching.start(prompt, "3", None, None, [])
    now[0] = 2.0
    looker.wake()
    until(lambda: watching.look("p")["off"] == ["places"])
    now[0], read[0] = 100.0, 500_000_000
    until(lambda: looker._looked == 100.0)
    watching.finish("p", "3", [])
    watching.end("p", None, [])
    until(lambda: watching.look("q")["off"] == ["places"])
    assert watching.look("p")["nodes"]["3"]["spent"] == {"reads": 1000}
    assert watching.look("q")["nodes"]["3"].keys() == {"at"}
    watching.end("q", None, [])
