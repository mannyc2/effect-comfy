"""When a ComfyUI that was started on demand gives its memory back, and when it ends.

Nothing here knows ComfyUI. All of it runs on the server's event loop, so that no
prompt, connection or greeting comes between a look and what follows from it.
"""

import time
from collections.abc import Callable, Mapping
from typing import Literal

# In seconds. Whoever starts ComfyUI on demand sets both, and a ComfyUI without
# them goes on for as long as it always does.
UNLOAD_AFTER = "EFFECT_COMFY_UNLOAD_AFTER"
STOP_AFTER = "EFFECT_COMFY_STOP_AFTER"


class Idle:
    def __init__(self, unload_after: float, stop_after: float, now: Callable[[], float] = time.monotonic):
        self.unload_after = unload_after
        self.stop_after = stop_after
        self.stopping = False
        self._now = now
        # Of a prompt, for the models, and of anything, for ComfyUI itself.
        self._ran = self._used = now()
        self._loaded = False

    def every(self) -> float:
        """How often to look, so that neither time is overshot by much."""
        return max(0.1, min(5.0, self.unload_after / 4, self.stop_after / 4))

    def greet(self) -> bool:
        """A program is about to use it. `False` once it is ending, which nothing stops."""
        if not self.stopping:
            self._ran = self._used = self._now()
        return not self.stopping

    def ran(self) -> None:
        """A prompt was posted, or is still in the queue."""
        self._loaded = True
        self._ran = self._used = self._now()

    def look(self, busy: bool, connected: bool) -> Literal["unload", "stop"] | None:
        """What to do now. `connected`: a program has a session or its socket open, or the editor does."""
        if self.stopping:
            return None
        if busy:
            self.ran()
            return None
        now = self._now()
        if connected:
            self._used = now
        if now - self._used >= self.stop_after:
            self.stopping = True
            return "stop"
        if self._loaded and now - self._ran >= self.unload_after:
            self._loaded = False
            return "unload"
        return None


def idle_from(environment: Mapping[str, str]) -> Idle | None:
    """`None` unless both times are set, as numbers above zero."""
    try:
        unload_after, stop_after = float(environment[UNLOAD_AFTER]), float(environment[STOP_AFTER])
    except (KeyError, ValueError):
        return None
    return Idle(unload_after, stop_after) if unload_after > 0 and stop_after > 0 else None
