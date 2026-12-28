"""Where this add-on stands in ComfyUI to note what a prompt does.

ComfyUI has an official place for this, a `ProgressHandler`, which it tells when a
node starts, steps and ends. A new prompt begins with an empty list of them, so
ours is added in the call that begins one. ComfyUI offers nothing for the loading
of models and for what its cache drops: for those a function and a method of its
modules are stood in front of, and called as they were called.

A run never depends on any of this. What a ComfyUI doesn't have is left out, and
a part that raises once is not called again.
"""

import functools
import logging
import math
import time
import weakref
from collections.abc import Callable
from typing import Any

from .looking import Looker
from .profiling import Profiling, steps_of
from .watching import Held, Named, Watching

# A model's class is told only when it is ComfyUI's own.
OWN = "comfy."

# Where a prompt's extra_data says of how many steps it wants a close look. Not in `effect_comfy`, which is the ticket
# of a session: older versions turn a prompt away when that has something else in it.
PROFILE = "effect_comfy_profile"

# The GPU's memory is asked for no more often than this, in seconds, however short the nodes are.
GPU_EVERY = 0.25


def _kind_of(module: str, name: str) -> str:
    if module.startswith("comfy.model_base"):
        return "model"
    if name.startswith("CLIPVision"):
        # They look at pictures, and are in one file with the text encoders.
        return "other"
    if module.startswith(("comfy.text_encoders", "comfy.sd1_clip", "comfy.sdxl_clip", "comfy.clip_model")):
        return "clip"
    if module.startswith("comfy.") and ("vae" in f"{module}.{name}".lower() or "autoencod" in name.lower()):
        return "vae"
    return "other"


class Quietly:
    """Calls parts of the add-on so that nothing of theirs reaches ComfyUI, and counts how long that took."""

    def __init__(self, watching: Watching):
        self._watching = watching

    def __call__(self, part: str, work: Callable[..., Any], inner: bool = False) -> Callable[..., Any]:
        """`inner` is for what doesn't count by itself, such as what the other parts call, whose time has it in it."""
        watching, off = self._watching, self._watching.off

        @functools.wraps(work)
        def call(*arguments: Any) -> Any:
            if part in off:
                return None
            try:
                if inner:
                    return work(*arguments)
                # A prompt that ends in this call is going only before it, and one that begins only after it.
                prompt, began = watching.going(), time.thread_time()
                found = work(*arguments)
                prompt = prompt or watching.going()
                if prompt is not None:
                    prompt.own += time.thread_time() - began
                return found
            except Exception as error:
                off[part] = type(error).__name__
                logging.warning("effect-comfy-bridge no longer notes %s of a run: %s", part, error)
                return None

        return call


class Models:
    """What ComfyUI has loaded. For its worker thread only, which is the one that changes that."""

    def __init__(self, management: Any):
        self._management = management
        self._keys: weakref.WeakKeyDictionary[Any, int] = weakref.WeakKeyDictionary()
        self._next = 0

    def key(self, patcher: Any) -> int | None:
        model = getattr(patcher, "model", None)
        if model is None:
            return None
        key = self._keys.get(model)
        if key is None:
            self._next += 1
            key = self._keys[model] = self._next
        return key

    def held(self) -> list[Held]:
        found: dict[int, Held] = {}
        for loaded in self._management.current_loaded_models:
            patcher = loaded.model
            key = None if patcher is None else self.key(patcher)
            if key is None or key in found:
                continue
            kind = type(patcher.model)
            module = kind.__module__
            on_gpu = getattr(loaded.device, "type", "cpu") != "cpu"
            if on_gpu and getattr(patcher, "offload_device", None) == loaded.device:
                # With `--gpu-only` a model stays on the GPU when ComfyUI unloads it.
                continue
            found[key] = Held(
                key,
                Named(kind.__name__ if module.startswith(OWN) else None, _kind_of(module, kind.__name__)),
                str(loaded.device),
                # ComfyUI has worked it out by now. Asking for it could do that here.
                int(getattr(patcher, "size", 0) or 0),
                int(patcher.loaded_size()),
                bool(patcher.is_dynamic()) if hasattr(patcher, "is_dynamic") else False,
            )
        return list(found.values())


def _check_of(node: Any) -> str | None:
    """Whether the node's own code asks to run every time, or could not say whether something changed."""
    said = node.get("is_changed")
    if isinstance(said, float) and math.isnan(said):
        return "failed"
    if isinstance(said, (list, tuple)) and any(isinstance(each, float) and math.isnan(each) for each in said):
        return "always"
    return None


def _is_found_again(key: Any) -> bool:
    """Whether ComfyUI can find a result by this key. It can't when a node before it runs every time: the key then has
    something in it that equals nothing, not even itself."""
    if isinstance(key, (tuple, frozenset)):
        return all(_is_found_again(each) for each in key)
    if isinstance(key, float):
        return not math.isnan(key)
    return key is None or isinstance(key, (str, bytes, int))


def watch(queue: Any) -> Watching:
    """Has `Watching` told of every prompt from now on. ComfyUI's modules are only here."""
    import comfy.model_management as management
    import execution
    from comfy_execution import progress, utils

    watching = Watching()
    quietly = Quietly(watching)
    models = Models(management)
    ram = _ram_of(management)
    looker = Looker(watching, ram)
    gpu = _gpu_of(management)
    profiling: Profiling | None = None

    def executor() -> Any:
        return None

    def results_of() -> Any:
        found = getattr(getattr(executor(), "caches", None), "outputs", None)
        # A workflow that a node runs in an executor of its own has no keys here, and since 0.48 asking for one raises.
        return found if getattr(found, "initialized", True) else None

    held = quietly("models", models.held, inner=True)

    def key_of(node_id: str) -> int | None:
        keys = getattr(results_of(), "cache_key_set", None)
        key = None if keys is None else keys.get_data_key(node_id)
        if key is None:
            return None
        number = hash(key)
        # That of a NaN is its place in the memory, where another one can be later.
        return None if watching.has_dropped(number) and not _is_found_again(key) else number

    def present() -> set[int] | None:
        kept = getattr(results_of(), "cache", None)
        return None if kept is None else {hash(key) for key in list(kept)}

    result_of = quietly("results", key_of, inner=True)
    results = quietly("results", present, inner=True)

    class Noting(progress.ProgressHandler):
        def __init__(self, prompt_id: str, dynprompt: Any):
            super().__init__("effect_comfy")
            self._prompt = prompt_id
            self._dynprompt = dynprompt

        def start_handler(self, node_id: str, state: Any, prompt_id: str) -> None:
            started(prompt_id, node_id, self._dynprompt)

        def update_handler(
            self, node_id: str, value: float, max_value: float, state: Any, prompt_id: str, image: Any = None
        ) -> None:
            stepped(prompt_id, node_id, value)
            looked(prompt_id, node_id, value, max_value)

        def pending_handler(self, node_id: str, state: Any, prompt_id: str) -> None:
            pending(prompt_id, node_id)

        def finish_handler(self, node_id: str, state: Any, prompt_id: str) -> None:
            looked_at(prompt_id, node_id)
            finished(prompt_id, node_id)

        def reset(self) -> None:
            ended(self._prompt)

    @functools.partial(quietly, "nodes")
    def started(prompt_id: str, node_id: str, dynprompt: Any) -> None:
        # Again for each node: the one before may have run a workflow of its own, on another thread.
        looker.wake()
        if not dynprompt.has_node(node_id):
            # Before 0.48 such a workflow takes the place of the prompt around it, whose other nodes come here then.
            return
        check = _check_of(dynprompt.get_node(node_id))
        watching.start(prompt_id, node_id, result_of(node_id), check, held())

    @functools.partial(quietly, "nodes")
    def stepped(prompt_id: str, node_id: str, value: float) -> None:
        watching.step(prompt_id, node_id, value)

    @functools.partial(quietly, "nodes")
    def pending(prompt_id: str, node_id: str) -> None:
        watching.pending(prompt_id, node_id)

    @functools.partial(quietly, "nodes")
    def finished(prompt_id: str, node_id: str) -> None:
        # ComfyUI says it too of a node whose result it had, and that one did not run.
        ran = watching.finish(prompt_id, node_id, held())
        measured(prompt_id, node_id if ran else None)

    measured_at = 0.0

    @functools.partial(quietly, "memory", inner=True)
    def measured(prompt_id: str, node_id: str | None) -> None:
        nonlocal measured_at
        now = watching.clock()
        prompt = watching.going()
        if gpu is not None and prompt is not None and prompt.id == prompt_id and now - measured_at >= GPU_EVERY:
            measured_at = now
            watching.free(prompt, "gpu", *gpu(), node_id)

    # By itself, so that a run ends here too when its nodes are no longer noted.
    @functools.partial(quietly, "ends")
    def noted(prompt_id: str) -> None:
        watching.end(prompt_id, results(), held())

    def ended(prompt_id: str) -> None:
        noted(prompt_id)
        looked_through(prompt_id)

    # `inner`, though nothing is around them: they wait until the GPU is done with a step, which PyTorch does by asking
    # again and again. That would count as time that the add-on took, and the rest of the notes would end over it.
    @functools.partial(quietly, "profile", inner=True)
    def looks(prompt_id: str) -> None:
        nonlocal profiling
        running = list(getattr(queue, "currently_running", {}).values())
        extra = next((item[3] for item in running if item[1] == prompt_id), None)
        steps = steps_of(extra.get(PROFILE)) if isinstance(extra, dict) else 0
        prompt = watching.going()
        if steps > 0 and profiling is None:
            import torch

            profiling = Profiling(torch, lambda: ram()[0], watching.clock, each_pass)
        if profiling is not None and prompt is not None and prompt.id == prompt_id:
            profiling.begin(prompt, steps)

    def each_pass(work: Callable[[], None]) -> Callable[[], None]:
        return _before_each_pass(quietly("profile", work, inner=True))

    @functools.partial(quietly, "profile", inner=True)
    def looked(prompt_id: str, node_id: str, value: float, most: float) -> None:
        if profiling is not None:
            profiling.step(prompt_id, node_id, value, most)

    @functools.partial(quietly, "profile", inner=True)
    def looked_away() -> None:
        if profiling is not None:
            profiling.loads()

    @functools.partial(quietly, "profile", inner=True)
    def looked_at(prompt_id: str, node_id: str) -> None:
        if profiling is not None:
            profiling.finish(prompt_id, node_id)

    @functools.partial(quietly, "profile", inner=True)
    def looked_through(prompt_id: str) -> None:
        if profiling is not None:
            profiling.end(prompt_id)

    @functools.partial(quietly, "nodes")
    def begun(prompt_id: str, dynprompt: Any) -> None:
        watching.begin(prompt_id)
        progress.add_progress_handler(Noting(prompt_id, dynprompt))
        looker.wake()

    reset_progress_state = execution.reset_progress_state

    @functools.wraps(reset_progress_state)
    def begin(prompt_id: str, dynprompt: Any, *arguments: Any, **options: Any) -> Any:
        given = reset_progress_state(prompt_id, dynprompt, *arguments, **options)
        begun(prompt_id, dynprompt)
        looks(prompt_id)
        return given

    load_models_gpu = management.load_models_gpu

    @functools.partial(quietly, "models")
    def asked() -> Any:
        node = utils.get_executing_context()
        if node is None:
            return None
        began = watching.clock()
        watching.loads(node.prompt_id, node.node_id, began)
        return (node.prompt_id, node.node_id, began, models.held())

    @functools.partial(quietly, "models")
    def loaded(before: Any, arguments: tuple[Any, ...], options: dict[str, Any]) -> None:
        wanted = arguments[0] if arguments else options.get("models")
        prompt_id, node_id, began, was = before
        keys = [models.key(each) for each in wanted] if isinstance(wanted, (list, tuple, set)) else []
        watching.load(prompt_id, node_id, began, [key for key in keys if key is not None], was, models.held())

    @functools.wraps(load_models_gpu)
    def load(*arguments: Any, **options: Any) -> Any:
        looked_away()
        before = asked()
        if before is None:
            return load_models_gpu(*arguments, **options)
        looker.timed = True
        try:
            return load_models_gpu(*arguments, **options)
        finally:
            loaded(before, arguments, options)
            looker.timed = False
            looker.timed_until = watching.clock()

    empty = execution.PromptExecutor.reset

    @functools.partial(quietly, "results")
    def emptied(of: Any) -> None:
        nonlocal executor
        # The first is ComfyUI's own. A node can make another, to run a workflow of its own.
        if executor() in (None, of):
            executor = weakref.ref(of)
            watching.emptied()

    @functools.wraps(empty)
    def reset(of: Any, *arguments: Any, **options: Any) -> Any:
        given = empty(of, *arguments, **options)
        emptied(of)
        return given

    execution.PromptExecutor.reset = reset
    management.load_models_gpu = load
    execution.reset_progress_state = begin

    if not hasattr(progress, "clear_progress_state"):
        # Before 0.48 nothing says that a prompt is over but that the worker asks for the next one.
        get = queue.get

        @functools.wraps(get)
        def next_prompt(*arguments: Any, **options: Any) -> Any:
            going = watching.going()
            if going is not None:
                ended(going.id)
            return get(*arguments, **options)

        queue.get = next_prompt

    return watching


def _before_each_pass(work: Callable[[], None]) -> Callable[[], None]:
    """Has `work` called each time that a sampler is about to go through a model, until what this gives is called."""
    from comfy.model_base import BaseModel

    apply_model = BaseModel.apply_model

    @functools.wraps(apply_model)
    def apply(*arguments: Any, **options: Any) -> Any:
        work()
        return apply_model(*arguments, **options)

    BaseModel.apply_model = apply

    def undo() -> None:
        # Whoever stands in front of it by now goes on calling this one, which does nothing more by itself.
        if BaseModel.apply_model is apply:
            BaseModel.apply_model = apply_model

    return undo


def _ram_of(management: Any) -> Callable[[], tuple[int, int]]:
    """How much of the computer's memory is free, as ComfyUI counts it, and how much there is."""
    try:
        # It knows the limit of a container.
        from comfy.system_memory import virtual_memory_available as free
    except ImportError:
        import psutil

        def free() -> int:
            return psutil.virtual_memory().available

    total = int(management.total_ram * 1024 * 1024)
    return lambda: (int(free()), total)


def _gpu_of(management: Any) -> Callable[[], tuple[int, int]] | None:
    """How much of the GPU's memory is free, and how much there is. For ComfyUI's worker thread, where ComfyUI
    asks for it too: from another thread it can spoil the capture of a CUDA graph."""
    import torch

    device = management.get_torch_device()
    if getattr(device, "type", "") != "cuda":
        return None

    def gpu() -> tuple[int, int]:
        free, total = torch.cuda.mem_get_info(device)
        return int(free), int(total)

    return gpu
