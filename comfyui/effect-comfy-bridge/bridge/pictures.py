"""Pictures out of ComfyUI's IMAGE and MASK tensors, and back into them.

They go through memory only. ComfyUI's own way, a file in its temp folder, would
let anybody who sees the file's name read it.
"""

from io import BytesIO
from typing import Any

import numpy
import torch
from PIL import Image, ImageOps

# What a program may send. Pillow opens many more kinds, some by running
# other programs.
FORMATS = ("PNG", "JPEG", "WEBP")

# A small file can hold a picture that fills the memory: ComfyUI keeps 12 bytes for
# each pixel of an IMAGE, so one of this size takes 805 MB.
MAX_PIXELS = 8192 * 8192

MODES = {1: "L", 3: "RGB", 4: "RGBA"}


class NotAPicture(Exception):
    """The value holds no pictures, or the file is not one ComfyUI can read."""


def _frames(value: Any) -> list[torch.Tensor]:
    """An IMAGE is (batch, height, width, channels); a MASK (batch, height, width) or one less."""
    if not isinstance(value, torch.Tensor) or not value.is_floating_point():
        raise NotAPicture("This value is not a picture: read an IMAGE or a MASK.")
    if value.dim() == 2:
        value = value.unsqueeze(0)
    if value.dim() == 3:
        value = value.unsqueeze(-1)
    if value.dim() != 4 or value.shape[-1] not in MODES or 0 in value.shape[1:]:
        raise NotAPicture(f"A tensor of shape {tuple(value.shape)} is not a picture.")
    return list(value)


@torch.inference_mode()
def read(values: list[Any], index: int) -> tuple[bytes, int]:
    """The picture at `index` as a PNG, and how many there are."""
    frames = [frame for value in values for frame in _frames(value)]
    if not 0 <= index < len(frames):
        raise NotAPicture(f"There is no picture {index}: this value holds {len(frames)}.")
    frame = torch.nan_to_num(frames[index].float()).clamp(0, 1)
    # Rounded, so a picture read and given back is the same. ComfyUI's SaveImage
    # cuts the fraction off, which can make a value one lower.
    pixels = (frame * 255).round().to(torch.uint8).cpu().numpy()
    channels = pixels.shape[-1]
    picture = Image.fromarray(pixels[:, :, 0] if channels == 1 else pixels, MODES[channels])
    out = BytesIO()
    picture.save(out, format="PNG", compress_level=1)
    return out.getvalue(), len(frames)


def give(kind: str, file: bytes) -> torch.Tensor:
    """A file as the IMAGE that ComfyUI's LoadImage gives, or as the MASK that LoadImageMask gives of its red channel.

    Transparency is dropped, and of a moving picture only the first is read.
    """
    try:
        picture = Image.open(BytesIO(file), formats=FORMATS)
        width, height = picture.size
        if width * height > MAX_PIXELS:
            raise NotAPicture(f"A picture of {width}x{height} is too large: at most {MAX_PIXELS} pixels.")
        levels = _levels(ImageOps.exif_transpose(picture), kind == "MASK")
    except NotAPicture:
        raise
    except Exception as error:
        raise NotAPicture(f"The file could not be read as {', '.join(FORMATS)}.") from error
    return torch.from_numpy(levels).unsqueeze(0)


def _levels(picture: Image.Image, mask: bool) -> numpy.ndarray:
    if picture.mode.startswith("I"):
        # Gray of 16 bits, which `convert` would cut to its lowest 8.
        light = numpy.asarray(picture).astype(numpy.float32) / 65535
        return light if mask else numpy.stack([light] * 3, axis=-1)
    colors = picture.convert("RGB")
    return numpy.asarray(colors.getchannel("R") if mask else colors).astype(numpy.float32) / 255
