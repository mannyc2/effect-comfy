"""The add-on in a real ComfyUI, on the CPU, in a container of its own.

COMFYUI_IMAGE=effect-comfy-fixtures/comfyui:0.48.0 uv run pytest -m comfyui
"""

import json
import os
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from contextlib import contextmanager
from pathlib import Path

import pytest

pytestmark = pytest.mark.comfyui

HERE = Path(__file__).parent
IMAGE = os.environ.get("COMFYUI_IMAGE", "effect-comfy-fixtures/comfyui:0.48.0")
SOURCE = os.environ.get("COMFYUI_SOURCE")
CACHES = {"default": "", "classic": "--cache-classic", "lru": "--cache-lru 10", "none": "--cache-none"}


def docker(*arguments):
    return subprocess.run(["docker", *arguments], check=True, capture_output=True, text=True).stdout.strip()


class ComfyUI:
    def __init__(self, base, cache):
        self.base = base
        # The only cache that keeps more than the last prompt had, so that what a
        # session let go of stays in the memory.
        self.keeps_old = cache == "lru"

    def ask(self, path, body=None, headers=None):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(
            self.base + path, data, {"Content-Type": "application/json", **(headers or {})}
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as answer:
                return answer.status, json.loads(answer.read() or b"null")
        except urllib.error.HTTPError as error:
            text = error.read()
            try:
                return error.code, json.loads(text)
            except ValueError:
                return error.code, text

    def runs(self, label):
        return self.ask("/probe/runs")[1].get(label, 0)

    def until(self, done):
        for _ in range(600):
            if done():
                return
            time.sleep(0.02)
        raise TimeoutError

    def wait(self, prompt):
        for _ in range(600):
            found = self.ask(f"/history/{prompt}")[1]
            if prompt in found:
                return found[prompt]
            time.sleep(0.05)
        raise TimeoutError(prompt)


class Program:
    """What the library does, in short."""

    def __init__(self, comfyui, lease=60):
        self.comfyui = comfyui
        self.key = self.ask("sessions/open", protocol=1, lease=lease)["key"]

    def ask(self, path, **body):
        status, found = self.comfyui.ask(f"/api/effect_comfy/{path}", body, {"X-Effect-Comfy-Key": self.key_or_none()})
        assert status == 200, found
        return found

    def key_or_none(self):
        return getattr(self, "key", "")

    def body(self, nodes, keep, step=None):
        """`nodes` may name a held value as `{"held": ref}`; `keep` lists `(node, slot)`."""
        step = step or str(uuid.uuid4())
        prompt = {}
        for name, (class_type, inputs) in nodes.items():
            linked = {}
            for field, value in inputs.items():
                if isinstance(value, dict):
                    given = f"value:{value['held']}"
                    prompt[given] = {
                        "class_type": "EffectComfyValue",
                        "inputs": {"step": step, "value": value["held"]},
                    }
                    value = [given, 0]
                linked[field] = value
            prompt[name] = {"class_type": class_type, "inputs": {**linked, "effect_comfy_call": f"{step}:{name}"}}
        before = None
        for index, (name, slot) in enumerate(keep):
            inputs = {"step": step, "slot": f"{name}.{slot}", "value": [name, slot]}
            if before is not None:
                inputs["before"] = [before, 0]
            before = f"keep:{index}"
            prompt[before] = {"class_type": "EffectComfyKeep", "inputs": inputs}
        prompt["step"] = {
            "class_type": "EffectComfyStep",
            "inputs": {"step": step, **({} if before is None else {"kept": [before, 0]})},
        }
        extra = {"effect_comfy": {"key": self.key, "step": step}}
        return {"prompt": prompt, "prompt_id": step, "extra_data": extra, "partial_execution_targets": ["step"]}

    def run(self, nodes, keep, targets=()):
        body = self.body(nodes, keep)
        body["partial_execution_targets"] += targets
        status, queued = self.comfyui.ask("/prompt", body)
        assert (status, queued.get("node_errors")) == (200, {}), queued
        step = body["prompt_id"]
        history = self.comfyui.wait(step)
        return step, history, self.ask("steps/collect", step=step)

    def call(self, class_type, **inputs):
        """Runs one node and gives a reference to its first output, and what it is."""
        step, history, found = self.run({"n": (class_type, inputs)}, [("n", 0)])
        assert found["finished"], history["status"]
        return f"{step}.n.0", found["values"]["n.0"]["items"][0]


@contextmanager
def started(cache="default", options=(), arguments=""):
    """A ComfyUI with the add-on in its custom_nodes folder, and its container's name."""
    command = docker("image", "inspect", IMAGE, "--format", "{{index .Config.Cmd 2}}")
    name = f"effect-comfy-bridge-test-{uuid.uuid4().hex[:8]}"
    docker(
        *("run", "--detach", "--init", "--name", name, "--publish", "127.0.0.1::8188"),
        # As the image's own compose file has it: nothing ComfyUI writes stays.
        *("--tmpfs", "/run/comfyui:mode=1777", "--tmpfs", "/tmp:mode=1777"),
        *(("--volume", f"{SOURCE}:/comfyui") if SOURCE else ()),
        *("--volume", f"{HERE.parent}:/comfyui/custom_nodes/effect-comfy-bridge:ro"),
        *("--volume", f"{HERE / 'probe_nodes'}:/comfyui/custom_nodes/probe_nodes:ro"),
        *options,
        *(IMAGE, "sh", "-c", f"{command} {CACHES[cache]} {arguments}"),
    )
    try:
        running = ComfyUI(f"http://{docker('port', name, '8188').splitlines()[0]}", cache)
        for _ in range(240):
            try:
                if running.ask("/system_stats")[0] == 200:
                    break
            except OSError:
                time.sleep(0.5)
        else:
            raise TimeoutError(docker("logs", "--tail", "50", name))
        yield running, name
    finally:
        subprocess.run(["docker", "rm", "--force", "--volumes", name], check=False, capture_output=True)


@pytest.fixture(scope="module", params=CACHES)
def comfyui(request):
    with started(request.param) as (running, _):
        yield running


@pytest.fixture
def label():
    return uuid.uuid4().hex


@pytest.fixture
def program(comfyui):
    return Program(comfyui)


def test_a_node_runs_once_per_call(comfyui, program, label):
    assert [program.call("ProbeCount", label=label)[1]["integer"] for _ in range(3)] == ["1", "2", "3"]


def test_two_equal_nodes_in_one_step_both_run(comfyui, program, label):
    nodes = {name: ("ProbeCount", {"label": label}) for name in ("a", "b")}
    _, _, found = program.run(nodes, [("a", 0), ("b", 0)])
    assert sorted(found["values"][f"{name}.0"]["items"][0]["integer"] for name in nodes) == ["1", "2"]


def test_a_held_value_is_used_without_running_its_node_again(comfyui, program, label):
    held, _ = program.call("ProbeCount", label=label)
    for _ in range(2):
        found = program.call("ProbeAdd", label=f"{label}+", a={"held": held}, b=10)[1]
        assert found == {"kind": "integer", "integer": "11"}
    assert (comfyui.runs(label), comfyui.runs(f"{label}+")) == (1, 2)


def test_a_step_sent_twice_runs_once(comfyui, program, label):
    body = program.body({"n": ("ProbeCount", {"label": label})}, [("n", 0)])
    assert comfyui.ask("/prompt", body)[0] == 200
    status, refused = comfyui.ask("/prompt", body)
    assert (status, refused["error"]["type"]) == (400, "no_prompt")
    comfyui.wait(body["prompt_id"])
    program.call("ProbeCount", label=f"{label}, after")
    assert comfyui.runs(label) == 1


def test_a_failed_node_leaves_the_earlier_values(comfyui, program, label):
    held, _ = program.call("ProbeCount", label=label)
    _, history, found = program.run({"n": ("ProbeFail", {"label": label, "after": {"held": held}})}, [("n", 0)])
    assert (history["status"]["status_str"], found["finished"]) == ("error", False)
    assert program.call("ProbeAdd", label=label, a={"held": held}, b=1)[1]["integer"] == "2"


def test_one_wrong_input_stops_the_whole_step(comfyui, program, label):
    nodes = {"good": ("ProbeCount", {"label": label}), "bad": ("ProbeAdd", {"label": label, "a": "x", "b": 1})}
    status, refused = comfyui.ask("/prompt", program.body(nodes, [("good", 0), ("bad", 0)]))
    assert (status, list(refused["node_errors"])) == (400, ["bad"])
    assert comfyui.runs(label) == 0


def test_lists_and_blocked_outputs(comfyui, program, label):
    step, _, found = program.run({"n": ("ProbeList", {"label": label})}, [("n", 0), ("n", 1)])
    assert [len(found["values"][slot]["items"]) for slot in ("n.0", "n.1")] == [3, 1]
    # As in a workflow, a node that reads a list runs once for each of its values.
    add = {"label": label, "a": {"held": f"{step}.n.0"}, "b": 1}
    _, _, found = program.run({"n": ("ProbeAdd", add)}, [("n", 0)])
    assert [item["integer"] for item in found["values"]["n.0"]["items"]] == ["2", "3", "4"]
    _, history, found = program.run({"n": ("ProbeBlocked", {"label": label})}, [("n", 0), ("n", 1)])
    assert found["finished"], history["status"]
    assert found["values"] == {"n.1": {"items": [{"kind": "integer", "integer": "5"}], "more": 0}}


def test_a_node_with_no_outputs_reports_what_it_shows(comfyui, program, label):
    held, _ = program.call("ProbeCount", label=label)
    _, history, found = program.run({"n": ("ProbeEnd", {"label": f"{label}!", "value": {"held": held}})}, [], ["n"])
    assert (found["finished"], history["outputs"]["n"]) == (True, {"seen": ["1"]})
    assert comfyui.runs(f"{label}!") == 1


def test_what_a_latent_is(comfyui, program, label):
    held, found = program.call("ProbeLatent", label=label)
    assert found == {"kind": "other", "type": "dict"}
    samples = program.ask("values/describe", value=held)["items"][0]["entries"]["samples"]
    assert (samples["shape"], samples["nan"], samples["range"]) == ([1, 4, 2, 2], True, None)


def test_the_queue_and_the_history_open_nothing(comfyui, program, label):
    held, _ = program.call("ProbeCount", label=label)
    step = held.split(".")[0]
    seen = json.dumps(comfyui.ask(f"/history/{step}")[1])
    assert step in seen and program.key not in seen
    # A stranger copies the prompt from the history, with a node that reads the value.
    theft = {
        "v": {"class_type": "EffectComfyValue", "inputs": {"step": step, "value": held}},
        "p": {"class_type": "PreviewAny", "inputs": {"source": ["v", 0]}},
    }
    assert comfyui.ask("/prompt", {"prompt": theft})[0] == 400
    stranger = Program(comfyui)
    body = stranger.body({"n": ("ProbeAdd", {"label": label, "a": {"held": held}, "b": 1})}, [("n", 0)])
    assert comfyui.ask("/prompt", body)[0] == 200
    assert comfyui.wait(body["prompt_id"])["status"]["status_str"] == "error"
    assert comfyui.runs(label) == 1


def test_a_closed_session_ends_its_queued_steps(comfyui, program, label):
    held, _ = program.call("ProbeCount", label=label)
    slow = program.body({"n": ("ProbeSleep", {"label": label, "seconds": 1.0})}, [("n", 0)])
    after = program.body({"n": ("ProbeAdd", {"label": f"{label}+", "a": {"held": held}, "b": 1})}, [("n", 0)])
    assert [comfyui.ask("/prompt", body)[0] for body in (slow, after)] == [200, 200]
    program.ask("sessions/close")
    for body in (slow, after):
        assert comfyui.wait(body["prompt_id"])["status"]["status_str"] == "error"
    assert comfyui.runs(f"{label}+") == 0


def test_a_session_that_ends_leaves_a_running_prompt_alone(comfyui, program, label):
    held = [f"{label} {n}" for n in range(2)]
    for name in held:
        program.call("ProbeModel", label=name, unloading=1.0)
    # Somebody's plain prompt needs the memory that the program's models take.
    workflow = {
        "1": {"class_type": "ProbeModel", "inputs": {"label": label, "unloading": 0.0}},
        "2": {"class_type": "ProbeRoom", "inputs": {"label": label, "model": ["1", 0]}},
    }
    prompt = comfyui.ask("/prompt", {"prompt": workflow})[1]["prompt_id"]
    comfyui.until(lambda: any(comfyui.runs(f"{name} unloading") for name in held))
    program.ask("sessions/close")
    # It did not wait for the prompt.
    assert comfyui.ask(f"/history/{prompt}")[1] == {}
    history = comfyui.wait(prompt)
    assert history["status"]["status_str"] == "success", history["status"]["messages"]
    # And the memory is free once the prompt is over, though no other follows.
    if not comfyui.keeps_old:
        comfyui.until(lambda: all(comfyui.runs(f"{name} freed") == 1 for name in held))


def test_a_busy_server_lets_go_between_two_prompts(comfyui, program, label):
    if comfyui.keeps_old:
        pytest.skip("this cache keeps the model")
    program.call("ProbeModel", label=label, unloading=0.0)
    prompts = []
    for n in range(3):
        workflow = {
            "1": {"class_type": "ProbeSleep", "inputs": {"label": f"{label} {n}", "seconds": 0.0}},
            "2": {"class_type": "ProbeSleep", "inputs": {"label": ["1", 0], "seconds": 1.0}},
            "3": {"class_type": "PreviewAny", "inputs": {"source": ["2", 0]}},
        }
        prompts.append(comfyui.ask("/prompt", {"prompt": workflow})[1]["prompt_id"])
    # In the second node ComfyUI's cache has dropped the model, and only the session has it.
    comfyui.until(lambda: comfyui.runs(f"{label} 0") == 2)
    program.ask("sessions/close")
    assert comfyui.runs(f"{label} freed") == 0
    comfyui.until(lambda: comfyui.runs(f"{label} freed") == 1)
    assert comfyui.ask(f"/history/{prompts[-1]}")[1] == {}
    comfyui.wait(prompts[-1])


def test_a_prompt_queued_before_the_session_reads_nothing_of_it(comfyui, program, label):
    """A stranger knows the step's name beforehand, and has their prompt wait until the step has run."""
    step = str(uuid.uuid4())
    slow = program.body({"n": ("ProbeSleep", {"label": f"{label} slow", "seconds": 1.0})}, [("n", 0)])
    assert comfyui.ask("/prompt", slow)[0] == 200
    stranger = Program(comfyui)
    theft = {
        "v": {"class_type": "EffectComfyValue", "inputs": {"step": step, "value": f"{step}.n.0"}},
        "p": {"class_type": "PreviewAny", "inputs": {"source": ["v", 0]}},
        "s": {"class_type": "EffectComfyStep", "inputs": {"step": step}},
    }
    assert comfyui.ask("/prompt", {"prompt": theft, "number": 1e9})[0] == 400
    ticket = {"effect_comfy": {"key": stranger.key, "step": step}}
    status, queued = comfyui.ask("/prompt", {"prompt": theft, "number": 1e9, "extra_data": ticket})
    assert status == 200
    stranger.ask("sessions/close")
    body = program.body({"n": ("ProbeCount", {"label": label})}, [("n", 0)], step)
    assert comfyui.ask("/prompt", body)[0] == 200
    history = comfyui.wait(queued["prompt_id"])
    assert program.ask("steps/collect", step=step)["finished"]
    assert (history["status"]["status_str"], history["outputs"]) == ("error", {})


def test_other_prompts_run_as_before(comfyui, program, label):
    workflow = {
        "1": {"class_type": "EmptyImage", "inputs": {"width": 8, "height": 8, "batch_size": 1, "color": 1}},
        "2": {"class_type": "PreviewImage", "inputs": {"images": ["1", 0]}},
    }
    status, queued = comfyui.ask("/prompt", {"prompt": workflow, "extra_data": {"note": "mine"}})
    assert status == 200
    history = comfyui.wait(queued["prompt_id"])
    assert history["status"]["status_str"] == "success"
    assert history["prompt"][3]["note"] == "mine"


def test_the_nodes_are_known_and_marked_for_developers(comfyui):
    for name in ("EffectComfyValue", "EffectComfyKeep", "EffectComfyStep"):
        found = comfyui.ask(f"/object_info/{name}")[1][name]
        assert found["dev_only"] is True


def test_on_demand_it_unloads_and_ends_once_nobody_uses_it():
    copy = "/effect-comfy/effect-comfy-bridge"
    options = (
        *("--env", "EFFECT_COMFY_UNLOAD_AFTER=1", "--env", "EFFECT_COMFY_STOP_AFTER=3"),
        # Beside the copy in custom_nodes: only one of the two is to be used.
        *("--volume", f"{HERE.parent}:{copy}:ro"),
    )
    with started(options=options, arguments=f"--extra-model-paths-config {copy}/on_demand/paths.yaml") as (it, name):
        greeting = it.ask("/api/effect_comfy/greet", {})[1]
        assert (greeting["onDemand"], greeting["stays"]) == (True, True)
        # An open session keeps it, also with nothing to run.
        program = Program(it)
        program.call("ProbeCount", label="a")
        time.sleep(5)
        assert it.ask("/api/effect_comfy/greet", {})[1]["stays"]
        program.ask("sessions/close")
        ended = subprocess.run(["docker", "wait", name], capture_output=True, text=True, timeout=30, check=True)
        assert ended.stdout.strip() == "0"
        log = subprocess.run(["docker", "logs", name], capture_output=True, text=True, check=True)
        for said in ("is here twice", "the models leave the memory", "nobody has used this ComfyUI", "Stopped server"):
            assert said in log.stdout + log.stderr
