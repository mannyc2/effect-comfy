"""A close look at a few steps of a sampler: every operation that the GPU ran in them, when a prompt asks for it.

PyTorch's own profiler does the looking. It is on for two steps as a rule, which
costs a few hundredths of a second. A prompt that asks for nothing doesn't
even have it imported.

Everything here is on ComfyUI's worker thread but `_read`, which is on a thread of
its own once the prompt is over. The profiler is asked for no shapes: it would hold
tensors for them, and a tensor that is let go on another thread can end ComfyUI.
Nor is it noted which part of the model an operation is for. PyTorch tells that only
to hooks on every module, and what `torch.compile` makes while there are any stays
badly compiled after they are gone.
"""

import logging
import re
import sys
import threading
import time
import warnings
from collections import Counter, deque
from collections.abc import Callable, Iterable
from typing import Any

# How many steps may be asked for. A whole run would take hundreds of MB.
MAX_STEPS = 4

# How often a sampler may go through the model meanwhile. Tiles and long videos can take a hundred times for one step.
# Sixteen came to 344,000 events of a large model: 420 MB, and 0.9 seconds to end it.
MAX_PASSES = 16

# How many operations are told one by one, for a timeline.
MAX_EACH = 10_000

# In how many prompts what was seen is kept. Whoever asks does so when the prompt ends.
KEPT = 4

# With less of the computer's memory free than this, it doesn't look: each event takes about a KB until it is read.
NEEDED = 1536 * 1024 * 1024

# Who may name an operation. A custom node can call its own after anything.
KNOWN = re.compile(
    r"^(?:aten|torchvision|torchao|comfy|comfy_aimdo|comfy_kitchen|sageattention\w*|xformers|flash_attn\w*|bitsandbytes)"
    r"::\w[\w.]*$"
)

SAMPLERS, MODELS = "/comfy/samplers.py", "/comfy/model_base.py"


def steps_of(asked: Any) -> int:
    """How many steps a prompt asks for: 0 when it asks for none, or for what is no number."""
    if isinstance(asked, bool) or not isinstance(asked, int) or asked < 1:
        return 0
    return min(asked, MAX_STEPS)


def innermost(*files: str) -> str:
    """The one of these files that this thread was in last, on its way here, or nothing."""
    frame = sys._getframe(1)
    while frame is not None:
        at = frame.f_code.co_filename.replace("\\", "/")
        found = next((file for file in files if at.endswith(file)), None)
        if found is not None:
            return found
        frame = frame.f_back
    return ""


def _off(torch: Any) -> None:
    """PyTorch waits for the GPU before it ends its profiler, and so leaves it on when the GPU has failed."""
    if torch.autograd._profiler_enabled():
        torch.autograd._disable_profiler()


class Look:
    """One look, from its start to what was seen."""

    def __init__(self, torch: Any, node: str, step: float, most: float, clock: Callable[[], float]):
        from torch.profiler import ProfilerActivity, profile

        # `last` is the step that the node told of last, out of `most`.
        self.node, self.step, self.last, self.most = node, step, step, most
        self.passes = 0
        self._torch, self._clock = torch, clock
        torch.cuda.synchronize()
        self._profile = profile(activities=[ProfilerActivity.CPU, ProfilerActivity.CUDA])
        try:
            with warnings.catch_warnings():
                # It says in ComfyUI's log that it forgets what it saw before.
                warnings.simplefilter("ignore")
                self._profile.start()
        except BaseException:
            _off(torch)
            raise
        self.at, self._ns = clock(), time.time_ns()
        self.until = self.at

    def stop(self) -> None:
        """Once only: PyTorch gives an empty result the second time, which ends Python when it is read."""
        profile, self._profile = self._profile, None
        if profile is None:
            return
        try:
            self._torch.cuda.synchronize()
            self.until = self._clock()
            profile.stop()
        finally:
            _off(self._torch)
        self._result = profile.profiler.kineto_results

    def read(self, began: float) -> dict[str, Any]:
        """What was seen, as JSON has it, with the times of the prompt that began at `began`."""
        result, self._result = self._result, None
        found = summed(result.events(), self._ns, round((self.until - self.at) * 1e9))
        if not found["ops"]:
            # PyTorch goes on without the GPU's events when it can't get at them.
            raise RuntimeError("it saw nothing on the GPU")
        return {
            "node": self.node,
            "steps": self.last - self.step,
            "at": round((self.at - began) * 1000, 1),
            "ms": round((self.until - self.at) * 1000, 1),
            **found,
        }


def _lasted(times: Iterable[tuple[int, int]]) -> int:
    """How long at least one of them went on."""
    all_of_it, until = 0, 0
    for start, end in sorted(times):
        if end > until:
            all_of_it += end - max(start, until)
            until = end
    return all_of_it


def _said(name: str, called: str | None) -> str:
    if name.startswith("Memcpy"):
        if _is_arrival(name):
            return "copy to the GPU"
        return "copy from the GPU" if "DtoH" in name else "copy"
    if called is not None and KNOWN.match(called):
        return called
    # What `torch.compile` made has no operation behind it.
    return "compiled" if name.startswith("triton_") else "other"


def _is_arrival(name: str) -> bool:
    return name.startswith("Memcpy") and "HtoD" in name


def _is_move(name: str) -> bool:
    # A copy within the GPU is work of its own, and waits for nothing from elsewhere.
    return name.startswith("Memcpy") and "DtoD" not in name


def summed(events: Iterable[Any], began: int, length: int) -> dict[str, Any]:
    """What PyTorch's events come to. `began` is when the look began and `length` how long it went on, in nanoseconds.

    PyTorch says what kind of event one is only from 2.12 on, so it is told by where it was and by its name.
    """
    calls: dict[int, str] = {}
    ran: list[tuple[int, int, str, int, int]] = []
    for event in events:
        name = event.name()
        if event.device_type().name == "CUDA":
            if not event.is_user_annotation():
                start = event.start_ns()
                of = (event.device_index(), event.linked_correlation_id())
                ran.append((start, start + event.duration_ns(), name, *of))
        elif "::" in name:
            calls[event.correlation_id()] = name

    # With several GPUs, the one that computed the longest. The others are to it what the rest of the computer is.
    longest: Counter[int] = Counter()
    for start, end, name, device, _ in ran:
        longest[device] += 0 if _is_move(name) else end - start
    main = longest.most_common(1)[0][0] if longest else 0
    ran = sorted(each for each in ran if each[3] == main)

    sums: dict[str, list[int]] = {}
    names: dict[str, int] = {}
    each: list[list[float]] = []
    for start, end, name, _, called in ran:
        operation = _said(name, calls.get(called))
        of = sums.setdefault(operation, [0, 0])
        of[0] += 1
        of[1] += end - start
        if len(each) < MAX_EACH:
            index = names.setdefault(operation, len(names))
            each.append([index, round((start - began) / 1000, 1), round((end - start) / 1000, 1)])

    # Copies can go on beside each other, and beside what the GPU computes.
    computes = _lasted((start, end) for start, end, name, _, _ in ran if not _is_move(name))
    arrives = _lasted((start, end) for start, end, name, _, _ in ran if _is_arrival(name))
    either = _lasted((start, end) for start, end, name, _, _ in ran if _is_arrival(name) or not _is_move(name))
    busy = _lasted((start, end) for start, end, _, _, _ in ran)
    return {
        "computes": _ms(computes),
        "moves": _ms(busy - computes),
        "waits": _ms(max(0, length - busy)),
        "arrives": _ms(arrives),
        "stalls": _ms(either - computes),
        "ops": [
            [operation, count, _ms(took)]
            for operation, (count, took) in sorted(sums.items(), key=lambda one: -one[1][1])
        ],
        "names": list(names),
        "each": each,
        "more": len(ran) - len(each),
    }


def _ms(nanoseconds: int) -> float:
    return round(nanoseconds / 1e6, 2)


class Profiling:
    """Looks once in each prompt that asks for it, at the first sampler that takes more than one step.

    `each_pass` has something called before each time that a sampler goes through the model, until what it gives
    back is called.
    """

    def __init__(
        self,
        torch: Any,
        free: Callable[[], int],
        clock: Callable[[], float],
        each_pass: Callable[[Callable[[], None]], Callable[[], None]],
    ):
        self._torch, self._free, self._clock, self._each_pass = torch, free, clock, each_pass
        self._prompt: Any = None
        self._steps = 0
        self._thread = 0
        # The look that goes on now, and the one that waits to be read.
        self._look: Look | None = None
        self._seen: Look | None = None
        self._kept: deque[Any] = deque()

    def begin(self, prompt: Any, steps: int) -> None:
        # One before it may never have said that it ended. With `--max-concurrent-workflows` it may also wait for its
        # sampler still, and goes on waiting unless this one asks too.
        if steps > 0 or self._look is not None or self._seen is not None:
            self._over()
        if steps > 0:
            # A profiler can only be ended where it was begun, and the end of a prompt is told on this thread.
            self._prompt, self._steps, self._thread = prompt, steps, threading.get_ident()
            prompt.profile = {"missing": "steps"}

    def step(self, prompt_id: str, node_id: str, value: float, most: float) -> None:
        """A node says how far it is. The model comes in with the first step, so the look begins after that."""
        look = self._look
        if self._prompt is None or self._prompt.id != prompt_id or threading.get_ident() != self._thread:
            return
        # Many a node counts something else as steps, and some models count their blocks.
        if self._seen is not None or innermost(SAMPLERS, MODELS) != SAMPLERS:
            return
        if look is None:
            if 1 <= value < most:
                self._start(node_id, value, most)
        elif look.node == node_id:
            if value < look.last or most != look.most:
                # Another sampler, within this one or after it. Who can say how many steps that was?
                self._cut("stopped")
                return
            look.last = value
            # Two steps can be one too many where one goes through the model often. Some samplers tell of one step
            # more than once.
            is_enough = value >= look.step + self._steps or value >= most or look.passes * 2 > MAX_PASSES
            if value > look.step and is_enough:
                self._stop()

    def _start(self, node_id: str, value: float, most: float) -> None:
        missing = self._missing()
        self._prompt.profile = {"missing": missing or "failed"}
        if missing is not None:
            self._prompt = None
            return
        self._undo = self._each_pass(self.passed)
        try:
            self._look = Look(self._torch, node_id, value, most, self._clock)
        except BaseException:
            self._undo()
            raise

    def _missing(self) -> str | None:
        torch = self._torch
        # PyTorch for AMD calls its GPUs `cuda` too.
        if torch.version.cuda is None or not torch.cuda.is_available() or not torch.autograd.kineto_available():
            return "gpu"
        if torch.autograd._profiler_enabled():
            return "busy"
        return "memory" if self._free() < NEEDED else None

    def passed(self) -> None:
        """A sampler is about to go through the model."""
        look = self._look
        if look is not None and threading.get_ident() == self._thread:
            look.passes += 1
            if look.passes > MAX_PASSES:
                self._cut("large")

    def loads(self) -> None:
        """Models are about to be loaded. Outside of a sampler that is for what comes after it, also when the node
        went on after an error in it."""
        if self._look is not None and threading.get_ident() == self._thread and not innermost(SAMPLERS):
            self._cut("stopped")

    def finish(self, prompt_id: str, node_id: str) -> None:
        look = self._look
        if look is not None and look.node == node_id and self._prompt.id == prompt_id:
            self._cut("stopped")

    def end(self, prompt_id: str) -> None:
        if self._prompt is not None and self._prompt.id == prompt_id:
            self._over()

    def _stop(self) -> None:
        look, self._look = self._look, None
        self._undo()
        look.stop()
        # Before 0.48 ComfyUI tells its clients of the end of a prompt before anyone tells it here.
        self._prompt.reading = threading.Event()
        self._seen, self._prompt.profile = look, {"missing": "unread"}

    def _cut(self, why: str) -> None:
        """Ends a look of which nobody can say how many steps it saw. This prompt gets no other."""
        prompt, self._prompt = self._prompt, None
        look, self._look = self._look, None
        self._undo()
        look.stop()
        prompt.profile = {"missing": why}

    def _over(self) -> None:
        """The prompt is over. What was seen is read only now, as that takes Python's lock from whoever runs."""
        if self._look is not None:
            self._cut("stopped")
        prompt, self._prompt = self._prompt, None
        look, self._seen = self._seen, None
        if look is not None:
            self._kept.append(prompt)
            if len(self._kept) > KEPT:
                self._kept.popleft().profile = None
            threading.Thread(target=_read, args=(look, prompt), name="effect-comfy-reads", daemon=True).start()


def _read(look: Look, prompt: Any) -> None:
    try:
        prompt.profile = look.read(prompt.at)
    except Exception as error:
        prompt.profile = {"missing": "failed"}
        logging.warning("effect-comfy-bridge could not read what PyTorch's profiler saw: %s", error)
    finally:
        prompt.reading.set()
