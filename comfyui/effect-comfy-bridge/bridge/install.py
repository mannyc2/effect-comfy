"""Adds the parts to the running ComfyUI. The only file that imports ComfyUI's own.

It uses the two things ComfyUI's server offers custom nodes for this, its routes
and `add_on_prompt_handler`, and the NODE_CLASS_MAPPINGS every custom node has.
ComfyUI offers nothing for the moment between two prompts, so for that it stands
in front of the prompt queue's `get`, which it calls as it was called.
"""

from server import PromptServer

from .leaving import empty_between_prompts
from .nodes import node_classes
from .routes import add_routes
from .sessions import Sessions

_sessions = Sessions()

NODE_CLASS_MAPPINGS = node_classes(_sessions)


def install() -> None:
    server = PromptServer.instance
    # First, as it is the one that can fail on a ComfyUI made differently, which
    # then has nothing of this add-on.
    empty_between_prompts(server.prompt_queue, _sessions.leaving)
    server.add_on_prompt_handler(_sessions.admit)
    add_routes(server.routes, _sessions)
