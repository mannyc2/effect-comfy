"""How values leave the memory: on ComfyUI's worker thread, never beside it.

ComfyUI goes through its list of loaded models by position, and a model that is
freed takes itself off that list. When the last reference to one goes on another
thread while a prompt loads or unloads models, that prompt, which can be
anybody's, fails or unloads the wrong model. ComfyUI's own references all go on
its worker thread, so these do too.

Nothing here knows ComfyUI but by the queue it is given.
"""

import traceback
from collections import deque
from collections.abc import Callable
from typing import Any

# What ComfyUI's worker finds among its flags. It knows no such flag: setting one
# is how the server wakes a worker that waits for a prompt.
FLAG = "effect_comfy"


class Leaving:
    """Values nobody can reach any more, until the worker lets go of them.

    They wait in the lists and dicts they were held in, which the worker empties:
    whoever still has such a list has no value with it.
    """

    def __init__(self) -> None:
        self._waiting: deque[list | dict] = deque()
        self.wake: Callable[[], None] = lambda: None

    def __bool__(self) -> bool:
        return bool(self._waiting)

    def add(self, held: list | dict) -> None:
        """For any thread that holds no lock, as `wake` takes one of ComfyUI's."""
        self._waiting.append(held)
        self.wake()

    def empty(self) -> None:
        """For ComfyUI's worker thread, while it is in none of ComfyUI's own calls.

        It raises nothing, which would end the worker: an error in a value's own
        `__del__` Python only writes down.
        """
        while self._waiting:
            self._waiting.popleft().clear()

    def after(self, work: Callable[[Any], Any], held: list | dict) -> Any:
        """What `work` makes of `held`, which then leaves.

        The session can end while `work` looks at its values, and then this has
        the last reference to them.
        """
        try:
            return work(held)
        except Exception as error:
            # The error has the frames it went through, and they have the values.
            traceback.clear_frames(error.__traceback__)
            raise
        finally:
            self.add(held)


def empty_between_prompts(queue: Any, leaving: Leaving) -> None:
    """Has ComfyUI's worker empty `leaving` each time it asks `queue` for a prompt.

    The worker asks after every prompt, so a server that is never idle gets to it
    too, and one that waits is woken. It is a call of the worker's own, so no node
    and no model management is under way, whatever prompts wait for an API.
    """
    get, mutex, set_flag = queue.get, queue.mutex, queue.set_flag

    def get_when_empty(*arguments: Any, **options: Any) -> Any:
        while True:
            # Without the mutex, which the server wants for every request.
            leaving.empty()
            # With it, so that nothing is added between this look and ComfyUI's
            # own wait, which would then sleep on. ComfyUI takes this lock twice
            # itself, and its wait lets go of it however often it was taken.
            with mutex:
                if not leaving:
                    return get(*arguments, **options)

    leaving.wake = lambda: set_flag(FLAG, True)
    queue.get = get_when_empty
