"""What programs hold: their sessions, the steps they queued, and the values kept.

Nothing here knows ComfyUI, torch or HTTP. Two threads use it: ComfyUI's worker,
which runs the nodes, and the server's event loop, which answers the routes and
sees each prompt as it is posted.

A value a session lets go of can be reached by nobody from then on, but it stays
in the memory until ComfyUI's worker is between two prompts: see `leaving`.

Three rules keep one program out of another's values:

- A session is reached only by its key, which the add-on draws at random and
  which never enters the queue or the history: `admit` takes it out of the
  prompt it came with.
- Everybody can read a prompt in ComfyUI's queue, so the step and value names in
  it open nothing. `admit` lets a prompt with this add-on's nodes in only when it
  comes with the session's key, and writes in it which one it is. The nodes work
  only inside that prompt, so not in one that a stranger queued under the same
  name for a session that is over.
- A step's name gets in once. A second prompt with it is turned away, so a client
  that lost the answer to its POST can send it again and it runs once.
"""

import itertools
import secrets
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .leaving import Leaving

# Where a prompt's extra_data carries the session's key and the step's name.
EXTRA = "effect_comfy"

VALUE = "EffectComfyValue"
KEEP = "EffectComfyKeep"
STEP = "EffectComfyStep"
CLASSES = frozenset((VALUE, KEEP, STEP))

# The input of a step's end in which `admit` writes which prompt it let in. ComfyUI
# passes a node only the inputs its class has, so the node does not see it.
ADMITTED = "admitted"

MAX_SESSIONS = 100
MIN_LEASE = 10.0
MAX_LEASE = 24 * 60 * 60.0
MAX_NAME = 100


class UnknownSession(Exception):
    """No open session has this key: it was closed, it ran out, or ComfyUI restarted."""


class UnknownValue(Exception):
    """The session holds no such value: it was released, or its node gave none."""


class TooManySessions(Exception):
    """`MAX_SESSIONS` are open already."""


class StepRefused(Exception):
    """A node of this add-on ran where it may not, or after its session ended."""


@dataclass
class Step:
    """A step that got in. `closed` once the program gave it up.

    `admitted` tells its prompt from any other, and is 0 for a step that was given
    up before its prompt came.
    """

    admitted: int = 0
    kept: list[str] = field(default_factory=list)
    finished: bool = False
    closed: bool = False


@dataclass
class Session:
    key: str
    lease: float
    deadline: float
    # Every value is a list: ComfyUI's nodes can give several for one output,
    # and it hands a list on as it does a single value when it holds one.
    values: dict[str, list[Any]] = field(default_factory=dict)
    steps: dict[str, Step] = field(default_factory=dict)


@dataclass(frozen=True)
class Collected:
    finished: bool
    closed: bool
    values: dict[str, list[Any]]


def value_name(step: str, slot: str) -> str:
    return f"{step}.{slot}"


def _is_name(name: object) -> bool:
    return isinstance(name, str) and 0 < len(name) <= MAX_NAME


def _refuse(data: dict) -> dict:
    # ComfyUI answers a body without a prompt with 400, `no_prompt`.
    data.pop("prompt", None)
    return data


def _nodes_of_ours(prompt: object) -> list[dict]:
    if not isinstance(prompt, dict):
        return []
    return [node for node in prompt.values() if isinstance(node, dict) and node.get("class_type") in CLASSES]


def _step_of(node: dict) -> object:
    inputs = node.get("inputs")
    return inputs.get("step") if isinstance(inputs, dict) else None


class Sessions:
    def __init__(self, now: Callable[[], float] = time.monotonic):
        self.leaving = Leaving()
        self._now = now
        self._admissions = itertools.count(1)
        self._lock = threading.Lock()
        self._sessions: dict[str, Session] = {}
        # Which session a step belongs to.
        self._owners: dict[str, Session] = {}

    # -- the sessions ------------------------------------------------------

    def open(self, lease: float) -> Session:
        lease = min(max(lease, MIN_LEASE), MAX_LEASE)
        with self._lock:
            if len(self._sessions) >= MAX_SESSIONS:
                raise TooManySessions
            session = Session(key=secrets.token_urlsafe(32), lease=lease, deadline=self._now() + lease)
            self._sessions[session.key] = session
            return session

    def renew(self, key: str) -> None:
        with self._lock:
            self._get(key)

    def close(self, key: str) -> None:
        """Lets go of everything the session held. Closing twice does nothing."""
        with self._lock:
            held = self._forget(self._sessions.pop(key, None))
        self.leaving.add(held)

    def any(self) -> bool:
        """Whether a program has a session open, which holds values in ComfyUI."""
        with self._lock:
            return bool(self._sessions)

    def expire(self) -> float | None:
        """Closes the sessions whose lease ran out. How long until the next one does."""
        with self._lock:
            now = self._now()
            over = [session for session in self._sessions.values() if session.deadline <= now]
            held = [self._forget(self._sessions.pop(session.key)) for session in over]
            left = [session.deadline - now for session in self._sessions.values()]
        if held:
            self.leaving.add(held)
        return min(left, default=None)

    def _forget(self, session: Session | None) -> dict[str, list[Any]]:
        if session is None:
            return {}
        for name in session.steps:
            self._owners.pop(name, None)
        held, session.values = session.values, {}
        return held

    def _get(self, key: str) -> Session:
        """The session, its lease started over: any call for it says it is in use."""
        session = self._sessions.get(key)
        now = self._now()
        if session is None or session.deadline <= now:
            raise UnknownSession
        session.deadline = now + session.lease
        return session

    # -- prompts as they are posted ----------------------------------------

    def admit(self, data: Any) -> Any:
        """ComfyUI calls this with the body of every `POST /prompt`, before it checks it.

        Other people's prompts come back as they are. It never raises: ComfyUI
        would log the error and queue the prompt all the same.
        """
        extra = data.get("extra_data") if isinstance(data, dict) else None
        ticket = extra.pop(EXTRA, None) if isinstance(extra, dict) else None
        try:
            ours = _nodes_of_ours(data.get("prompt"))
            if ticket is None:
                return _refuse(data) if ours else data
            return data if self._let_in(ticket, ours) else _refuse(data)
        except Exception:
            return _refuse(data) if isinstance(data, dict) else data

    def _let_in(self, ticket: Any, ours: list[dict]) -> bool:
        name = ticket["step"]
        if not _is_name(name) or any(_step_of(node) != name for node in ours):
            return False
        if not any(node["class_type"] == STEP for node in ours):
            return False
        with self._lock:
            try:
                session = self._get(ticket["key"])
            except UnknownSession:
                return False
            if name in self._owners:
                return False
            step = session.steps[name] = Step(admitted=next(self._admissions))
            self._owners[name] = session
        for node in ours:
            if node["class_type"] == STEP:
                node["inputs"][ADMITTED] = step.admitted
        return True

    # -- the nodes -----------------------------------------------------------

    def _running(self, name: str, prompt: Any) -> tuple[Session, Step]:
        # The prompt a node runs in is the one that was posted, whatever nodes
        # added others to it since, so one that `admit` let in names its step
        # in a node of its own.
        ends = [node for node in _nodes_of_ours(prompt) if node["class_type"] == STEP and _step_of(node) == name]
        if not ends:
            raise StepRefused("This node works only in a prompt the effect-comfy library queued.")
        session = self._owners.get(name)
        step = None if session is None else session.steps.get(name)
        if (
            session is None
            or step is None
            or step.closed
            # The name is of a later session than the prompt.
            or any(node["inputs"].get(ADMITTED) != step.admitted for node in ends)
        ):
            raise StepRefused("The program that queued this step has ended, or has given it up.")
        return session, step

    def load(self, name: str, value: str, prompt: Any) -> list[Any]:
        with self._lock:
            session, _ = self._running(name, prompt)
            if value not in session.values:
                raise StepRefused("The program released this value, or the node it is from gave none.")
            return session.values[value]

    def keep(self, name: str, slot: str, values: list[Any], prompt: Any) -> None:
        with self._lock:
            session, step = self._running(name, prompt)
            session.values[value_name(name, slot)] = values
            step.kept.append(slot)

    def finish(self, name: str, prompt: Any) -> None:
        with self._lock:
            _, step = self._running(name, prompt)
            step.finished = True

    # -- the routes ----------------------------------------------------------

    def collect(self, key: str, name: str) -> Collected | None:
        """What a step has kept so far, or `None` when no such step got in."""
        with self._lock:
            session = self._get(key)
            step = session.steps.get(name)
            if step is None:
                return None
            names = {slot: value_name(name, slot) for slot in step.kept}
            return Collected(
                finished=step.finished,
                closed=step.closed,
                values={slot: session.values[ref] for slot, ref in names.items() if ref in session.values},
            )

    def value(self, key: str, ref: str) -> list[Any]:
        with self._lock:
            session = self._get(key)
            if ref not in session.values:
                raise UnknownValue
            return session.values[ref]

    def give(self, key: str, ref: str, values: list[Any]) -> None:
        if not _is_name(ref) or "." in ref:
            raise ValueError("A value's name is short, and has no dot")
        with self._lock:
            self._get(key).values[ref] = values

    def release(self, key: str, refs: list[str], steps: list[str]) -> None:
        """Lets go of values, and of steps with all they kept.

        A step given up before its prompt arrived is turned away when it does.
        """
        with self._lock:
            session = self._get(key)
            held = [session.values.pop(ref, None) for ref in refs]
            for name in steps:
                owner = self._owners.setdefault(name, session)
                if owner is not session:
                    continue
                step = session.steps.setdefault(name, Step())
                step.closed = True
                held += [session.values.pop(value_name(name, slot), None) for slot in step.kept]
                step.kept.clear()
        self.leaving.add(held)
