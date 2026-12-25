"""Adds the parts to the running ComfyUI. The only file that imports ComfyUI's own.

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

from .idle import Idle, idle_from
from .leaving import empty_between_prompts
from .nodes import node_classes
from .routes import PREFIX, add_routes
from .sessions import Sessions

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
    add_routes(server.routes, sessions, idle)
    if idle is not None:
        _watch(server, sessions, idle)
    return node_classes(sessions)


def _watch(server: Any, sessions: Sessions, idle: Idle) -> None:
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
                    # What `POST /free` does.
                    queue.set_flag("unload_models", True)
                    queue.set_flag("free_memory", True)
                case "stop":
                    logging.info("effect-comfy: nobody has used this ComfyUI for a while, so it ends.")
                    _end()

    watching: list[asyncio.Task] = []

    async def begin(_app: Any) -> None:
        # Once every node is loaded, just before ComfyUI listens: loading them can
        # take longer than ComfyUI is to stay idle.
        idle.greet()
        watching.append(asyncio.get_running_loop().create_task(look()))

    server.add_on_prompt_handler(posted)
    server.app.on_startup.append(begin)


def _end() -> None:
    """As Ctrl-C does it, which is the only way ComfyUI cleans up after itself."""
    last = threading.Timer(PATIENCE, os._exit, (1,))
    last.daemon = True
    last.start()
    signal.raise_signal(signal.SIGINT)
