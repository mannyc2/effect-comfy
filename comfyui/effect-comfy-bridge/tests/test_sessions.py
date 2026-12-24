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
    assert got_in(sessions.admit(posted(key, step)))
    sessions.keep(step, "a.0", [value], graph(step))
    sessions.finish(step, graph(step))
    return f"{step}.a.0"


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
        sessions.admit(posted(key, "s2"))
        assert sessions.load("s2", ref, graph("s2")) == [value]

    def test_one_session_cannot_load_what_another_holds(self, sessions):
        ref = held(sessions, sessions.open(60).key, "theirs")
        sessions.admit(posted(sessions.open(60).key, "mine"))
        with pytest.raises(StepRefused):
            sessions.load("mine", ref, graph("mine"))

    def test_they_work_only_in_a_prompt_that_was_let_in(self, sessions):
        key = sessions.open(60).key
        ref = held(sessions, key)
        # Queued while no session was open, or made by a node that adds nodes.
        for prompt in (None, {}, {"1": {"class_type": VALUE, "inputs": {"step": "s1", "value": ref}}}):
            with pytest.raises(StepRefused):
                sessions.load("s1", ref, prompt)

    def test_a_step_whose_session_closed_keeps_nothing(self, sessions):
        key = sessions.open(60).key
        sessions.admit(posted(key, "s1"))
        sessions.close(key)
        with pytest.raises(StepRefused):
            sessions.keep("s1", "a.0", [1], graph("s1"))


class TestCollect:
    def test_it_tells_what_was_kept_and_whether_the_step_is_done(self, sessions):
        key = sessions.open(60).key
        assert sessions.collect(key, "s1") is None
        sessions.admit(posted(key, "s1"))
        sessions.keep("s1", "a.0", [7], graph("s1"))
        assert (sessions.collect(key, "s1").finished, sessions.collect(key, "s1").values) == (False, {"a.0": [7]})
        sessions.finish("s1", graph("s1"))
        assert sessions.collect(key, "s1").finished

    def test_another_session_sees_no_such_step(self, sessions):
        held(sessions, sessions.open(60).key)
        assert sessions.collect(sessions.open(60).key, "s1") is None


class Model:
    """Something to hold a weak reference to."""


class TestLettingGo:
    def hold(self, sessions, key, step="s1"):
        model = Model()
        ref = held(sessions, key, step, model)
        return ref, weakref.ref(model)

    def test_release_frees_the_value_and_leaves_the_others(self, sessions):
        key = sessions.open(60).key
        (first, one), (second, two) = self.hold(sessions, key, "s1"), self.hold(sessions, key, "s2")
        sessions.release(key, [first, "never there"], [])
        gc.collect()
        assert one() is None and two() is not None
        assert sessions.value(key, second) == [two()]
        with pytest.raises(UnknownValue):
            sessions.value(key, first)

    def test_a_session_releases_only_its_own(self, sessions):
        theirs = sessions.open(60).key
        ref, model = self.hold(sessions, theirs)
        sessions.release(sessions.open(60).key, [ref], ["s1"])
        gc.collect()
        assert sessions.value(theirs, ref) == [model()]

    def test_a_step_given_up_is_freed_and_turned_away(self, sessions):
        key = sessions.open(60).key
        _, model = self.hold(sessions, key)
        sessions.release(key, [], ["s1", "late"])
        gc.collect()
        assert model() is None
        assert not got_in(sessions.admit(posted(key, "late")))

    def test_close_frees_everything_and_ends_the_key(self, sessions):
        key = sessions.open(60).key
        _, model = self.hold(sessions, key)
        sessions.close(key)
        sessions.close(key)
        gc.collect()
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
        gc.collect()
        assert model() is None
        sessions.renew(used)
        clock.now += 61
        assert sessions.expire() is None

    def test_only_so_many_are_open_at_once(self, sessions, clock):
        for _ in range(MAX_SESSIONS):
            sessions.open(60)
        with pytest.raises(TooManySessions):
            sessions.open(60)
