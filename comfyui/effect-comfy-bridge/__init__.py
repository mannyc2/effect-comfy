"""effect-comfy-bridge: lets a TypeScript program run single ComfyUI nodes.

ComfyUI imports this file when it starts. It adds three nodes, a look at each
prompt as it is posted, and the routes under /effect_comfy.
"""

# pytest imports this file too when it collects the folder, with no ComfyUI.
if __package__:
    from .bridge.install import NODE_CLASS_MAPPINGS, install

    install()

    __all__ = ["NODE_CLASS_MAPPINGS"]
