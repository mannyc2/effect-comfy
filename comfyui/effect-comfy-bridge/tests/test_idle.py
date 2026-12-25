"""When a ComfyUI on demand gives its memory back and ends, on a clock of its own."""

import pytest

from bridge.idle import STOP_AFTER, UNLOAD_AFTER, Idle, idle_from


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def idle(clock):
    return Idle(unload_after=300, stop_after=1800, now=clock)


def looks(idle, clock, seconds, busy=False, connected=False):
    """What it did in that time, and when."""
    done = []
    for _ in range(int(seconds / 5)):
        clock.now += 5
        what = idle.look(busy, connected)
        if what is not None:
            done.append((clock.now - 1000, what))
    return done


def test_unloads_once_and_then_ends(idle, clock):
    idle.ran()
    assert looks(idle, clock, 4000) == [(300, "unload"), (1800, "stop")]


def test_has_nothing_to_unload_before_a_prompt(idle, clock):
    assert looks(idle, clock, 4000) == [(1800, "stop")]


def test_a_long_prompt_counts_until_its_end(idle, clock):
    idle.ran()
    assert looks(idle, clock, 5000, busy=True) == []
    assert looks(idle, clock, 1800) == [(5300, "unload"), (6800, "stop")]


def test_stays_while_a_program_is_connected_without_its_models(idle, clock):
    idle.ran()
    assert looks(idle, clock, 9000, connected=True) == [(300, "unload")]
    assert looks(idle, clock, 1800) == [(10800, "stop")]


def test_unloads_again_after_another_prompt(idle, clock):
    idle.ran()
    looks(idle, clock, 600, connected=True)
    idle.ran()
    assert looks(idle, clock, 600, connected=True) == [(900, "unload")]


def test_a_greeting_starts_both_times_over(idle, clock):
    idle.ran()
    looks(idle, clock, 295)
    assert idle.greet()
    assert looks(idle, clock, 1800) == [(595, "unload"), (2095, "stop")]


def test_nothing_keeps_it_once_it_ends(idle, clock):
    looks(idle, clock, 1800)
    assert idle.stopping
    assert not idle.greet()
    assert looks(idle, clock, 4000, busy=True, connected=True) == []


@pytest.mark.parametrize(
    "environment",
    [{}, {UNLOAD_AFTER: "300"}, {UNLOAD_AFTER: "300", STOP_AFTER: "soon"}, {UNLOAD_AFTER: "0", STOP_AFTER: "10"}],
)
def test_a_comfyui_not_started_on_demand_has_no_times(environment):
    assert idle_from(environment) is None


def test_reads_its_times():
    idle = idle_from({UNLOAD_AFTER: "300", STOP_AFTER: "0.5"})
    assert (idle.unload_after, idle.stop_after, idle.every()) == (300, 0.5, 0.125)
