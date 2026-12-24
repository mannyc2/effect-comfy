"""Nodes for the tests in a real ComfyUI. Each run of one is counted, by its `label`."""

import collections
import time

import torch
from aiohttp import web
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
        import comfy.model_management

        comfy.model_management.throw_exception_if_processing_interrupted()
    return (label,)


NODE_CLASS_MAPPINGS = {
    # No inputs that differ: ComfyUI's cache would take two of these for one.
    "ProbeCount": node(("INT",), lambda label: (RUNS[label],)),
    "ProbeAdd": node(("INT",), lambda label, a, b: (a + b,), {"a": ("INT", {}), "b": ("INT", {})}),
    "ProbeLatent": node(("LATENT",), lambda label: ({"samples": torch.full((1, 4, 2, 2), float("nan"))},)),
    "ProbeList": node(("INT", "INT"), lambda label: ([1, 2, 3], 9), output_is_list=(True, False)),
    "ProbeBlocked": node(("INT", "INT"), lambda label: (ExecutionBlocker(None), 5)),
    "ProbeFail": node(("INT",), fail, optional={"after": ("*", {})}),
    "ProbeSleep": node(("STRING",), sleep, {"seconds": ("FLOAT", {})}),
    "ProbeEnd": node((), lambda label, value: {"ui": {"seen": [str(value)]}}, {"value": ("*", {})}, output_node=True),
}
