"""The three nodes a step is made of, beside the program's own.

The library writes a step as an ordinary prompt:

    EffectComfyValue ──▶ the program's nodes ──▶ EffectComfyKeep ──▶ EffectComfyStep

ComfyUI checks and runs it as it does any other. Each `EffectComfyValue` gives a
value the program holds, each `EffectComfyKeep` holds one more, and the one
`EffectComfyStep`, the step's only output node, says that all of them are done.
All read from it, so ComfyUI refuses the whole step when one input is wrong.

They are V1 nodes: the oldest contract ComfyUI has for custom nodes.
"""

from .sessions import KEEP, STEP, VALUE, Sessions

# What an `EffectComfyKeep` gives the next one, for ComfyUI to run them in order.
KEPT = "EFFECT_COMFY_KEPT"

# `rawLink` hands a node the link, not what comes through it. A node may give
# ComfyUI's ExecutionBlocker for an output, which stops every node that reads it:
# read as a link, a blocked value stops its own `EffectComfyKeep` and no other.
_KEPT_BEFORE = (KEPT, {"rawLink": True, "tooltip": "The value kept before this one."})


def node_classes(sessions: Sessions) -> dict[str, type]:
    class Common:
        CATEGORY = "effect-comfy"
        # Left out of the editor's node list, where nobody can use them.
        DEV_ONLY = True

    class EffectComfyValue(Common):
        DESCRIPTION = "Gives a value that a TypeScript program holds. The effect-comfy library adds it."
        RETURN_TYPES = ("*",)
        RETURN_NAMES = ("value",)
        # A value is kept as the list ComfyUI made of it. A list of one is, to
        # the next node, that one value.
        OUTPUT_IS_LIST = (True,)
        FUNCTION = "load"

        @classmethod
        def INPUT_TYPES(cls):
            return {
                "required": {"step": ("STRING", {}), "value": ("STRING", {})},
                "hidden": {"prompt": "PROMPT"},
            }

        def load(self, step, value, prompt=None):
            return (sessions.load(step, value, prompt),)

    class EffectComfyKeep(Common):
        DESCRIPTION = "Holds a value for a TypeScript program. The effect-comfy library adds it."
        RETURN_TYPES = (KEPT,)
        RETURN_NAMES = ("kept",)
        INPUT_IS_LIST = True
        FUNCTION = "keep"

        @classmethod
        def INPUT_TYPES(cls):
            return {
                "required": {"step": ("STRING", {}), "slot": ("STRING", {}), "value": ("*", {})},
                "optional": {"before": _KEPT_BEFORE},
                "hidden": {"prompt": "PROMPT"},
            }

        def keep(self, step, slot, value, before=None, prompt=None):
            sessions.keep(step[0], slot[0], value, prompt[0])
            return ("kept",)

    class EffectComfyStep(Common):
        DESCRIPTION = "Ends a step of a TypeScript program. The effect-comfy library adds it."
        RETURN_TYPES = ()
        OUTPUT_NODE = True
        FUNCTION = "finish"

        @classmethod
        def INPUT_TYPES(cls):
            return {
                "required": {"step": ("STRING", {})},
                "optional": {"kept": _KEPT_BEFORE},
                "hidden": {"prompt": "PROMPT"},
            }

        def finish(self, step, kept=None, prompt=None):
            sessions.finish(step, prompt)
            return ()

    return {VALUE: EffectComfyValue, KEEP: EffectComfyKeep, STEP: EffectComfyStep}
