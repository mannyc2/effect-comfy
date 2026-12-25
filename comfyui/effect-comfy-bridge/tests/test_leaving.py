"""When values leave, with a queue and a worker made as ComfyUI's are."""

import threading
import time
import weakref

import pytest

from bridge.leaving import Leaving, empty_between_prompts

# How long ComfyUI's worker waits for a prompt before it looks around by itself.
LONG = 1000.0


class Queue:
    """What `leaving` uses of ComfyUI's PromptQueue: one lock, taken again inside itself."""

    def __init__(self):
        self.mutex = threading.RLock()
        self.not_empty = threading.Condition(self.mutex)
        self.prompts = []
        self.asked = lambda: None

    def put(self, prompt):
        with self.mutex:
            self.prompts.append(prompt)
            self.not_empty.notify()

    def get(self, timeout=None):
        self.asked()
        with self.not_empty:
            while not self.prompts:
                self.not_empty.wait(timeout)
                if not self.prompts:
                    return None
            return self.prompts.pop(0)

    def set_flag(self, name, data):
        with self.mutex:
            self.not_empty.notify()


class Model:
    """Writes down the thread it is freed on."""

    def __init__(self, freed_on):
        self.freed_on = freed_on

    def __del__(self):
        self.freed_on.append(threading.current_thread().name)


@pytest.fixture
def leaving():
    return Leaving()


@pytest.fixture
def queue(leaving):
    """A queue with its worker, for which a prompt is a function to run."""
    queue, stop = Queue(), []
    empty_between_prompts(queue, leaving)

    def work():
        while not stop:
            prompt = queue.get(timeout=LONG)
            if prompt is not None:
                prompt()

    worker = threading.Thread(target=work, name="worker", daemon=True)
    worker.start()
    yield queue
    queue.put(lambda: stop.append(True))
    worker.join(5)
    assert not worker.is_alive()


def eventually(done):
    for _ in range(500):
        if done():
            return True
        time.sleep(0.01)
    return False


def test_an_idle_worker_is_woken(leaving, queue):
    freed_on = []
    leaving.add([Model(freed_on)])
    assert eventually(lambda: freed_on == ["worker"])


def test_a_worker_on_its_way_into_its_wait_is_woken(leaving, queue):
    freed_on, asking = [], threading.Event()

    def asked():
        asking.set()
        time.sleep(0.1)

    queue.asked = asked
    queue.put(lambda: None)
    assert asking.wait(5)
    leaving.add([Model(freed_on)])
    assert eventually(lambda: freed_on == ["worker"])


def test_nothing_is_freed_while_a_prompt_runs(leaving, queue):
    freed_on, started, go_on = [], threading.Event(), threading.Event()
    seen = []

    def prompt():
        started.set()
        assert go_on.wait(5)
        seen.append(list(freed_on))

    queue.put(prompt)
    assert started.wait(5)
    # It does not wait for the prompt.
    leaving.add({"model": Model(freed_on)})
    time.sleep(0.05)
    assert freed_on == []
    go_on.set()
    assert eventually(lambda: freed_on == ["worker"])
    assert seen == [[]]


def test_a_queue_that_is_never_empty_does_not_hold_it_up(leaving, queue):
    freed_on, over = [], []

    def prompt():
        # A worker that did nothing but ask would hardly let anyone else have the lock.
        time.sleep(0.001)
        if not over:
            queue.put(prompt)

    queue.put(prompt)
    queue.put(prompt)
    leaving.add([Model(freed_on)])
    assert eventually(lambda: freed_on == ["worker"])
    over.append(True)


def test_the_queue_is_free_while_a_value_goes(leaving, queue):
    """The server wants the queue's lock for each request it answers."""
    going, go_on = threading.Event(), threading.Event()

    class Slow:
        def __del__(self):
            going.set()
            go_on.wait(5)

    leaving.add([Slow()])
    assert going.wait(5)
    taken = queue.mutex.acquire(timeout=1)
    go_on.set()
    assert taken
    queue.mutex.release()


def test_a_look_has_the_value_no_longer_than_it_takes(leaving):
    held = [Model([])]
    model = weakref.ref(held[0])
    assert leaving.after(lambda held: type(held[0]).__name__, held) == "Model"
    leaving.empty()
    assert model() is None

    held = [Model([])]
    model = weakref.ref(held[0])

    def look(held):
        value = held[0]
        raise ValueError(type(value).__name__)

    with pytest.raises(ValueError, match="Model") as error:
        leaving.after(look, held)
    leaving.empty()
    assert model() is None, error
