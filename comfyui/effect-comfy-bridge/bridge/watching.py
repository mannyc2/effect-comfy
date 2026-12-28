"""What ComfyUI does while a prompt runs, noted as it happens: which node ran when,
which models it loaded and what had to go for them, which results ComfyUI had
before and dropped, what came from the disk, and what its worker was busy with.

Nothing here knows ComfyUI: `hooks.py` tells it what happens. That is on ComfyUI's
worker thread, so each call is short, and nothing of ComfyUI's is kept but numbers,
names and ids: a model or a value that is held here would never leave the memory.

Times are seconds of `time.perf_counter` inside, and milliseconds since the prompt
began in what `look` gives.
"""

import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from math import isfinite
from typing import Any

# How many prompts are remembered, and how many results of nodes and models.
MAX_PROMPTS = 50
MAX_RESULTS = 5000
MAX_MODELS = 200

# Of one prompt. A node that reports more steps than this is noted with every
# second one, then every fourth, and so on.
MAX_NODES = 1000
MAX_LOADS = 200
MAX_STEPS = 200
MAX_SPANS = 200

# What is less than this of a model is not worth telling: buffers, and the like.
SMALLEST = 1024 * 1024


@dataclass(slots=True)
class Gone:
    """Why something that ComfyUI had is not there any more.

    `why` is `room` when something else needed the place, `emptied` when ComfyUI
    was told to free its memory, `idle` when this add-on told it to because nothing
    ran, and `other` when it isn't known. Then `at` is when it was last seen there.
    """

    why: str
    at: float
    # The prompt that ran when it went, and the model that needed the place.
    by: str | None = None
    to: "Named | None" = None

    def told(self, now: float) -> dict[str, Any]:
        found: dict[str, Any] = {"why": self.why, "ago": _ms(now - self.at)}
        if self.by is not None:
            found["by"] = self.by
        if self.to is not None:
            found["for"] = self.to.told()
        return found


@dataclass(slots=True, frozen=True)
class Named:
    """What a model is called: its class, or None when that isn't ComfyUI's own, and its kind."""

    name: str | None
    kind: str

    def told(self) -> dict[str, Any]:
        return {"kind": self.kind} if self.name is None else {"kind": self.kind, "model": self.name}


@dataclass(slots=True)
class Held:
    """A model as it is at one moment. `held` is how much of it is where it computes."""

    key: int
    named: Named
    device: str
    size: int
    held: int
    # With DynamicVRAM a model comes in while it is used, and what `size` counts
    # is not what it takes there.
    dynamic: bool = False


@dataclass(slots=True)
class Known:
    """A model as it was when it was last looked at."""

    named: Named
    held: int
    seen: float
    gone: Gone | None = None


@dataclass(slots=True)
class Load:
    """That a node asked for a model to be where it computes."""

    node: str
    model: Held
    at: float
    was: int
    gone: Gone | None
    took: float = 0.0


@dataclass(slots=True)
class Out:
    """That a model, or a part of it, had to go while a node ran."""

    node: str
    named: Named
    at: float
    freed: int


@dataclass(slots=True)
class Node:
    at: float
    ended: float | None = None
    key: int | None = None
    had: Gone | None = None
    check: str | None = None
    steps: list[tuple[float, float]] = field(default_factory=list)
    # Every how many-th step is noted, and how many went by since the last one.
    stride: int = 1
    skipped: int = 0
    spent: dict[str, float] = field(default_factory=dict)
    # Bytes from the disk, and for how long they came.
    read: int = 0
    reading: float = 0.0


@dataclass(slots=True)
class Span:
    node: str
    what: str
    at: float
    until: float


@dataclass(slots=True)
class Least:
    """The least memory that was free, of how much, and the node that ran then."""

    free: int
    total: int
    node: str | None


@dataclass(slots=True)
class Prompt:
    id: str
    at: float
    wall: float
    ended: float | None = None
    nodes: dict[str, Node] = field(default_factory=dict)
    loads: list[Load] = field(default_factory=list)
    out: list[Out] = field(default_factory=list)
    spans: list[Span] = field(default_factory=list)
    # Spans shorter than this are only in the sums of their node.
    shortest: float = 0.0
    # Of each kind of memory: `ram` is the computer's, and `gpu` the GPU's.
    memory: dict[str, Least] = field(default_factory=dict)
    # How long this add-on took itself, on ComfyUI's worker and beside it.
    own: float = 0.0
    # The add-on took too much of its time, so it goes on without being looked at.
    unseen: bool = False
    # What a close look at some steps saw, or why there was none, when the prompt asked for one (`profiling.py`). Its
    # `reading` is there from the end of the prompt on, and set once it is known.
    profile: dict[str, Any] | None = None
    reading: threading.Event | None = None


def _ms(seconds: float) -> int:
    return max(0, round(seconds * 1000))


class Watching:
    """What was noted of the last prompts."""

    def __init__(self, clock: Callable[[], float] = time.perf_counter, wall: Callable[[], float] = time.time):
        self.clock = clock
        self._wall = wall
        self._prompts: OrderedDict[str, Prompt] = OrderedDict()
        # The nodes that have started and not ended, the last one last. ComfyUI's
        # worker is in that one, as the ones before it wait for an answer from elsewhere.
        self._open: list[tuple[Prompt, str]] = []
        # By the hash of ComfyUI's own key for them: None while ComfyUI has it.
        self._results: OrderedDict[int, Gone | None] = OrderedDict()
        self._models: dict[int, Known] = {}
        # The load that goes on now, for whoever asks meanwhile, and since when.
        self._loading: tuple[str, str, float] | None = None
        self._why = "emptied"
        self._emptied: Gone | None = None
        # The parts that are off, and why.
        self.off: dict[str, str] = {}

    # --- While a prompt runs, on ComfyUI's worker thread ---

    def begin(self, prompt_id: str) -> None:
        # ComfyUI takes a prompt with an id that it had before.
        self._prompts.pop(prompt_id, None)
        self._prompts[prompt_id] = Prompt(prompt_id, self.clock(), self._wall())
        # One that waits for an answer from elsewhere can be older than fifty others.
        over = [name for name, prompt in self._prompts.items() if prompt.ended is not None]
        for name in over[: max(0, len(self._prompts) - MAX_PROMPTS)]:
            del self._prompts[name]

    def has_dropped(self, key: int) -> bool:
        """Whether ComfyUI had the result with this key, and has it no more."""
        return self._results.get(key) is not None

    def start(self, prompt_id: str, node_id: str, key: int | None, check: str | None, held: list[Held] | None) -> None:
        """A node runs. `key` is the hash of ComfyUI's key for its result."""
        prompt = self._prompts.get(prompt_id)
        if prompt is None or len(prompt.nodes) >= MAX_NODES:
            return
        now = self.clock()
        self._changed(held, now, prompt, node_id, None)
        had = None if key is None else self._results.get(key)
        prompt.nodes[node_id] = Node(now, key=key, had=had, check=check)
        self._open.append((prompt, node_id))

    def pending(self, prompt_id: str, node_id: str) -> None:
        """A node that started waits for others: for inputs that it only now asks for, or for nodes that it made."""
        self._open = [each for each in self._open if each[0].id != prompt_id or each[1] != node_id]

    def step(self, prompt_id: str, node_id: str, value: float) -> None:
        prompt = self._prompts.get(prompt_id)
        node = None if prompt is None else prompt.nodes.get(node_id)
        if node is None:
            return
        node.skipped += 1
        if node.skipped < node.stride:
            return
        node.skipped = 0
        # A node can count with what numpy or PyTorch have for a number.
        value = float(value)
        if not isfinite(value):
            return
        node.steps.append((value, self.clock()))
        if len(node.steps) > MAX_STEPS:
            del node.steps[::2]
            node.stride *= 2

    def loads(self, prompt_id: str, node_id: str, at: float) -> None:
        """ComfyUI is asked for models. What came of it is noted with `load`."""
        self._loading = (prompt_id, node_id, at)

    def load(
        self,
        prompt_id: str,
        node_id: str,
        began: float,
        wanted: Iterable[int],
        before: Iterable[Held],
        after: Iterable[Held],
    ) -> None:
        """ComfyUI was asked for models. `before` and `after` are all that it has."""
        self._loading = None
        prompt = self._prompts.get(prompt_id)
        if prompt is None:
            return
        now = self.clock()
        was = {each.key: each.held for each in before}
        self._changed(before, began, prompt, node_id, None)
        there = {each.key: each for each in after}
        asked = [there[key] for key in wanted if key in there]
        for index, model in enumerate(asked):
            known = self._models.get(model.key)
            gone = None if known is None else known.gone
            before_it = was.get(model.key, 0)
            found = next((each for each in prompt.loads if each.node == node_id and each.model.key == model.key), None)
            if found is None:
                if len(prompt.loads) >= MAX_LOADS:
                    continue
                found = Load(node_id, model, began, before_it, gone)
                prompt.loads.append(found)
            else:
                found.model = model
            # They come together, so what it took is told of one of them.
            if index == 0:
                found.took += now - began
        needed = asked[0].named if asked else None
        self._changed(after, now, prompt, node_id, needed, keep={each.key for each in asked})
        self.spent(prompt, node_id, "moves", began, now)

    def finish(self, prompt_id: str, node_id: str, held: list[Held] | None) -> bool:
        """A node is done, or its result was there already, and then it never started. Tells whether it had."""
        prompt = self._prompts.get(prompt_id)
        node = None if prompt is None else prompt.nodes.get(node_id)
        if prompt is None or node is None or node.ended is not None:
            return False
        node.ended = self.clock()
        self._open = [each for each in self._open if each != (prompt, node_id)]
        if node.key is not None:
            self._made(node.key)
        # A node can unload everything once it is done. The others then did not go for the model that it had loaded.
        there = {each.key for each in held or [] if each.held >= SMALLEST}
        loads = [each for each in self._came(prompt, node_id, held) if each.model.key in there]
        needed = loads[-1].model.named if loads else None
        self._changed(held, node.ended, prompt, node_id, needed, keep={each.model.key for each in loads})
        return True

    def end(self, prompt_id: str, present: set[int] | None, held: list[Held] | None) -> None:
        """A prompt is over, whatever became of it. `present` are the results that ComfyUI still has."""
        prompt = self._prompts.get(prompt_id)
        if prompt is None or prompt.ended is not None:
            return
        now = self.clock()
        for name, node in prompt.nodes.items():
            # A node that failed, or was interrupted, never says that it ended.
            if node.ended is None:
                node.ended = now
                self._came(prompt, name, held)
        self._open = [each for each in self._open if each[0] is not prompt]
        prompt.ended = now
        # ComfyUI unloads all models when it ran out of memory, and after each run with `--disable-smart-memory`.
        self._changed(held, now, prompt, "", None)
        if present is not None:
            for key, gone in self._results.items():
                if gone is None and key not in present:
                    self._results[key] = Gone("room", now, by=prompt_id)

    def emptied(self) -> None:
        """ComfyUI has a new, empty cache."""
        gone = Gone(self._why, self.clock())
        self._why = "emptied"
        self._emptied = gone
        for key, before in self._results.items():
            if before is None:
                self._results[key] = gone

    def idle(self) -> None:
        """This add-on is about to have ComfyUI free its memory."""
        self._why = "idle"

    def _made(self, key: int) -> None:
        self._results[key] = None
        self._results.move_to_end(key)
        while len(self._results) > MAX_RESULTS:
            self._results.popitem(last=False)

    def _came(self, prompt: Prompt, node_id: str, held: list[Held] | None) -> list[Load]:
        """What a node loaded, with what there is of it once the node is done: with DynamicVRAM a model comes in with
        the first steps."""
        there = {each.key: each for each in held or []}
        loads = [each for each in prompt.loads if each.node == node_id]
        for load in loads:
            model = there.get(load.model.key)
            if model is not None and model.held > load.model.held:
                load.model = model
        return loads

    def _changed(
        self,
        held: Iterable[Held] | None,
        now: float,
        prompt: Prompt,
        node_id: str,
        needed: Named | None,
        keep: set[int] = frozenset(),  # type: ignore[assignment]
    ) -> None:
        """Notes which models have less in place than when they were last looked at.

        `needed` is the model that came in the meantime. Without one nothing here
        made them go: ComfyUI was told to free its memory, or a node did it.
        `held` is None when nobody could look, which does not mean that they went.
        """
        if held is None:
            return
        there = {each.key: each for each in held}
        for key, known in self._models.items():
            model = there.get(key)
            has = 0 if model is None else model.held
            freed = known.held - has
            if freed >= SMALLEST and key not in keep:
                if needed is not None:
                    gone = Gone("room", now, by=prompt.id, to=needed)
                    if len(prompt.out) < MAX_LOADS:
                        prompt.out.append(Out(node_id, known.named, now, freed))
                elif self._emptied is not None:
                    gone = self._emptied
                else:
                    gone = Gone("other", known.seen)
                known.gone = gone
            known.held = has
        for key, model in there.items():
            known = self._models.setdefault(key, Known(model.named, model.held, now))
            known.held = model.held
            if model.held >= SMALLEST:
                known.seen = now
                if key in keep:
                    known.gone = None
        while len(self._models) > MAX_MODELS:
            del self._models[next(iter(self._models))]
        self._emptied = None

    # --- From the thread that looks at the worker ---

    def busy(self) -> tuple[Prompt, str] | None:
        """The node that ComfyUI's worker is in."""
        found = self._open
        return found[-1] if found else None

    def waited(self, at: float, until: float) -> None:
        """All nodes that have started wait. Of the one that the worker is in, `spent` tells it."""
        for prompt, node_id in self._open[:-1]:
            node = prompt.nodes.get(node_id)
            if node is not None:
                node.spent["waits"] = node.spent.get("waits", 0.0) + max(0.0, until - max(at, node.at))

    def going(self) -> Prompt | None:
        """The last prompt that has begun and not ended."""
        # A list, which is made in one go: the worker may add a prompt meanwhile.
        return next((each for each in reversed(list(self._prompts.values())) if each.ended is None), None)

    def spent(self, prompt: Prompt, node_id: str, what: str, at: float, until: float) -> None:
        """The worker was busy with this for a node, from one time to another."""
        node = prompt.nodes.get(node_id)
        if node is None or until <= at:
            return
        node.spent[what] = node.spent.get(what, 0.0) + until - at
        last = prompt.spans[-1] if prompt.spans else None
        if last is not None and last.node == node_id and last.what == what and at - last.until < 0.001:
            last.until = until
            return
        prompt.spans.append(Span(node_id, what, at, until))
        if len(prompt.spans) > MAX_SPANS:
            lengths = sorted(each.until - each.at for each in prompt.spans)
            prompt.shortest = lengths[len(lengths) // 2]
            prompt.spans = [each for each in prompt.spans if each.until - each.at > prompt.shortest]

    def free(self, prompt: Prompt, kind: str, free: int, total: int, node_id: str | None) -> None:
        """How much memory of a kind is free now."""
        least = prompt.memory.get(kind)
        if least is None or free < least.free:
            prompt.memory[kind] = Least(free, total, node_id)

    # --- For whoever asks, on another thread ---

    def wait(self, prompt_id: str, seconds: float) -> None:
        """Until a close look at a prompt that has ended is read, which takes a moment."""
        prompt = self._prompts.get(prompt_id)
        if prompt is not None and prompt.reading is not None:
            prompt.reading.wait(seconds)

    def look(self, prompt_id: str) -> dict[str, Any]:
        """All that is known of a prompt, as JSON has it."""
        prompt = self._prompts.get(prompt_id)
        if prompt is None:
            return {"state": "unknown", "off": sorted(self.off)}
        now = self.clock() if prompt.ended is None else prompt.ended

        def since(at: float) -> int:
            return _ms(at - prompt.at)

        def node(each: Node) -> dict[str, Any]:
            found: dict[str, Any] = {"at": since(each.at)}
            if each.ended is not None:
                found["ms"] = _ms(each.ended - each.at)
            if each.had is not None:
                found["had"] = each.had.told(each.at)
            if each.check is not None:
                found["check"] = each.check
            if each.steps:
                found["steps"] = [[value, since(at)] for value, at in list(each.steps)]
            spent = {what: _ms(seconds) for what, seconds in dict(each.spent).items() if seconds >= 0.0005}
            if spent:
                found["spent"] = spent
            if each.read >= SMALLEST:
                found["read"] = each.read
                # Only this says how fast the disk was. A file that Linux still has in memory comes from there, so
                # how long the loading took says nothing of the disk.
                found["reading"] = _ms(each.reading)
            return found

        def load(each: Load) -> dict[str, Any]:
            model = each.model
            found: dict[str, Any] = {
                "node": each.node,
                **model.named.told(),
                "device": model.device,
                "at": since(each.at),
                "ms": _ms(each.took),
                "size": model.size,
                "was": each.was,
                "held": model.held,
            }
            if each.gone is not None:
                found["gone"] = each.gone.told(each.at)
            if model.dynamic:
                found["dynamic"] = True
            return found

        def out(each: Out) -> dict[str, Any]:
            return {"node": each.node, **each.named.told(), "at": since(each.at), "freed": each.freed}

        def span(each: Span) -> dict[str, Any]:
            return {"node": each.node, "what": each.what, "at": since(each.at), "ms": _ms(each.until - each.at)}

        def least(each: Least) -> dict[str, Any]:
            found = {"least": each.free, "total": each.total}
            return found if each.node is None else {**found, "node": each.node}

        found: dict[str, Any] = {
            "state": "running" if prompt.ended is None else "ended",
            "began": round(prompt.wall * 1000),
            "ms": since(now),
            "nodes": {name: node(each) for name, each in list(prompt.nodes.items())},
            "loads": [load(each) for each in list(prompt.loads)],
            "out": [out(each) for each in list(prompt.out)],
            "spans": [span(each) for each in list(prompt.spans)],
            "off": sorted({*self.off, *(["places"] if prompt.unseen else [])}),
            "own": round(prompt.own * 1000, 1),
        }
        if prompt.memory:
            found["memory"] = {kind: least(each) for kind, each in dict(prompt.memory).items()}
        if prompt.profile is not None:
            found["profile"] = prompt.profile
        loading = self._loading
        if loading is not None and prompt.ended is None and loading[0] == prompt_id and loading[1] in found["nodes"]:
            _, node_id, at = loading
            spent = found["nodes"][node_id].setdefault("spent", {})
            spent["moves"] = spent.get("moves", 0) + _ms(now - at)
            found["spans"].append({"node": node_id, "what": "moves", "at": since(at), "ms": _ms(now - at)})
        return found
