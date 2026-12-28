"""Where the add-on stands in ComfyUI, on a ComfyUI that is only as much as it touches there."""

import gc
import sys
import threading
import time
import weakref
from types import ModuleType, SimpleNamespace

import pytest
import torch

from bridge import hooks
from bridge.hooks import _before_each_pass, watch
from bridge.looking import Looker

MB = 1024 * 1024
CPU = torch.device("cpu")


class ProgressHandler:
    def __init__(self, name):
        self.name = name


class Flux:
    __module__ = "comfy.model_base"


class Mine:
    __module__ = "custom_nodes.mine"


class Patcher:
    def __init__(self, model, size=64 * MB):
        self.model, self.size, self.there = model, size, 0

    def loaded_size(self):
        return self.there


class Loaded:
    def __init__(self, patcher):
        self.model, self.device = patcher, CPU


class Cache:
    def __init__(self):
        self.cache = {}
        self.cache_key_set = SimpleNamespace(get_data_key=lambda node: ("key", node))


class PromptExecutor:
    def __init__(self, *arguments):
        self.arguments = arguments
        self.reset()

    def reset(self):
        self.caches = SimpleNamespace(outputs=Cache())


class Queue:
    def get(self, timeout=None):
        return ("a prompt", timeout)


class ComfyUI:
    def __init__(self, monkeypatch, says_the_end=True):
        self.handlers, self.executing, self.is_changed, self.queue, self.loaded = {}, None, {}, Queue(), []
        self.management = self._module(monkeypatch, "comfy.model_management")
        self.management.current_loaded_models = self.loaded
        self.management.total_ram = 8
        self.management.get_torch_device = lambda: CPU
        self.management.load_models_gpu = self._load
        self.memory = self._module(monkeypatch, "comfy.system_memory")
        self.memory.virtual_memory_available = lambda: 5 * MB
        self.execution = self._module(monkeypatch, "execution")
        # Of its own, since the add-on puts a method in it.
        self.execution.PromptExecutor = type("PromptExecutor", (PromptExecutor,), {})
        self.execution.reset_progress_state = lambda prompt, dynprompt, client=None: self.handlers.clear()
        progress = self._module(monkeypatch, "comfy_execution.progress")
        progress.ProgressHandler = ProgressHandler
        progress.add_progress_handler = lambda handler: self.handlers.update({handler.name: handler})
        if says_the_end:
            progress.clear_progress_state = lambda prompt: None
        self.says_the_end = says_the_end
        utils = self._module(monkeypatch, "comfy_execution.utils")
        utils.get_executing_context = lambda: self.executing

    def _module(self, monkeypatch, name):
        package, _, last = name.rpartition(".")
        module = ModuleType(name)
        if package:
            if package not in sys.modules:
                monkeypatch.setitem(sys.modules, package, ModuleType(package))
            monkeypatch.setattr(sys.modules[package], last, module, raising=False)
        monkeypatch.setitem(sys.modules, name, module)
        return module

    def _load(self, models, memory_required=0):
        for patcher in models:
            patcher.there = patcher.size
            if all(each.model is not patcher for each in self.loaded):
                self.loaded.insert(0, Loaded(patcher))
        return "loaded"

    def start(self):
        self.watching = watch(self.queue)
        self.executor = self.execution.PromptExecutor("ram", {"lru": 0})
        return self

    def tell(self, what, *arguments):
        for handler in self.handlers.values():
            getattr(handler, what)(*arguments)

    def run(self, prompt, **nodes):
        """A prompt as ComfyUI's worker runs it. Each node is what it does, or None when its result is there."""
        found = {}
        known = set(nodes)
        dynprompt = SimpleNamespace(
            has_node=known.__contains__,
            get_node=lambda node: {"is_changed": self.is_changed.get(node)} if node in known else raises(),
        )
        self.execution.reset_progress_state(prompt, dynprompt, "client")
        for node, work in nodes.items():
            if work is None:
                self.tell("finish_handler", node, {}, prompt)
                continue
            self.executing = SimpleNamespace(prompt_id=prompt, node_id=node)
            self.tell("start_handler", node, {}, prompt)
            found[node] = work()
            self.tell("update_handler", node, 1, 1, {}, prompt)
            self.tell("finish_handler", node, {}, prompt)
            self.executing = None
        kept = self.executor.caches.outputs.cache
        kept.clear()
        kept.update({("key", node): None for node in nodes})
        if self.says_the_end:
            self.tell("reset")
        return found

    def inside(self, prompt, **nodes):
        """What a node does that runs a workflow of its own, in an executor and on a thread of its own."""

        def work():
            own, handlers = self.executor, dict(self.handlers)
            # ComfyUI's cache has keys for the prompts of its own executor, and raises for any other.
            cache, keys = own.caches.outputs, own.caches.outputs.cache_key_set
            cache.initialized, cache.cache_key_set = False, SimpleNamespace(get_data_key=raises)
            self.executor = self.execution.PromptExecutor()
            thread = threading.Thread(target=self.run, args=(prompt,), kwargs=nodes)
            thread.start()
            thread.join()
            cache.initialized, cache.cache_key_set = True, keys
            self.executor = own
            if self.says_the_end:
                # Before 0.48 the workflow takes the place of the prompt around it, and stays there.
                self.handlers = handlers

        return work

    def load(self, patcher):
        return lambda: self.management.load_models_gpu([patcher], memory_required=1)

    def look(self, prompt):
        return self.watching.look(prompt)


@pytest.fixture
def comfyui(monkeypatch):
    return ComfyUI(monkeypatch)


def test_a_run_is_noted_and_gets_what_it_would_have(comfyui):
    comfyui.start()
    assert comfyui.executor.arguments == ("ram", {"lru": 0})
    assert comfyui.run("p", n=comfyui.load(Patcher(Flux()))) == {"n": "loaded"}
    found = comfyui.look("p")
    assert (found["state"], found["off"], list(found["nodes"])) == ("ended", [], ["n"])
    (load,) = found["loads"]
    assert (load["model"], load["kind"], load["was"], load["held"]) == ("Flux", "model", 0, 64 * MB)


def test_models_can_be_asked_for_by_name(comfyui):
    comfyui.start()
    patcher = Patcher(Flux())
    assert comfyui.run("p", n=lambda: comfyui.management.load_models_gpu(models=[patcher])) == {"n": "loaded"}
    assert (len(comfyui.look("p")["loads"]), comfyui.look("p")["off"]) == (1, [])


def test_a_class_that_is_not_comfyuis_is_not_named(comfyui):
    comfyui.start().run("p", n=comfyui.load(Patcher(Mine())))
    (load,) = comfyui.look("p")["loads"]
    assert ("model" in load, load["kind"]) == (False, "other")


@pytest.mark.parametrize(
    ("module", "name", "kind"),
    [
        ("comfy.text_encoders.flux", "FluxClipModel_", "clip"),
        ("comfy.clip_model", "CLIPTextModel", "clip"),
        ("comfy.clip_model", "CLIPVisionModelProjection", "other"),
        ("comfy.ldm.models.autoencoder", "AutoencoderKL", "vae"),
    ],
)
def test_the_kind_of_a_model(comfyui, module, name, kind):
    comfyui.start().run("p", n=comfyui.load(Patcher(type(name, (), {"__module__": module})())))
    (load,) = comfyui.look("p")["loads"]
    assert (load["model"], load["kind"]) == (name, kind)


def test_a_node_says_that_it_always_runs(comfyui):
    comfyui.is_changed = {"always": [float("nan")], "failed": float("nan"), "same": ["abc"]}
    comfyui.start().run("p", always=int, failed=int, same=int, plain=int)
    nodes = comfyui.look("p")["nodes"]
    assert {name: node.get("check") for name, node in nodes.items()} == {
        "always": "always",
        "failed": "failed",
        "same": None,
        "plain": None,
    }


def test_a_result_that_comfyui_dropped(comfyui):
    comfyui.start()
    comfyui.run("a", loader=int)
    comfyui.run("b", other=int)
    comfyui.run("c", loader=int)
    had = comfyui.look("c")["nodes"]["loader"]["had"]
    assert (had["why"], had["by"]) == ("room", "b")
    comfyui.executor.reset()
    comfyui.run("d", loader=int)
    assert comfyui.look("d")["nodes"]["loader"]["had"]["why"] == "emptied"


def test_a_node_that_runs_a_workflow_of_its_own_empties_nothing(comfyui):
    comfyui.start()
    comfyui.run("a", loader=int, other=comfyui.execution.PromptExecutor)
    comfyui.run("b", loader=int)
    assert "had" not in comfyui.look("b")["nodes"]["loader"]
    comfyui.run("c", other=int)
    comfyui.run("d", loader=int)
    assert comfyui.look("d")["nodes"]["loader"]["had"]["by"] == "c"


def test_a_node_that_runs_a_workflow_of_its_own_leaves_the_notes_as_they_were(comfyui, monkeypatch):
    made, watched = [], []
    monkeypatch.setattr(hooks, "Looker", lambda *given: made.append(Looker(*given)) or made[0])

    def work():
        watched.append(made[0]._worker == threading.get_ident())

    comfyui.start()
    comfyui.run("a", loader=int)
    comfyui.run("b", other=comfyui.inside("inner", loader=work), after=work)
    comfyui.run("c", loader=int)
    assert (comfyui.watching.off, watched) == ({}, [True, True])
    assert comfyui.look("c")["nodes"]["loader"]["had"]["by"] == "b"


def test_before_0_48_only_the_rest_of_the_prompt_around_it_is_missing(monkeypatch):
    comfyui = ComfyUI(monkeypatch, says_the_end=False).start()
    comfyui.run("a", other=comfyui.inside("inner", loader=int), after=int)
    assert (comfyui.watching.off, list(comfyui.look("a")["nodes"])) == ({}, ["other"])


def test_a_result_behind_a_node_that_always_runs_was_never_to_be_had(comfyui):
    comfyui.start()
    # Two of them can be at the same place in the memory, one after the other, and then have the same hash.
    nan = float("nan")
    comfyui.executor.caches.outputs.cache_key_set.get_data_key = lambda node: (node, frozenset({(0, nan)}))
    comfyui.run("a", save=int)
    comfyui.run("b", other=int)
    comfyui.run("c", save=int)
    assert "had" not in comfyui.look("c")["nodes"]["save"]


@pytest.mark.parametrize("before_the_end", [False, True])
def test_models_that_comfyui_unloads_after_a_run(comfyui, before_the_end):
    comfyui.start()
    now = [0.0]
    comfyui.watching.clock = lambda: now[0]
    patcher = Patcher(Flux())

    def unload():
        patcher.there = 0
        comfyui.loaded.clear()

    if before_the_end:
        # As with `--disable-smart-memory`.
        tell = comfyui.tell
        comfyui.tell = lambda what, *arguments: (unload() if what == "reset" else None, tell(what, *arguments))
    comfyui.run("p", n=comfyui.load(patcher))
    now[0] = 5
    # As with `POST /free {"unload_models": true}`.
    unload()
    now[0] = 3600
    comfyui.run("q", n=comfyui.load(patcher))
    # It was last seen at the end of the first run, and nothing tells when it went.
    assert comfyui.look("q")["loads"][0]["gone"] == {"why": "other", "ago": 3_600_000}


def samples(comfyui, steps):
    """What a sampler does: it tells of each step, from a file that is called as ComfyUI's samplers are."""
    space = {}
    exec(compile("def call(work, *given):\n    return work(*given)", "/app/ComfyUI/comfy/samplers.py", "exec"), space)

    def work():
        for step in range(1, steps + 1):
            space["call"](comfyui.tell, "update_handler", "n", step, steps, {}, "p")

    return work


@pytest.mark.parametrize("asked, seen", [({"effect_comfy_profile": 2}, {"missing": "gpu"}), ({}, None), (None, None)])
def test_a_prompt_that_asks_for_a_close_look(comfyui, monkeypatch, asked, seen):
    monkeypatch.setattr("torch.cuda.is_available", lambda: False)
    comfyui.start()
    comfyui.queue.currently_running = {
        3: (1, "other", {}, {"effect_comfy_profile": 2}, []),
        4: (2, "p", {}, asked, []),
    }
    comfyui.run("p", n=samples(comfyui, 4))
    found = comfyui.look("p")
    assert (found.get("profile"), found["off"], list(found["nodes"])) == (seen, [], ["n"])


def test_something_before_each_pass_through_a_model(comfyui, monkeypatch):
    class BaseModel:
        def apply_model(self, given, more=0):
            return given + more

    comfyui._module(monkeypatch, "comfy.model_base").BaseModel = BaseModel
    own, told = BaseModel.apply_model, []
    undo = _before_each_pass(lambda: told.append("first"))
    assert (BaseModel().apply_model(1, more=2), told) == (3, ["first"])
    undo()
    assert BaseModel.apply_model is own
    # Someone else came to stand in front of it, and stays there.
    undo = _before_each_pass(lambda: None)
    ours = BaseModel.apply_model
    theirs = BaseModel.apply_model = lambda self, given: ours(self, given) * 10
    undo()
    assert BaseModel.apply_model is theirs and BaseModel().apply_model(1) == 10


def raises(*_, **__):
    raise RuntimeError("not as it was")


def no_sizes(comfyui, patcher):
    patcher.loaded_size = raises


def no_list_of_models(comfyui, patcher):
    del comfyui.management.current_loaded_models


def no_keys(comfyui, patcher):
    comfyui.executor.caches.outputs.cache_key_set.get_data_key = raises


def no_nodes(comfyui, patcher):
    comfyui.is_changed = None


@pytest.mark.parametrize(
    ("breaks", "part"),
    [(no_sizes, "models"), (no_list_of_models, "models"), (no_keys, "results"), (no_nodes, "nodes")],
)
def test_what_breaks_goes_off_and_the_run_goes_on(comfyui, caplog, breaks, part):
    comfyui.start()
    patcher = Patcher(Flux())
    breaks(comfyui, patcher)
    for prompt in ("p", "q"):
        assert comfyui.run(prompt, n=comfyui.load(patcher), m=lambda: "made") == {"n": "loaded", "m": "made"}
    assert comfyui.watching.off.keys() == {part}
    assert comfyui.look("p")["state"] == "ended"
    # It says so once.
    assert len(caplog.records) == 1


def test_a_model_that_can_not_be_looked_at_takes_no_other_out(comfyui):
    comfyui.start()
    flux, odd = Patcher(Flux()), Patcher(Mine())
    odd.loaded_size = raises
    comfyui.run("p", n=comfyui.load(Patcher(Mine())))
    comfyui.run("q", n=lambda: [comfyui.load(each)() for each in (flux, odd)])
    assert (comfyui.look("q")["off"], comfyui.look("q")["out"]) == (["models"], [])


def test_the_least_memory_is_not_told_of_a_node_that_did_not_run(comfyui, monkeypatch):
    monkeypatch.setattr(hooks, "_gpu_of", lambda management: lambda: (3, 12))
    comfyui.start()
    comfyui.run("p", save=None)
    assert (comfyui.look("p")["nodes"], comfyui.look("p")["memory"]["gpu"]) == ({}, {"least": 3, "total": 12})


def test_what_it_does_on_comfyuis_worker_counts_as_its_own_time(comfyui):
    comfyui.start()
    patcher = Patcher(Flux())

    def slow():
        until = time.thread_time() + 0.01
        while time.thread_time() < until:
            pass
        return patcher.there

    patcher.loaded_size = slow
    comfyui.run("p", n=comfyui.load(patcher))
    # It looks after the load, after the node and at the end. The rest is the thread's.
    assert 30 <= comfyui.look("p")["own"] < 40


def test_an_error_of_comfyuis_own_comes_through(comfyui):
    comfyui.management.load_models_gpu = raises
    comfyui.start()
    with pytest.raises(RuntimeError, match="not as it was"):
        comfyui.run("p", n=comfyui.load(Patcher(Flux())))
    assert comfyui.look("p")["off"] == []


def test_a_model_outside_a_prompt_is_loaded_as_ever(comfyui):
    comfyui.start()
    assert comfyui.load(Patcher(Flux()))() == "loaded"
    assert comfyui.watching.off == {}


def test_nothing_of_comfyuis_is_held(comfyui):
    comfyui.start()
    model = weakref.ref(comfyui.run("p", n=comfyui.load(Patcher(Flux()))) and comfyui.loaded[0].model.model)
    comfyui.loaded.clear()
    gc.collect()
    assert model() is None
    # Its place in the notes goes to no other model.
    comfyui.run("q", n=comfyui.load(Patcher(Flux())))
    assert "gone" not in comfyui.look("q")["loads"][0]


def test_a_comfyui_that_does_not_say_the_end(monkeypatch):
    comfyui = ComfyUI(monkeypatch, says_the_end=False).start()
    comfyui.run("p", n=int)
    assert comfyui.look("p")["state"] == "running"
    assert comfyui.queue.get(timeout=9) == ("a prompt", 9)
    assert comfyui.look("p")["state"] == "ended"


def test_a_comfyui_without_these_places_is_left_as_it_is(comfyui):
    before = comfyui.management.load_models_gpu
    del comfyui.execution.PromptExecutor
    with pytest.raises(AttributeError):
        comfyui.start()
    assert comfyui.management.load_models_gpu is before
