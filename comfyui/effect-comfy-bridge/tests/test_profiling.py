"""A close look at a few steps, with a stand-in for PyTorch's profiler. What it gives on a GPU was tried by hand."""

import threading
import time
from types import SimpleNamespace

import pytest
import torch

from bridge import profiling
from bridge.profiling import MODELS, SAMPLERS, Profiling, innermost, steps_of, summed

US = 1000
MS = 1000 * US


def event(device, name, start, ms, correlation=0, linked=0, index=0, noted=False):
    return SimpleNamespace(
        device_type=lambda: SimpleNamespace(name=device),
        device_index=lambda: index,
        is_user_annotation=lambda: noted,
        name=lambda: name,
        start_ns=lambda: round(start * MS),
        duration_ns=lambda: round(ms * MS),
        correlation_id=lambda: correlation,
        linked_correlation_id=lambda: linked,
    )


def ran(name, start, ms, by, index=0):
    """Something on the GPU, with the operation that it is of and the call that started it."""
    number = ran.next = getattr(ran, "next", 1000) + 1
    return [
        event("CPU", by, 0, 0.1, number),
        event("CPU", "cudaLaunchKernel", 0, 0.01, number + 100_000, number),
        event("CUDA", name, start, ms, number + 100_000, number, index),
    ]


class TestSummed:
    def test_what_the_gpu_did_by_operation(self):
        found = summed(
            [
                *ran("gemm", 6, 5, "aten::mm"),
                *ran("gemm", 2, 4, "aten::mm"),
                *ran("add", 11, 1, "aten::add"),
                event("CUDA", "a custom node's own remark", 0, 20, noted=True),
            ],
            0,
            20 * MS,
        )
        assert found["ops"] == [["aten::mm", 2, 9.0], ["aten::add", 1, 1.0]]
        assert (found["computes"], found["moves"], found["waits"]) == (10.0, 0.0, 10.0)
        assert found["names"] == ["aten::mm", "aten::add"]
        assert found["each"] == [[0, 2000.0, 4000.0], [0, 6000.0, 5000.0], [1, 11000.0, 1000.0]]
        assert found["more"] == 0

    def test_a_copy_counts_as_moving_only_while_nothing_computes(self):
        found = summed(
            [
                *ran("gemm", 0, 10, "aten::mm"),
                *ran("Memcpy HtoD (Pinned -> Device)", 5, 20, "aten::copy_"),
                *ran("Memcpy DtoD (Device -> Device)", 30, 5, "aten::copy_"),
            ],
            0,
            40 * MS,
        )
        assert (found["computes"], found["moves"], found["waits"]) == (15.0, 15.0, 10.0)
        assert [each[0] for each in found["ops"]] == ["copy to the GPU", "aten::mm", "copy"]

    def test_data_that_arrives_counts_once_however_many_copies_there_are(self):
        found = summed(
            [
                *ran("gemm", 0, 10, "aten::mm"),
                *ran("Memcpy HtoD (Pinned -> Device)", 5, 10, "aten::copy_"),
                *ran("Memcpy HtoD (Pinned -> Device)", 5, 8, "aten::copy_"),
                *ran("Memcpy DtoH (Device -> Pageable)", 14, 6, "aten::copy_"),
            ],
            0,
            20 * MS,
        )
        assert (found["arrives"], found["stalls"], found["moves"]) == (10.0, 5.0, 10.0)

    def test_only_the_gpu_that_computes_the_most(self):
        found = summed(
            [
                *ran("gemm", 0, 10, "aten::mm", 1),
                *ran("gemm", 0, 4, "aten::mm", 0),
                *ran("Memcpy HtoD (Pinned -> Device)", 0, 19, "aten::copy_", 0),
            ],
            0,
            20 * MS,
        )
        assert (found["ops"], found["waits"]) == ([["aten::mm", 1, 10.0]], 10.0)

    def test_what_a_custom_node_calls_its_own_is_not_told(self):
        found = summed(
            [
                *ran("k", 0, 1, "/home/someone/secret prompt"),
                *ran("k", 1, 1, "aten::mm a red dress"),
                *ran("my_kernel", 2, 1, "comfy_someones_pack::thing"),
                event("CUDA", "triton_poi_fused_add_12", 3, 1),
            ],
            0,
            4 * MS,
        )
        assert {each[0]: each[1] for each in found["ops"]} == {"other": 3, "compiled": 1}

    def test_no_more_than_so_many_are_told_one_by_one(self, monkeypatch):
        monkeypatch.setattr(profiling, "MAX_EACH", 2)
        found = summed([each for at in range(5) for each in ran("k", at, 1, "aten::mm")], 0, 5 * MS)
        assert (len(found["each"]), found["more"], found["ops"][0][1]) == (2, 3, 5)

    def test_nothing_ran(self):
        found = summed([], 0, 5 * MS)
        assert (found["ops"], found["computes"], found["waits"]) == ([], 0.0, 5.0)


@pytest.mark.parametrize(
    "asked, steps", [(2, 2), (100, 4), (0, 0), (-1, 0), (True, 0), ("2", 0), (2.0, 0), (None, 0), ({}, 0)]
)
def test_how_many_steps_are_asked_for(asked, steps):
    assert steps_of(asked) == steps


# Something that the GPU did, without which nothing was seen.
SOMETHING = ran("gemm", 0, 1, "aten::mm")


class Gpu:
    """Stands in for `torch` and its profiler, and writes down what it is asked."""

    def __init__(self, monkeypatch, events=SOMETHING, has_gpu=True, is_on=False, cuda="13.0"):
        self.did = []
        self.events, self.fails, self.is_on = events, (), is_on
        self.version = SimpleNamespace(cuda=cuda)
        self.cuda = SimpleNamespace(is_available=lambda: has_gpu, synchronize=lambda: self._do("synchronize"))
        self.autograd = SimpleNamespace(
            _profiler_enabled=lambda: self.is_on,
            _disable_profiler=lambda: self._do("disable", False),
            kineto_available=lambda: True,
        )
        # What is to be called before each time that a sampler goes through the model.
        self.before = []
        gpu = self

        class Profile:
            def __init__(self, activities):
                self.profiler = SimpleNamespace(kineto_results=None)

            def start(self):
                gpu._do("start", True)

            def stop(self):
                gpu._do("stop", False)
                self.profiler.kineto_results = SimpleNamespace(events=lambda: gpu.events)

        monkeypatch.setattr(torch.profiler, "profile", Profile)

    def _do(self, what, is_on=None):
        self.did.append(what)
        if what in self.fails:
            raise RuntimeError(what)
        self.is_on = self.is_on if is_on is None else is_on

    def each_pass(self, work):
        self.before.append(work)
        return lambda: self.before.remove(work)

    def passes(self, times):
        for _ in range(times):
            for work in list(self.before):
                work()


def prompt(name="p"):
    return SimpleNamespace(id=name, at=0.0, profile=None, reading=None)


def calls_from(file):
    """Calls that come out of a file which is called like this one of ComfyUI's."""
    space = {}
    exec(compile("def call(work, *given):\n    return work(*given)", f"/app/ComfyUI{file}", "exec"), space)
    return space["call"]


class TestProfiling:
    @pytest.fixture
    def call(self):
        return calls_from(SAMPLERS)

    def profiling(self, gpu, free=8 * 1024**3):
        return Profiling(gpu, lambda: free, time.perf_counter, gpu.each_pass)

    def steps(self, call, looks, node, steps, most=8, name="p"):
        for value in steps:
            call(looks.step, name, node, value, most)

    def test_two_steps_after_the_first(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        self.steps(call, looks, "7", [1])
        assert gpu.did == ["synchronize", "start"]
        self.steps(call, looks, "7", [2])
        assert gpu.did == ["synchronize", "start"]
        self.steps(call, looks, "7", [3, 4, 5, 6, 7, 8])
        assert gpu.did == ["synchronize", "start", "synchronize", "stop"]
        looks.finish("p", "7")
        # Not read while the run goes on, and whoever asks can wait for it.
        assert (one.reading.is_set(), one.profile, gpu.before) == (False, {"missing": "unread"}, [])
        looks.end("p")
        assert one.reading.wait(5)
        assert (one.profile["node"], one.profile["steps"]) == ("7", 2)
        assert gpu.did.count("stop") == 1

    def test_ends_with_the_last_step(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 4)
        self.steps(call, looks, "7", [1, 2, 3], most=3)
        looks.end("p")
        assert one.reading.wait(5) and one.profile["steps"] == 2

    def test_only_the_first_sampler(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        self.steps(call, looks, "7", [1, 2, 3, 4], most=4)
        self.steps(call, looks, "8", [1, 2, 3, 4], most=4)
        looks.end("p")
        assert one.reading.wait(5) and one.profile["node"] == "7"
        assert gpu.did.count("start") == 1

    @pytest.mark.parametrize("how", ["finish", "end", "begin"])
    def test_cut_off_in_a_step(self, monkeypatch, call, how):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        self.steps(call, looks, "7", [1, 2])
        {
            "finish": lambda: looks.finish("p", "7"),
            "end": lambda: looks.end("p"),
            "begin": lambda: looks.begin(prompt("q"), 0),
        }[how]()
        assert gpu.did[-1] == "stop"
        assert one.profile == {"missing": "stopped"}
        looks.end("p")
        assert gpu.did.count("stop") == 1

    def test_nothing_that_is_no_sampler(self, monkeypatch):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        for value in range(1, 9):
            looks.step("p", "7", value, 8)
        looks.end("p")
        assert (gpu.did, one.profile) == ([], {"missing": "steps"})

    def test_a_sampler_of_one_step_and_then_one_of_more(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        self.steps(call, looks, "6", [1], most=1)
        assert one.profile == {"missing": "steps"}
        self.steps(call, looks, "7", [1, 2, 3], most=8)
        looks.end("p")
        assert one.reading.wait(5) and one.profile["node"] == "7"

    def test_nobody_asked(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 0)
        self.steps(call, looks, "7", range(1, 9))
        looks.finish("p", "7")
        looks.end("p")
        assert (gpu.did, one.profile, one.reading) == ([], None, None)

    @pytest.mark.parametrize(
        "gpu, free, why",
        [
            ({"has_gpu": False}, 8 * 1024**3, "gpu"),
            ({"cuda": None}, 8 * 1024**3, "gpu"),
            ({"is_on": True}, 8 * 1024**3, "busy"),
            ({}, 1024**3, "memory"),
        ],
    )
    def test_when_it_does_not_look(self, monkeypatch, call, gpu, free, why):
        gpu, one = Gpu(monkeypatch, **gpu), prompt()
        looks = self.profiling(gpu, free)
        looks.begin(one, 2)
        self.steps(call, looks, "7", range(1, 9))
        looks.end("p")
        assert (gpu.did, one.profile) == ([], {"missing": why})

    def test_a_profiler_that_does_not_start(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        gpu.fails = ("start",)
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        with pytest.raises(RuntimeError):
            self.steps(call, looks, "7", [1])
        looks.end("p")
        assert (one.profile, gpu.before) == ({"missing": "failed"}, [])

    @pytest.mark.parametrize("fails", ["synchronize", "stop"])
    def test_a_gpu_that_fails_at_the_end_still_has_it_stopped(self, monkeypatch, call, fails):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        self.steps(call, looks, "7", [1])
        gpu.fails = (fails,)
        with pytest.raises(RuntimeError):
            self.steps(call, looks, "7", [2, 3])
        assert (gpu.did[-1], gpu.is_on, gpu.before) == ("disable", False, [])
        looks.end("p")
        assert one.profile == {"missing": "failed"}

    @pytest.mark.parametrize("events", [[None], []])
    def test_what_cannot_be_read(self, monkeypatch, call, events):
        gpu, one = Gpu(monkeypatch, events=events), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        self.steps(call, looks, "7", [1, 2, 3])
        looks.end("p")
        assert one.reading.wait(5) and one.profile == {"missing": "failed"}

    @pytest.mark.parametrize("value, most", [(1, 8), (3, 4)])
    def test_another_sampler_within_the_first(self, monkeypatch, call, value, most):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 3)
        self.steps(call, looks, "7", [1, 2])
        self.steps(call, looks, "7", [value], most)
        # And no other look for each time that it comes back.
        self.steps(call, looks, "7", [3, 4, 5, 6, 7, 8])
        looks.end("p")
        assert (one.profile, one.reading) == ({"missing": "stopped"}, None)
        assert gpu.did == ["synchronize", "start", "synchronize", "stop"]

    def test_only_one_step_when_it_goes_through_the_model_often(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        self.steps(call, looks, "7", [1])
        gpu.passes(profiling.MAX_PASSES)
        assert gpu.did[-1] == "start"
        self.steps(call, looks, "7", [2, 3])
        looks.end("p")
        assert one.reading.wait(5) and one.profile["steps"] == 1

    def test_no_step_that_goes_through_the_model_too_often(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        self.steps(call, looks, "7", [1])
        gpu.passes(profiling.MAX_PASSES + 1)
        assert (gpu.did[-1], gpu.before) == ("stop", [])
        self.steps(call, looks, "7", [2, 3])
        looks.end("p")
        assert one.profile == {"missing": "large"}

    def test_a_sampler_that_tells_of_a_step_again_and_again(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        for _ in range(10):
            self.steps(call, looks, "7", [1])
            gpu.passes(1)
        assert gpu.did[-1] == "start"
        self.steps(call, looks, "7", [2])
        looks.end("p")
        assert one.reading.wait(5) and one.profile["steps"] == 1

    def test_what_a_model_counts_is_no_step(self, monkeypatch, call):
        gpu, one, model = Gpu(monkeypatch), prompt(), calls_from(MODELS)
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        call(model, looks.step, "p", "7", 1, 30)
        assert gpu.did == []
        self.steps(call, looks, "7", [1])
        call(model, looks.step, "p", "7", 2, 30)
        self.steps(call, looks, "7", [2, 3])
        looks.end("p")
        assert one.reading.wait(5) and one.profile["steps"] == 2

    def test_a_node_that_goes_on_after_its_sampler_failed(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        looks.loads()
        self.steps(call, looks, "7", [1])
        # Something that a step needs.
        call(looks.loads)
        assert gpu.did[-1] == "start"
        looks.loads()
        assert (gpu.did[-1], one.profile) == ("stop", {"missing": "stopped"})

    def test_two_prompts_at_the_same_time(self, monkeypatch, call):
        gpu, one, other = Gpu(monkeypatch), prompt(), prompt("q")
        looks = self.profiling(gpu)
        looks.begin(one, 2)
        looks.begin(other, 0)
        looks.end("q")
        self.steps(call, looks, "7", [1, 2, 3])
        looks.end("p")
        assert one.reading.wait(5) and (one.profile["steps"], other.profile) == (2, None)

    def test_another_thread_neither_begins_nor_counts(self, monkeypatch, call):
        gpu, one = Gpu(monkeypatch), prompt()
        looks = self.profiling(gpu)
        looks.begin(one, 2)

        def elsewhere(work):
            thread = threading.Thread(target=work)
            thread.start()
            thread.join()

        elsewhere(lambda: self.steps(call, looks, "7", [1]))
        assert gpu.did == []
        self.steps(call, looks, "7", [1])
        elsewhere(lambda: gpu.passes(100))
        self.steps(call, looks, "7", [2, 3])
        looks.end("p")
        assert one.reading.wait(5) and one.profile["steps"] == 2

    def test_only_the_last_few_are_kept(self, monkeypatch, call):
        looks = self.profiling(Gpu(monkeypatch))
        prompts = [prompt(f"{number}") for number in range(profiling.KEPT + 1)]
        for one in prompts:
            looks.begin(one, 2)
            self.steps(call, looks, "7", [1, 2, 3], name=one.id)
            looks.end(one.id)
            assert one.reading.wait(5)
        assert [one.profile is None for one in prompts] == [True] + [False] * profiling.KEPT


def test_the_innermost_of_some_files():
    sampler, model = calls_from(SAMPLERS), calls_from(MODELS)
    assert innermost(SAMPLERS, MODELS) == ""
    assert sampler(innermost, SAMPLERS, MODELS) == SAMPLERS
    assert sampler(model, innermost, SAMPLERS, MODELS) == MODELS
    assert sampler(model, innermost, SAMPLERS) == SAMPLERS
