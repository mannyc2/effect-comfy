import json

import pytest

from bridge.watching import MAX_LOADS, MAX_NODES, MAX_PROMPTS, MAX_SPANS, MAX_STEPS, Held, Named, Watching

GB = 1024**3


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def watching(clock):
    return Watching(clock, wall=lambda: 1000.0)


def flux(held, dynamic=False):
    return Held(1, Named("Flux", "model"), "cuda:0", 12 * GB, held, dynamic)


def vae(held):
    return Held(2, Named("AutoencoderKL", "vae"), "cuda:0", GB, held)


def run(watching, clock, prompt, nodes, present=None):
    """One prompt whose nodes each take a second. `nodes` are ids with the keys of their results."""
    watching.begin(prompt)
    for name, key in nodes.items():
        watching.start(prompt, name, key, None, [])
        clock.now += 1
        watching.finish(prompt, name, [])
    watching.end(prompt, present, [])


def test_a_node_has_its_time_and_its_steps(watching, clock):
    watching.begin("p")
    clock.now = 0.5
    watching.start("p", "3", None, None, [])
    for step in (1, 2):
        clock.now += 1
        watching.step("p", "3", step)
    watching.finish("p", "3", [])
    watching.end("p", None, [])
    found = watching.look("p")
    assert (found["state"], found["began"], found["ms"]) == ("ended", 1000_000, 2500)
    assert found["nodes"] == {"3": {"at": 500, "ms": 2000, "steps": [[1, 1500], [2, 2500]]}}
    json.dumps(found)


def test_a_step_is_a_number_whatever_a_node_counts_with(watching):
    class Three:
        def __float__(self):
            return 3.0

    watching.begin("p")
    watching.start("p", "3", None, None, [])
    for value in (Three(), float("nan")):
        watching.step("p", "3", value)
    assert json.loads(json.dumps(watching.look("p")))["nodes"]["3"]["steps"] == [[3, 0]]


def test_a_node_from_the_cache_only_ends_and_is_not_told(watching):
    watching.begin("p")
    watching.finish("p", "4", [])
    assert watching.look("p")["nodes"] == {}


def test_a_node_that_failed_ends_with_its_prompt(watching, clock):
    watching.begin("p")
    watching.start("p", "3", 7, None, [])
    clock.now = 2
    watching.end("p", set(), [])
    assert watching.look("p")["nodes"]["3"]["ms"] == 2000
    assert watching.busy() is None
    # ComfyUI never had its result, so it did not drop it either.
    watching.begin("q")
    watching.start("q", "3", 7, None, [])
    assert "had" not in watching.look("q")["nodes"]["3"]


def test_a_result_that_was_dropped_says_during_which_prompt(watching, clock):
    run(watching, clock, "a", {"4": 11}, present={11})
    run(watching, clock, "b", {"4": 22}, present={22})
    clock.now += 60
    run(watching, clock, "c", {"4": 11}, present={11})
    assert watching.look("c")["nodes"]["4"]["had"] == {"why": "room", "ago": 60_000, "by": "b"}
    assert "had" not in watching.look("a")["nodes"]["4"]


@pytest.mark.parametrize(("ours", "why"), [(True, "idle"), (False, "emptied")])
def test_a_memory_that_was_emptied_says_who_did(watching, clock, ours, why):
    run(watching, clock, "a", {"4": 11}, present={11})
    if ours:
        watching.idle()
    watching.emptied()
    clock.now += 1
    run(watching, clock, "b", {"4": 11}, present={11})
    assert watching.look("b")["nodes"]["4"]["had"] == {"why": why, "ago": 1000}


def test_a_result_that_is_still_there_was_not_dropped(watching, clock):
    # As ComfyUI's --force-output-rerun has it.
    run(watching, clock, "a", {"9": 11}, present={11})
    run(watching, clock, "b", {"9": 11}, present={11})
    assert "had" not in watching.look("b")["nodes"]["9"]


def test_a_model_that_had_to_go_says_for_which(watching, clock):
    watching.begin("a")
    watching.start("a", "3", None, None, [])
    watching.load("a", "3", clock.now, [1], [], [flux(12 * GB)])
    watching.finish("a", "3", [flux(12 * GB)])
    watching.start("a", "8", None, None, [flux(12 * GB)])
    clock.now = 5
    watching.load("a", "8", 4, [2], [flux(12 * GB)], [vae(GB)])
    watching.finish("a", "8", [vae(GB)])
    watching.end("a", None, [vae(GB)])
    found = watching.look("a")
    assert found["out"] == [{"node": "8", "kind": "model", "model": "Flux", "at": 5000, "freed": 12 * GB}]
    assert [(load["model"], load["was"], load["held"]) for load in found["loads"]] == [
        ("Flux", 0, 12 * GB),
        ("AutoencoderKL", 0, GB),
    ]
    clock.now = 65
    watching.begin("b")
    watching.start("b", "3", None, None, [vae(GB)])
    watching.load("b", "3", clock.now, [1], [vae(GB)], [flux(12 * GB)])
    needed = {"kind": "vae", "model": "AutoencoderKL"}
    assert watching.look("b")["loads"][0]["gone"] == {"why": "room", "ago": 60_000, "by": "a", "for": needed}


def test_all_models_go_when_a_node_runs_out_of_memory(watching, clock):
    watching.begin("a")
    watching.start("a", "3", None, None, [])
    watching.load("a", "3", 0, [1], [vae(GB)], [flux(12 * GB), vae(GB)])
    clock.now = 5
    # ComfyUI unloads them before it says that the prompt is over.
    watching.end("a", None, [])
    clock.now = 65
    watching.begin("b")
    watching.start("b", "3", None, None, [])
    watching.load("b", "3", 65, [1, 2], [], [flux(12 * GB), vae(GB)])
    # Nothing had to make room for them, and they were last seen when they were loaded.
    assert watching.look("a")["out"] == []
    assert [load["gone"] for load in watching.look("b")["loads"]] == [{"why": "other", "ago": 65_000}] * 2


def test_a_dynamic_model_counts_as_it_is_when_its_node_ends(watching, clock):
    watching.begin("a")
    watching.start("a", "3", None, None, [])
    watching.load("a", "3", 0, [1], [], [flux(0, dynamic=True)])
    clock.now = 9
    watching.finish("a", "3", [flux(11 * GB, dynamic=True)])
    load = watching.look("a")["loads"][0]
    assert (load["was"], load["held"], load["dynamic"]) == (0, 11 * GB, True)


def test_a_model_asked_for_again_and_again_is_one_load(watching, clock):
    watching.begin("a")
    watching.start("a", "3", None, None, [])
    for _ in range(4):
        clock.now += 1
        watching.load("a", "3", clock.now - 0.5, [2], [vae(GB)], [vae(GB)])
    (load,) = watching.look("a")["loads"]
    assert (load["at"], load["ms"]) == (500, 2000)


def test_a_load_that_goes_on_is_told_meanwhile(watching, clock):
    watching.begin("a")
    watching.start("a", "3", None, None, [])
    clock.now = 1
    watching.loads("a", "3", 0.5)
    clock.now = 4
    found = watching.look("a")
    assert found["nodes"]["3"]["spent"] == {"moves": 3500}
    assert found["spans"] == [{"node": "3", "what": "moves", "at": 500, "ms": 3500}]
    # Once it is over, it is told once.
    watching.load("a", "3", 0.5, [2], [], [vae(GB)])
    clock.now = 5
    found = watching.look("a")
    assert found["nodes"]["3"]["spent"] == {"moves": 3500}
    assert [each["ms"] for each in found["spans"]] == [3500]


def test_two_prompts_at_once_keep_apart(watching, clock):
    watching.begin("a")
    watching.start("a", "1", None, None, [])
    watching.begin("b")
    watching.start("b", "1", None, None, [])
    assert watching.busy()[0].id == "b"
    watching.finish("b", "1", [])
    watching.end("b", None, [])
    assert watching.busy()[0].id == "a"
    assert watching.look("a")["state"] == "running"


def test_a_node_that_waits_for_others_is_not_at_work(watching, clock):
    watching.begin("a")
    watching.start("a", "1", None, None, [])
    watching.pending("a", "1")
    assert watching.busy() is None
    clock.now = 3
    watching.start("a", "1", None, None, [])
    clock.now = 4
    watching.finish("a", "1", [])
    assert watching.look("a")["nodes"]["1"] == {"at": 3000, "ms": 1000}


def test_nothing_grows_without_end(watching, clock):
    watching.begin("waits")
    watching.start("waits", "1", None, None, [])
    for number in range(MAX_PROMPTS + 20):
        run(watching, clock, str(number), {"1": number}, present={number})
    assert watching.look("0")["state"] == "unknown"
    # One that is still going on stays, however old it is.
    assert watching.look("waits")["state"] == "running"

    watching.begin("p")
    watching.start("p", "0", None, None, [])
    for step in range(10 * MAX_STEPS):
        clock.now += 0.001
        watching.step("p", "0", step)
    prompt, _ = watching.busy()
    for index in range(10 * MAX_SPANS):
        watching.spent(prompt, "0", "reads" if index % 2 else "moves", index, index + 0.5 + index / 10_000)
    for name in range(MAX_NODES + 10):
        watching.start("p", f"n{name}", None, None, [])
    found = watching.look("p")
    assert len(found["nodes"]["0"]["steps"]) <= MAX_STEPS
    assert len(found["spans"]) <= MAX_SPANS
    assert len(found["nodes"]) == MAX_NODES
    # What is left out of the spans still counts in the sums.
    assert found["nodes"]["0"]["spent"]["reads"] > MAX_SPANS * 1000

    watching.begin("swaps")
    watching.start("swaps", "3", None, None, [])
    for _ in range(MAX_LOADS):
        watching.load("swaps", "3", clock.now, [2], [flux(12 * GB)], [vae(GB)])
        watching.load("swaps", "3", clock.now, [1], [vae(GB)], [flux(12 * GB)])
    assert len(watching.look("swaps")["out"]) == MAX_LOADS


def test_the_least_memory_is_told_with_its_node(watching):
    watching.begin("p")
    prompt = watching.going()
    for free, node in ((5 * GB, "1"), (GB, "3"), (2 * GB, "8")):
        watching.free(prompt, "gpu", free, 24 * GB, node)
    assert watching.look("p")["memory"] == {"gpu": {"least": GB, "total": 24 * GB, "node": "3"}}


def test_a_node_that_unloads_everything_again_needed_no_room(watching):
    watching.begin("p")
    watching.start("p", "5", None, None, [vae(GB)])
    watching.load("p", "5", 0, [1], [vae(GB)], [flux(12 * GB), vae(GB)])
    watching.finish("p", "5", [])
    watching.start("p", "6", None, None, [])
    watching.load("p", "6", 0, [2, 1], [], [flux(12 * GB), vae(GB)])
    found = watching.look("p")
    assert found["out"] == []
    assert [load["gone"]["why"] for load in found["loads"] if load["node"] == "6"] == ["other", "other"]
