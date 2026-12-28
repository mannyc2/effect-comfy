"""Adds the parts to the running ComfyUI. Only this file and `hooks.py` import ComfyUI's own.

It uses the two things ComfyUI's server offers custom nodes for this, its routes
and `add_on_prompt_handler`, and the NODE_CLASS_MAPPINGS every custom node has.
ComfyUI offers nothing for the moment between two prompts, so for that it stands
in front of the prompt queue's `get`, which it calls as it was called.
"""

import asyncio
import logging
import os
import signal
import threading
from typing import Any

from server import PromptServer

from .hooks import watch
from .idle import Idle, idle_from
from .leaving import empty_between_prompts
from .nodes import node_classes
from .routes import PREFIX, add_routes
from .sessions import Sessions
from .watching import Watching

# How long ComfyUI may take to end by itself.
PATIENCE = 30.0


def install() -> dict[str, type]:
    """The add-on's node classes, or none when ComfyUI already has another copy of it.

    A ComfyUI started on demand is given a copy, and may have one in its
    custom_nodes folder too. Two would add each route twice, which ends ComfyUI.
    """
    server = PromptServer.instance
    if any(getattr(route, "path", "").startswith(f"{PREFIX}/") for route in server.routes):
        logging.warning("effect-comfy-bridge is here twice. The first copy is used, and this one is left out.")
        return {}
    sessions = Sessions()
    idle = idle_from(os.environ)
    # First, as it is the one that can fail on a ComfyUI made differently, which
    # then has nothing of this add-on.
    empty_between_prompts(server.prompt_queue, sessions.leaving)
    server.add_on_prompt_handler(sessions.admit)
    watching = _watching(server)
    add_routes(server.routes, sessions, idle, watching)
    if idle is not None:
        _stay(server, sessions, idle, watching)
    return node_classes(sessions)


def _watching(server: Any) -> Watching | None:
    """Notes what each run does, unless that is switched off or this ComfyUI is made differently."""
    if os.environ.get("EFFECT_COMFY_WATCH") == "0":
        return None
    try:
        return watch(server.prompt_queue)
    except Exception as error:
        logging.warning("effect-comfy-bridge can't note what runs do in this ComfyUI: %s", error)
        return None


def _stay(server: Any, sessions: Sessions, idle: Idle, watching: Watching | None) -> None:
    def posted(data: Any) -> Any:
        idle.ran()
        return data

    async def look() -> None:
        queue = server.prompt_queue
        while not idle.stopping:
            await asyncio.sleep(idle.every())
            connected = len(server.sockets) > 0 or sessions.any()
            match idle.look(queue.get_tasks_remaining() > 0, connected):
                case "unload":
                    logging.info("effect-comfy: nothing ran for a while, so the models leave the memory.")
                    if watching is not None:
                        watching.idle()
                    # What `POST /free` does.
                    queue.set_flag("unload_models", True)
                    queue.set_flag("free_memory", True)
                case "stop":
                    logging.info("effect-comfy: nobody has used this ComfyUI for a while, so it ends.")
                    _end()

    # A task that nobody holds can be dropped before it is done.
    looking: list[asyncio.Task] = []

    async def begin(_app: Any) -> None:
        # Once every node is loaded, just before ComfyUI listens: loading them can
        # take longer than ComfyUI is to stay idle.
        idle.greet()
        looking.append(asyncio.get_running_loop().create_task(look()))

    server.add_on_prompt_handler(posted)
    server.app.on_startup.append(begin)


def _end() -> None:
    """As Ctrl-C does it, which is the only way ComfyUI cleans up after itself."""
    last = threading.Timer(PATIENCE, os._exit, (1,))
    last.daemon = True
    last.start()
    signal.raise_signal(signal.SIGINT)
