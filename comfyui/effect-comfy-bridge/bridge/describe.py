"""What a value is: its type, shape and range, and whether it has NaN.

It reads any Python value a node can give and answers in JSON. Of an object it
does not know it reads the type and the instance's own attributes, and calls
nothing: not `repr`, no property, since those can be slow, or do something.
"""

import math
from collections.abc import Iterator, Mapping
from typing import Any

import numpy
import torch

# Past these a description says how many it left out.
MAX_ENTRIES = 64
MAX_DEPTH = 6

# The most elements looked at together, so that looking at a video on the GPU
# takes a few MB there and not as much again as the video.
CHUNK = 4 * 1024 * 1024


def type_name(value: Any) -> str:
    kind = type(value)
    return kind.__qualname__ if kind.__module__ == "builtins" else f"{kind.__module__}.{kind.__qualname__}"


def plain(value: Any) -> dict | None:
    """A number, a text, `True`, `False` or `None`, or `None` when it is none of them."""
    if isinstance(value, numpy.generic) or (isinstance(value, torch.Tensor) and value.dim() == 0):
        value = value.item()
    if value is None:
        return {"kind": "nothing"}
    if isinstance(value, bool):
        return {"kind": "boolean", "boolean": value}
    if isinstance(value, int):
        # As text: a seed goes to 2**64 - 1, which a JavaScript number rounds.
        return {"kind": "integer", "integer": str(int(value))}
    if isinstance(value, float):
        return {"kind": "number", "number": _number(value)}
    if isinstance(value, str):
        return {"kind": "text", "text": str(value)}
    return None


def summarize(value: Any) -> dict:
    """The value itself when it is plain, or else only its type."""
    return plain(value) or {"kind": "other", "type": type_name(value)}


def _number(value: float) -> float | str:
    # JSON has no word for these.
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    return float(value)


@torch.inference_mode()
def describe(value: Any) -> dict:
    return _describe(value, 0)


def _describe(value: Any, depth: int) -> dict:
    # A tensor of no dimensions is one: `plain` is for a node's INT or FLOAT.
    if isinstance(value, torch.Tensor):
        return {"kind": "tensor", "type": type_name(value), **_tensor(value)}
    if isinstance(value, numpy.ndarray):
        return _array(value)
    simple = plain(value)
    if simple is not None:
        return simple
    if isinstance(value, Mapping):
        found = [(str(name), item) for name, item in list(value.items())]
        shown = found[:MAX_ENTRIES] if depth < MAX_DEPTH else []
        return {
            "kind": "record",
            "type": type_name(value),
            "entries": {name: _describe(item, depth + 1) for name, item in shown},
            "more": len(found) - len(shown),
        }
    if isinstance(value, (list, tuple)):
        shown = value[:MAX_ENTRIES] if depth < MAX_DEPTH else ()
        return {
            "kind": "list",
            "type": type_name(value),
            "items": [_describe(item, depth + 1) for item in shown],
            "more": len(value) - len(shown),
        }
    if isinstance(value, torch.nn.Module):
        return _module(value)
    # ComfyUI's MODEL, CLIP and VAE are objects that each hold a network, and a
    # latent of sound and picture together is one that holds a list of tensors.
    attributes = getattr(value, "__dict__", {})
    found = [(name, item) for name, item in list(attributes.items()) if _holds(item)]
    shown = found[:MAX_ENTRIES] if depth < MAX_DEPTH else []
    return {
        "kind": "object",
        "type": type_name(value),
        "holds": {name: _describe(item, depth + 1) for name, item in shown},
        "more": len(found) - len(shown),
    }


def _holds(item: Any) -> bool:
    if isinstance(item, (list, tuple)):
        return len(item) > 0 and all(isinstance(each, torch.Tensor) for each in item)
    return isinstance(item, (torch.Tensor, torch.nn.Module))


def _module(module: torch.nn.Module) -> dict:
    parameters = list(module.parameters())
    return {
        "kind": "network",
        "type": type_name(module),
        "parameters": sum(parameter.numel() for parameter in parameters),
        "dtypes": sorted({_dtype(parameter) for parameter in parameters}),
    }


def _dtype(tensor: torch.Tensor) -> str:
    return str(tensor.dtype).removeprefix("torch.")


def _array(array: numpy.ndarray) -> dict:
    try:
        described = _tensor(torch.from_numpy(array))
    except (TypeError, ValueError):
        # Objects or texts, or a layout torch has no words for.
        described = _unread(list(array.shape), str(array.dtype), "cpu")
    return {"kind": "tensor", "type": type_name(array), **described}


def _tensor(tensor: torch.Tensor) -> dict:
    described = _unread([int(size) for size in tensor.shape], _dtype(tensor), str(tensor.device))
    # A meta tensor has no numbers, and the others here no order.
    if tensor.is_meta or tensor.is_complex() or tensor.is_quantized or tensor.layout != torch.strided:
        return described
    low, high, nan, infinite = math.inf, -math.inf, False, False
    for chunk in _chunks(tensor):
        if chunk.is_floating_point():
            # Halves are widened: the CPU lacks some operations on them.
            chunk = chunk.reshape(-1) if chunk.dtype == torch.float64 else chunk.reshape(-1).float()
            finite = chunk[torch.isfinite(chunk)]
            if finite.numel() < chunk.numel():
                nan = nan or bool(torch.isnan(chunk).any())
                infinite = infinite or bool(torch.isinf(chunk).any())
            chunk = finite
        elif chunk.dtype == torch.bool:
            chunk = chunk.to(torch.uint8)
        if chunk.numel() > 0:
            low, high = min(low, chunk.min().item()), max(high, chunk.max().item())
    described["nan"], described["infinite"] = nan, infinite
    if low <= high:
        described["range"] = {"min": low, "max": high}
    return described


def _unread(shape: list[int], dtype: str, device: str) -> dict:
    # `None` where nobody looked, or where there is nothing to say.
    return {"shape": shape, "dtype": dtype, "device": device, "range": None, "nan": None, "infinite": None}


def _chunks(tensor: torch.Tensor) -> Iterator[torch.Tensor]:
    """The tensor in parts of at most `CHUNK` elements, each a view: nothing is copied."""
    if tensor.numel() <= CHUNK:
        yield tensor
        return
    along = max(range(tensor.dim()), key=lambda dim: tensor.shape[dim])
    half = tensor.shape[along] // 2
    yield from _chunks(tensor.narrow(along, 0, half))
    yield from _chunks(tensor.narrow(along, half, tensor.shape[along] - half))
