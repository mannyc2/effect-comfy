import gc
import weakref

import pytest

from bridge.sessions import (
    EXTRA,
    KEEP,
    MAX_SESSIONS,
    STEP,
    VALUE,
    Sessions,
    StepRefused,
    TooManySessions,
    UnknownSession,
    UnknownValue,
)


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def sessions(clock):
    return Sessions(clock)


def graph(step):
    return {
        "1": {"class_type": "PrimitiveInt", "inputs": {"value": 1}},
        "2": {"class_type": KEEP, "inputs": {"step": step, "slot": "a.0", "value": ["1", 0]}},
        "3": {"class_type": STEP, "inputs": {"step": step, "kept": ["2", 0]}},
    }


def posted(key, step, prompt=None):
    return {"prompt": prompt or graph(step), "extra_data": {EXTRA: {"key": key, "step": step}, "other": 1}}


def got_in(body):
    return "prompt" in body


def held(sessions, key, step="s1", value=7):
    """Runs a step that keeps one value, the way ComfyUI does."""
    prompt = let_in(sessions, key, step)
    sessions.keep(step, "a.0", [value], prompt)
    sessions.finish(step, prompt)
    return f"{step}.a.0"


def let_in(sessions, key, step):
    """The prompt of a step, as ComfyUI runs it."""
    body = sessions.admit(posted(key, step))
    assert got_in(body)
    return body["prompt"]


class TestAdmit:
    def test_other_prompts_come_back_as_they_are(self, sessions):
        sessions.open(60)
        for body in ({"prompt": {"1": {"class_type": "SaveImage", "inputs": {}}}}, {}, {"prompt": 3}, [], None):
            before = repr(body)
            assert sessions.admit(body) is body
            assert repr(body) == before

    def test_a_step_gets_in_once(self, sessions):
        key = sessions.open(60).key
        assert got_in(sessions.admit(posted(key, "s1")))
        assert not got_in(sessions.admit(posted(key, "s1")))

    def test_the_key_never_reaches_the_queue(self, sessions):
        key = sessions.open(60).key
        assert key not in repr(sessions.admit(posted(key, "s1")))
        assert key not in repr(sessions.admit(posted(key, "s1")))
        assert sessions.admit(posted(key, "s2"))["extra_data"] == {"other": 1}

    def test_a_prompt_with_the_nodes_and_no_key_is_refused(self, sessions):
        key = sessions.open(60).key
        held(sessions, key)
        theft = {"1": {"class_type": VALUE, "inputs": {"step": "s1", "value": "s1.a.0"}}}
        assert not got_in(sessions.admit({"prompt": theft}))
        assert not got_in(sessions.admit({"prompt": graph("s1")}))

    def test_they_are_refused_too_while_no_session_is_open(self, sessions):
        # It would wait in the queue for a program that uses this step's name.
        theft = {"1": {"class_type": VALUE, "inputs": {"step": "s1", "value": "s1.a.0"}}, **graph("s1")}
        assert not got_in(sessions.admit({"prompt": theft}))

    @pytest.mark.parametrize(
        "ticket",
        [None, 1, [], {}, {"key": "x"}, {"step": "s1"}, {"key": "guess", "step": "s1"}, {"key": [], "step": "s1"}],
    )
    def test_a_ticket_that_opens_nothing_is_refused(self, sessions, ticket):
        sessions.open(60)
        assert not got_in(sessions.admit({"prompt": graph("s1"), "extra_data": {EXTRA: ticket}}))

    def test_every_node_must_name_the_step_of_the_ticket(self, sessions):
        mine, theirs = sessions.open(60).key, sessions.open(60).key
        held(sessions, theirs, "theirs")
        prompt = {**graph("mine"), "9": {"class_type": VALUE, "inputs": {"step": "theirs", "value": "theirs.a.0"}}}
        assert not got_in(sessions.admit(posted(mine, "mine", prompt)))
        assert not got_in(sessions.admit(posted(mine, "theirs")))

    def test_a_step_needs_its_end(self, sessions):
        key = sessions.open(60).key
        prompt = graph("s1")
        del prompt["3"]
        assert not got_in(sessions.admit(posted(key, "s1", prompt)))


class TestNodes:
    def test_a_value_is_given_as_it_was_kept(self, sessions):
        key = sessions.open(60).key
        value = object()
        ref = held(sessions, key, "s1", value)
        assert sessions.load("s2", ref, let_in(sessions, key, "s2")) == [value]

    def test_one_session_cannot_load_what_another_holds(self, sessions):
        ref = held(sessions, sessions.open(60).key, "theirs")
        prompt = let_in(sessions, sessions.open(60).key, "mine")
        with pytest.raises(StepRefused):
            sessions.load("mine", ref, prompt)

    def test_they_work_only_in_a_prompt_that_was_let_in(self, sessions):
        key = sessions.open(60).key
        ref = held(sessions, key)
        # Made by a node that adds nodes, or put in the queue by another add-on.
        for prompt in (None, {}, {"1": {"class_type": VALUE, "inputs": {"step": "s1", "value": ref}}}, graph("s1")):
            with pytest.raises(StepRefused):
                sessions.load("s1", ref, prompt)

    def test_a_prompt_of_a_closed_session_reads_nothing_of_a_later_one(self, sessions):
        # A stranger who knows the name a program will use queues it first.
        stranger = sessions.open(60).key
        waiting = let_in(sessions, stranger, "s1")
        sessions.close(stranger)
        ref = held(sessions, sessions.open(60).key, "s1")
        for use in (lambda: sessions.load("s1", ref, waiting), lambda: sessions.keep("s1", "a.0", [0], waiting)):
            with pytest.raises(StepRefused):
                use()

    def test_a_step_whose_session_closed_keeps_nothing(self, sessions):
        key = sessions.open(60).key
        prompt = let_in(sessions, key, "s1")
        sessions.close(key)
        with pytest.raises(StepRefused):
            sessions.keep("s1", "a.0", [1], prompt)


class TestCollect:
    def test_it_tells_what_was_kept_and_whether_the_step_is_done(self, sessions):
        key = sessions.open(60).key
        assert sessions.collect(key, "s1") is None
        prompt = let_in(sessions, key, "s1")
        sessions.keep("s1", "a.0", [7], prompt)
        assert (sessions.collect(key, "s1").finished, sessions.collect(key, "s1").values) == (False, {"a.0": [7]})
        sessions.finish("s1", prompt)
        assert sessions.collect(key, "s1").finished

    def test_another_session_sees_no_such_step(self, sessions):
        held(sessions, sessions.open(60).key)
        assert sessions.collect(sessions.open(60).key, "s1") is None


class Model:
    """Something to hold a weak reference to."""


def worker_passes(sessions):
    """What ComfyUI's worker does between two prompts."""
    sessions.leaving.empty()
    gc.collect()


class TestLettingGo:
    def hold(self, sessions, key, step="s1"):
        model = Model()
        ref = held(sessions, key, step, model)
        return ref, weakref.ref(model)

    def test_release_frees_the_value_and_leaves_the_others(self, sessions):
        key = sessions.open(60).key
        (first, one), (second, two) = self.hold(sessions, key, "s1"), self.hold(sessions, key, "s2")
        sessions.release(key, [first, "never there"], [])
        worker_passes(sessions)
        assert one() is None and two() is not None
        assert sessions.value(key, second) == [two()]
        with pytest.raises(UnknownValue):
            sessions.value(key, first)

    def test_a_session_releases_only_its_own(self, sessions):
        theirs = sessions.open(60).key
        ref, model = self.hold(sessions, theirs)
        sessions.release(sessions.open(60).key, [ref], ["s1"])
        worker_passes(sessions)
        assert sessions.value(theirs, ref) == [model()]

    def test_a_step_given_up_is_freed_and_turned_away(self, sessions):
        key = sessions.open(60).key
        _, model = self.hold(sessions, key)
        sessions.release(key, [], ["s1", "late"])
        worker_passes(sessions)
        assert model() is None
        assert not got_in(sessions.admit(posted(key, "late")))

    def test_close_frees_everything_and_ends_the_key(self, sessions):
        key = sessions.open(60).key
        _, model = self.hold(sessions, key)
        sessions.close(key)
        sessions.close(key)
        worker_passes(sessions)
        assert model() is None
        for use in (sessions.renew, lambda key: sessions.collect(key, "s1")):
            with pytest.raises(UnknownSession):
                use(key)
        assert sessions._owners == {}

    def test_a_session_nobody_uses_runs_out(self, sessions, clock):
        used, left = sessions.open(60).key, sessions.open(60).key
        _, model = self.hold(sessions, left)
        clock.now += 40
        sessions.renew(used)
        assert sessions.expire() == 20
        clock.now += 20
        assert sessions.expire() == 40
        worker_passes(sessions)
        assert model() is None
        sessions.renew(used)
        clock.now += 61
        assert sessions.expire() is None

    @pytest.mark.parametrize("way", ["release", "give up", "close", "run out"])
    def test_a_value_is_gone_at_once_and_freed_by_the_worker_only(self, sessions, clock, way):
        key = sessions.open(60).key
        ref, model = self.hold(sessions, key)
        waiting = let_in(sessions, key, "s2")
        woken = []
        sessions.leaving.wake = lambda: woken.append(sessions._lock.locked())
        if way == "release":
            sessions.release(key, [ref], [])
        elif way == "give up":
            sessions.release(key, [], ["s1"])
        elif way == "close":
            sessions.close(key)
        else:
            clock.now += 61
            sessions.expire()
        with pytest.raises((UnknownSession, UnknownValue)):
            sessions.value(key, ref)
        with pytest.raises(StepRefused):
            sessions.load("s2", ref, waiting)
        gc.collect()
        assert model() is not None
        # The worker is told, and not while the lock is held, which it can want too.
        assert woken == [False]
        worker_passes(sessions)
        assert model() is None

    def test_only_so_many_are_open_at_once(self, sessions, clock):
        for _ in range(MAX_SESSIONS):
            sessions.open(60)
        with pytest.raises(TooManySessions):
            sessions.open(60)


def test_whether_a_session_is_open():
    now = [0.0]
    sessions = Sessions(lambda: now[0])
    assert not sessions.any()
    session = sessions.open(60)
    assert sessions.any()
    now[0] = 61.0
    sessions.expire()
    assert not sessions.any()
    assert session.key
