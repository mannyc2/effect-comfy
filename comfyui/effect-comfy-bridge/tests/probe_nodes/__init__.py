"""Nodes for the tests in a real ComfyUI. Each run of one is counted, by its `label`."""

import collections
import os
import tempfile
import time

import comfy.model_management
import comfy.model_patcher
import comfy.ops
import comfy.utils
import torch
from aiohttp import web
from comfy.patcher_extension import CallbacksMP
from comfy_execution.graph_utils import ExecutionBlocker
from server import PromptServer

RUNS = collections.Counter()


@PromptServer.instance.routes.get("/probe/runs")
async def runs(request):
    return web.json_response(RUNS)


def node(outputs, give, inputs=None, output_is_list=None, output_node=False, optional=None):
    class Probe:
        CATEGORY = "probe"
        FUNCTION = "run"
        RETURN_TYPES = outputs
        OUTPUT_NODE = output_node

        @classmethod
        def INPUT_TYPES(cls):
            return {"required": {"label": ("STRING", {}), **(inputs or {})}, "optional": optional or {}}

        def run(self, label, **given):
            RUNS[label] += 1
            return give(label, **given)

    if output_is_list is not None:
        Probe.OUTPUT_IS_LIST = output_is_list
    return Probe


def fail(label, **given):
    raise RuntimeError("The probe failed, as asked")


def sleep(label, seconds):
    for _ in range(int(seconds * 20)):
        time.sleep(0.05)
        comfy.model_management.throw_exception_if_processing_interrupted()
    return (label,)


class Network(torch.nn.Module):
    def __init__(self, label):
        super().__init__()
        self.label = label
        self.device = torch.device("cpu")
        self.weight = torch.nn.Parameter(torch.zeros(8), requires_grad=False)

    def __del__(self):
        RUNS[f"{self.label} freed"] += 1


def load_model(label, unloading):
    """A model ComfyUI has loaded, which takes `unloading` seconds to unload, as a large one does."""

    def on_detach(patcher, unpatch_all):
        if unpatch_all:
            RUNS[f"{label} unloading"] += 1
            time.sleep(unloading)

    cpu = torch.device("cpu")
    model = comfy.model_patcher.ModelPatcher(Network(label), cpu, cpu)
    model.add_callback(CallbacksMP.ON_DETACH, on_detach)
    comfy.model_management.load_models_gpu([model])
    return (model,)


def make_room(label, model):
    """Unloads every model, as ComfyUI does before it loads a large one on a GPU, and does not do on the CPU."""
    return (len(comfy.model_management.free_memory(1e30, torch.device("cpu"))),)


NODE_CLASS_MAPPINGS = {
    # No inputs that differ: ComfyUI's cache would take two of these for one.
    "ProbeCount": node(("INT",), lambda label: (RUNS[label],)),
    "ProbeAdd": node(("INT",), lambda label, a, b: (a + b,), {"a": ("INT", {}), "b": ("INT", {})}),
    "ProbeLatent": node(("LATENT",), lambda label: ({"samples": torch.full((1, 4, 2, 2), float("nan"))},)),
    "ProbeList": node(("INT", "INT"), lambda label: ([1, 2, 3], 9), output_is_list=(True, False)),
    "ProbeBlocked": node(("INT", "INT"), lambda label: (ExecutionBlocker(None), 5)),
    "ProbeFail": node(("INT",), fail, optional={"after": ("*", {})}),
    "ProbeSleep": node(("STRING",), sleep, {"seconds": ("FLOAT", {})}),
    "ProbeModel": node(("MODEL",), load_model, {"unloading": ("FLOAT", {})}),
    "ProbeRoom": node(("INT",), make_room, {"model": ("MODEL", {})}, output_node=True),
    "ProbeEnd": node((), lambda label, value: {"ui": {"seen": [str(value)]}}, {"value": ("*", {})}, output_node=True),
}


# --- For what the add-on notes of a run ---


class Flux(Network):
    """Goes by a name of ComfyUI's own, and is large enough to be told of."""

    __module__ = "comfy.model_base"

    def __init__(self, label, megabytes):
        super().__init__(label)
        self.weight = torch.nn.Parameter(torch.zeros(megabytes, 1024, 256), requires_grad=False)


class SDXL(Flux):
    __module__ = "comfy.model_base"


class Mine(Flux):
    """A class of someone's own nodes."""

    __module__ = "custom_nodes.probe_nodes"


KINDS = {"Flux": Flux, "SDXL": SDXL, "Mine": Mine}


def patcher_of(label, kind, megabytes, seconds, crowded):
    """A model that takes `seconds` to load, and with `crowded` pushes all others out, as on a GPU without room."""
    cpu = torch.device("cpu")
    patcher = comfy.model_patcher.ModelPatcher(KINDS[kind](label, megabytes), cpu, cpu)

    def on_load(patcher, *_):
        if crowded:
            comfy.model_management.free_memory(1e30, cpu)
        time.sleep(seconds)

    patcher.add_callback(CallbacksMP.ON_LOAD, on_load)
    return (patcher,)


def sample(label, model, steps, seconds):
    """What a sampler does: has its model loaded, then goes in steps and tells of each."""
    comfy.model_management.load_models_gpu([model])
    bar = comfy.utils.ProgressBar(steps)
    for step in range(steps):
        time.sleep(seconds)
        bar.update_absolute(step + 1)
    return (torch.zeros(1),)


def always(label):
    return (RUNS[label],)


NODE_CLASS_MAPPINGS |= {
    "ProbeLoader": node(
        ("MODEL",),
        patcher_of,
        {
            "kind": (list(KINDS), {}),
            "megabytes": ("INT", {"max": 4096}),
            "seconds": ("FLOAT", {}),
            "crowded": ("BOOLEAN", {}),
        },
    ),
    "ProbeSampler": node(
        ("LATENT",), sample, {"model": ("MODEL", {}), "steps": ("INT", {"max": 10_000}), "seconds": ("FLOAT", {})}
    ),
    "ProbeAlways": node(("INT",), always),
}
NODE_CLASS_MAPPINGS["ProbeAlways"].IS_CHANGED = classmethod(lambda cls, label: float("nan"))


# --- A model that ComfyUI itself reads from a file, puts in place and samples ---


def write_weights(name, width, layers):
    """A model of Wan's kind, whose size ComfyUI takes from the file, with weights that mean nothing."""
    import folder_paths
    from comfy.ldm.wan.model import WanModel

    # ComfyUI's own folders are read-only here.
    folder = os.path.join(tempfile.gettempdir(), "probe-models")
    os.makedirs(folder, exist_ok=True)
    folder_paths.add_model_folder_path("diffusion_models", folder)
    model = WanModel(
        dim=width,
        ffn_dim=4 * width,
        num_heads=width // 128,
        num_layers=layers,
        device="cpu",
        dtype=torch.float16,
        operations=comfy.ops.disable_weight_init,
    )
    weights = {key: torch.full_like(value, 1e-3) for key, value in model.state_dict().items()}
    comfy.utils.save_torch_file(weights, os.path.join(folder, name))


# Such as `one.safetensors:512:4,two.safetensors:512:4`.
for described in filter(None, os.environ.get("PROBE_WEIGHTS", "").split(",")):
    name, width, layers = described.split(":")
    write_weights(name, int(width), int(layers))

NODE_CLASS_MAPPINGS["ProbeText"] = node(("CONDITIONING",), lambda label: ([[torch.zeros(1, 8, 4096), {}]],))
