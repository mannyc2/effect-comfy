"""A thread that looks at what ComfyUI's worker is busy with, some times a second.

With DynamicVRAM ComfyUI says that a model is loaded before it has read any of it:
the weights come in while the first steps run. No call takes as long as that, so
how long it took shows only in where the worker is. Looking from another thread
also puts nothing in the way of a run, and tells of a node that says nothing.

Only names of files and functions are looked at. A frame has the tensors of its
function, and when that returns, whoever still holds the frame is the one that
frees them. On a GPU that must not be this thread: with DynamicVRAM it has aborted
ComfyUI ("CUDA error: invalid argument"). So no frame is ever held where Python
could go on with another thread, see `codes_of`.
"""

import logging
import re
import sys
import threading
import time
from collections.abc import Callable, Iterable
from itertools import accumulate, chain, islice, repeat, takewhile
from operator import attrgetter, itemgetter
from types import CodeType, FrameType

from .watching import Prompt, Watching

EVERY = 0.05

# The computer's memory changes more slowly, and asking for it takes longer.
RAM_EVERY = 1.0

# More than this of a run for ourselves is too much, once it is more than a moment.
MOST = 0.01
MOMENT = 0.05

DEEPEST = 100

# What the worker is busy with, by file and function. The first that fits counts,
# from the innermost function outwards. `waits` counts only when nothing further
# out says what for.
#
# - `reads`: makes a model from its file.
# - `moves`: puts a model, or a part of it, where it computes.
# - `casts`: gets the weights for a layer that is about to run. They come from the
#   computer's memory, or from the file, when they are not on the GPU yet.
# - `waits`: for an answer from elsewhere. A file that comes over HTTP looks like
#   any other answer, so `downloads` is only what can be nothing else.
PLACES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(pattern), what)
    for pattern, what in [
        # Not all of `huggingface_hub`, which also asks models, nor of `torch.hub`, which also runs what it fetched.
        (r"/huggingface_hub/(?:file_download|_snapshot_download)\.py:", "downloads"),
        (r"/(?:torch/hub\.py:download_url_to_file|urllib/request\.py:urlretrieve)$", "downloads"),
        (r"/(?:requests|urllib3|httpx|httpcore)/|/(?:urllib/request|http/client)\.py:", "waits"),
        # Not the rest of `_dynamo`: a model that has been compiled runs through it too.
        (r"/torch/_dynamo/(?:convert_frame|symbolic_convert)\.py:", "compiles"),
        (r"/subprocess\.py:", "program"),
        # The same files save, too.
        (r"/safetensors/\w+\.py:load", "reads"),
        (r"/torch/serialization\.py:_?(?:legacy_)?load$", "reads"),
        (r"/comfy/utils\.py:(?:load_torch_file|load_safetensors)$", "reads"),
        (r"/comfy/ops\.py:(?:cast_|resolve_cast|materialize_meta)", "casts"),
        (r"/comfy/model_management\.py:(?:load_models?_gpu|free_memory|unload_all_models)$", "moves"),
        (
            r"/comfy/model_patcher\.py:(?:load|partially_load|partially_unload|detach|patch_model|unpatch_model)$",
            "moves",
        ),
        (r"/comfy_aimdo/", "casts"),
        (r"/comfy/sd\.py:load_", "reads"),
        (r"/comfy/(?:controlnet|clip_vision|lora|diffusers_load)\.py:load_", "reads"),
    ]
]

# Beyond this is ComfyUI's own loop.
OUTSIDE = re.compile(r"/(?:comfy_)?execution\.py:")
# Where an event loop has nothing to do, on Windows too.
WAITING = re.compile(r"/(?:selectors\.py:select|asyncio/windows_events\.py:_poll)$")


def codes_of(worker: int, frames: Callable[[], dict[int, FrameType]] = sys._current_frames) -> list[CodeType]:
    """The functions that a thread is in, the innermost first.

    Python goes on with another thread only between two of its own instructions, and the call of `list` is one. What it
    goes through is all written in C, gets the first frame only then, and lets go of the last one before the call is
    over. So the worker can't return from a function meanwhile. A loop here, a name for a frame, or `frames` written in
    Python would undo that.
    """
    first = map(itemgetter(worker), islice(iter(frames, None), 1))
    try:
        # The first frame, and then each time the one that called it.
        return list(
            map(
                attrgetter("f_code"),
                takewhile(bool, islice(accumulate(chain(first, repeat("f_back")), getattr), DEEPEST)),
            )
        )
    except KeyError:
        return []


class Places:
    """What a stack says of what its thread is busy with. It remembers each function."""

    def __init__(self) -> None:
        # What is known of a function: what it is busy with, and whether it is ComfyUI's
        # loop, or waits.
        self._known: dict[tuple[str, str], tuple[str | None, bool, bool]] = {}

    def _about(self, code: CodeType) -> tuple[str | None, bool, bool]:
        key = (code.co_filename, code.co_name)
        known = self._known.get(key)
        if known is None:
            name = ":".join(key).replace("\\", "/")
            what = next((what for pattern, what in PLACES if pattern.search(name)), None)
            known = (what, OUTSIDE.search(name) is not None, WAITING.search(name) is not None)
            if len(self._known) < 20_000:
                self._known[key] = known
        return known

    def of(self, codes: Iterable[CodeType]) -> str | None:
        """None when it is the node's own work, or nothing that has a name here."""
        found = None
        for depth, code in enumerate(codes):
            what, is_outside, is_waiting = self._about(code)
            if what == "waits" or (is_waiting and depth == 0):
                found = "waits"
            elif what is not None:
                return what
            if is_outside:
                break
        return found


def bytes_read() -> int | None:
    """What this process has read from the disk so far, memory maps included. Only Linux tells."""
    try:
        with open("/proc/self/io", encoding="ascii") as told:
            for line in told:
                if line.startswith("read_bytes:"):
                    return int(line.split()[1])
    except (OSError, ValueError):
        pass
    return None


class Looker:
    def __init__(
        self,
        watching: Watching,
        ram: Callable[[], tuple[int, int]] | None = None,
        frames: Callable[[], dict[int, FrameType]] = sys._current_frames,
        read: Callable[[], int | None] = bytes_read,
    ):
        self._watching = watching
        self._ram = ram
        self._frames = frames
        self._read = read
        self._places = Places()
        self._going = threading.Event()
        self._thread: threading.Thread | None = None
        self._worker = 0
        # While ComfyUI is in a call that is timed itself, and when the last one ended.
        self.timed = False
        self.timed_until = 0.0
        # What it saw last, and when it looked.
        self._last: tuple[Prompt, str, str | None] | None = None
        self._looked = 0.0
        self._bytes: tuple[int, float] | None = None
        self._ram_at = float("-inf")

    def wake(self) -> None:
        """On the worker's thread: a prompt begins, or a node."""
        self._worker = threading.get_ident()
        if self._thread is None:
            self._thread = threading.Thread(target=self._run, name="effect-comfy-looks", daemon=True)
            self._thread.start()
        self._going.set()

    def _run(self) -> None:
        while True:
            self._going.wait()
            try:
                self._watch()
            except Exception as error:
                self._watching.off["places"] = type(error).__name__
                logging.warning("effect-comfy-bridge no longer looks at what ComfyUI is busy with: %s", error)
                return

    def _watch(self) -> None:
        """Until no prompt is going on."""
        while (prompt := self._watching.going()) is not None:
            if prompt.unseen:
                # What it saw last says nothing of what comes after.
                self._last = self._bytes = None
                self._looked = self._watching.clock()
                time.sleep(EVERY)
                continue
            began = time.thread_time()
            now = self._watching.clock()
            self.tick(prompt, now)
            took = time.thread_time() - began
            prompt.own += took
            if prompt.own > MOMENT and prompt.own > MOST * (now - prompt.at):
                prompt.unseen = True
            time.sleep(EVERY)
        self._last = None
        self._bytes = None
        self._going.clear()
        # One may have begun since.
        if self._watching.going() is not None:
            self._going.set()

    def tick(self, prompt: Prompt, now: float) -> None:
        busy = self._watching.busy()
        what = None
        if busy is not None and not self.timed:
            what = self._places.of(codes_of(self._worker, self._frames))
            # The worker may have gone on between the two.
            if self._watching.busy() != busy:
                return
        self._note(busy, what, now)
        read = self._read()
        if busy is not None and read is not None and self._bytes is not None:
            node = busy[0].nodes.get(busy[1])
            before, at = self._bytes
            if node is not None and read > before:
                node.read += read - before
                node.reading += max(0.0, now - max(at, node.at))
        self._bytes = None if read is None else (read, now)
        if self._ram is not None and now - self._ram_at >= RAM_EVERY:
            self._ram_at = now
            of, node_id = (prompt, None) if busy is None else busy
            self._watching.free(of, "ram", *self._ram(), node_id)

    def _note(self, busy: tuple[Prompt, str] | None, what: str | None, now: float) -> None:
        """What was seen counts from the last look on, or from when its node began if that was later: a node can have
        waited since it began, while others ran."""
        last, looked, self._looked = self._last, self._looked, now
        if last is not None:
            before, node_id, was = last
            node = before.nodes.get(node_id)
            # The node of the last look is over: what it did then, it did to its end.
            if node is not None and node.ended is not None and was is not None and node.ended > looked:
                self._watching.spent(before, node_id, was, looked, node.ended)
        if busy is None:
            self._last = None
            return
        prompt, node_id = busy
        node = prompt.nodes.get(node_id)
        since = max(now if node is None else node.at, self.timed_until, looked)
        if what == "waits" and (last is None or last[:2] != busy):
            # ComfyUI's own loop looks like this for a moment between two nodes.
            what = None
        if what is not None:
            self._watching.spent(prompt, node_id, what, since, now)
        if what == "waits":
            self._watching.waited(since, now)
        self._last = (prompt, node_id, what)
