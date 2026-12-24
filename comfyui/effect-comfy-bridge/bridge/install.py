"""Adds the parts to the running ComfyUI. The only file that imports ComfyUI's own.

It uses the two things ComfyUI's server offers custom nodes for this, its routes
and `add_on_prompt_handler`, and the NODE_CLASS_MAPPINGS every custom node has.
"""

from server import PromptServer

from .nodes import node_classes
from .routes import add_routes
from .sessions import Sessions

_sessions = Sessions()

NODE_CLASS_MAPPINGS = node_classes(_sessions)


def install() -> None:
    server = PromptServer.instance
    server.add_on_prompt_handler(_sessions.admit)
    add_routes(server.routes, _sessions)
