import json
from types import SimpleNamespace

import numpy
import pytest
import torch

from bridge import describe as module
from bridge.describe import describe, summarize


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (2**64 - 1, {"kind": "integer", "integer": "18446744073709551615"}),
        (True, {"kind": "boolean", "boolean": True}),
        (1.5, {"kind": "number", "number": 1.5}),
        (float("nan"), {"kind": "number", "number": "NaN"}),
        (float("-inf"), {"kind": "number", "number": "-Infinity"}),
        ("text", {"kind": "text", "text": "text"}),
        (None, {"kind": "nothing"}),
        (numpy.float32(0.5), {"kind": "number", "number": 0.5}),
        (torch.tensor(3), {"kind": "integer", "integer": "3"}),
        (torch.zeros(1), {"kind": "other", "type": "torch.Tensor"}),
        ([1], {"kind": "other", "type": "list"}),
    ],
)
def test_summarize(value, expected):
    assert summarize(value) == expected


def test_a_tensor_with_everything():
    found = describe(torch.tensor([[0.5, float("nan")], [float("inf"), -2.0]], dtype=torch.float16))
    assert found == {
        "kind": "tensor",
        "type": "torch.Tensor",
        "shape": [2, 2],
        "dtype": "float16",
        "device": "cpu",
        "range": {"min": -2.0, "max": 0.5},
        "nan": True,
        "infinite": True,
    }


@pytest.mark.parametrize(
    ("value", "range_", "nan"),
    [
        (torch.tensor([3, 1, 2]), {"min": 1, "max": 3}, False),
        (torch.tensor([True, False]), {"min": 0, "max": 1}, False),
        (torch.zeros(0, 4), None, False),
        (torch.full((3,), float("nan")), None, True),
        (torch.zeros(2, dtype=torch.complex64), None, None),
        (torch.zeros(2, device="meta"), None, None),
        (torch.tensor([1.0, 2.0], dtype=torch.bfloat16), {"min": 1.0, "max": 2.0}, False),
        (numpy.array([1.0, 4.0]), {"min": 1.0, "max": 4.0}, False),
        (numpy.array(["a"]), None, None),
    ],
)
def test_ranges(value, range_, nan):
    found = describe(value)
    assert (found["range"], found["nan"]) == (range_, nan)


def test_a_large_tensor_is_read_in_parts(monkeypatch):
    monkeypatch.setattr(module, "CHUNK", 5)
    value = torch.arange(7 * 3 * 4, dtype=torch.float32).reshape(7, 3, 4).transpose(0, 2)
    value[3, 2, 6] = float("nan")
    parts = list(module._chunks(value))
    assert sum(part.numel() for part in parts) == value.numel()
    assert all(part.numel() <= 5 for part in parts)
    assert describe(value)["range"] == {"min": 0.0, "max": 82.0}
    assert describe(value)["nan"] is True


def test_what_a_latent_and_a_conditioning_hold():
    latent = describe({"samples": torch.ones(1, 4, 2, 2), "kind": "sd"})
    assert latent["entries"]["samples"]["shape"] == [1, 4, 2, 2]
    assert latent["entries"]["kind"] == {"kind": "text", "text": "sd"}
    conditioning = describe([[torch.ones(1, 77, 8), {"pooled": None}]])
    assert conditioning["items"][0]["items"][0]["shape"] == [1, 77, 8]


def test_the_network_in_a_model():
    class Patcher:
        def __init__(self):
            self.model = torch.nn.Linear(2, 3).half()
            self.options = {"secret": 1}

        @property
        def slow(self):
            raise AssertionError("A property was read")

        def __repr__(self):
            raise AssertionError("repr was called")

    found = describe(Patcher())
    assert found["holds"] == {
        "model": {
            "kind": "network",
            "type": "torch.nn.modules.linear.Linear",
            "parameters": 9,
            "dtypes": ["float16"],
        }
    }


def test_an_object_that_holds_tensors():
    found = describe(SimpleNamespace(tensors=[torch.zeros(2), torch.zeros(3)], name="x"))
    assert [item["shape"] for item in found["holds"]["tensors"]["items"]] == [[2], [3]]


def test_a_value_that_holds_itself_or_very_much_stays_small():
    circle = {"many": list(range(1000))}
    circle["self"] = circle
    found = describe(circle)
    assert (len(found["entries"]["many"]["items"]), found["entries"]["many"]["more"]) == (64, 936)
    assert len(json.dumps(found, allow_nan=False)) < 100_000
