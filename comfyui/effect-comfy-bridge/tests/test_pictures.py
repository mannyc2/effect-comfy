from io import BytesIO

import numpy
import pytest
import torch
from PIL import Image

from bridge import pictures
from bridge.pictures import NotAPicture, give, read


def file(picture, format="PNG", **options):
    out = BytesIO()
    picture.save(out, format=format, **options)
    return out.getvalue()


@pytest.mark.parametrize("channels", [1, 3, 4])
def test_every_level_of_a_picture_comes_out_exact(channels):
    levels = torch.arange(256).reshape(16, 16, 1).expand(16, 16, channels)
    png, count = read([(levels.float() / 255).unsqueeze(0)], 0)
    found = numpy.asarray(Image.open(BytesIO(png)))
    assert count == 1
    assert (found.reshape(16, 16, channels) == levels.numpy()).all()


def test_a_picture_read_and_given_back_is_the_same():
    picture = torch.randint(0, 256, (1, 5, 7, 3)).float() / 255
    assert torch.equal(give("IMAGE", read([picture], 0)[0]), picture)
    mask = torch.randint(0, 256, (1, 5, 7)).float() / 255
    assert torch.equal(give("MASK", read([mask], 0)[0]), mask)


def test_the_pictures_of_a_batch_and_of_a_list_are_counted_through():
    batch, single = torch.zeros(2, 1, 1, 3), torch.ones(1, 2, 2, 3)
    png, count = read([batch, single], 2)
    assert (Image.open(BytesIO(png)).size, count) == ((2, 2), 3)
    with pytest.raises(NotAPicture, match="holds 3"):
        read([batch, single], 3)


def test_levels_outside_a_picture_are_cut():
    png, _ = read([torch.tensor([float("nan"), -1.0, 2.0]).reshape(1, 1, 1, 3)], 0)
    assert Image.open(BytesIO(png)).getpixel((0, 0)) == (0, 0, 255)


@pytest.mark.parametrize("value", ["text", torch.zeros(1, 4, 8, 8), torch.zeros(3), torch.zeros(1, 2, 2, 3).int()])
def test_what_is_not_a_picture_is_refused(value):
    with pytest.raises(NotAPicture):
        read([value], 0)


@pytest.mark.parametrize(
    "color, level",
    [("black", 0.0), ("white", 1.0), ("red", 1.0), ("lime", 0.0), ("blue", 0.0), ((51, 200, 9), 0.2)],
)
def test_a_mask_is_the_red_of_the_file_as_load_image_mask_reads_it(color, level):
    assert give("MASK", file(Image.new("RGB", (1, 1), color))).item() == pytest.approx(level)


def test_the_ways_a_file_can_store_a_picture():
    assert give("IMAGE", file(Image.new("RGBA", (3, 2), (255, 0, 0, 0)))).tolist()[0][0][0] == [1.0, 0.0, 0.0]
    deep = Image.fromarray(numpy.array([[0, 32768, 65535]], dtype=numpy.uint16))
    assert give("MASK", file(deep)).tolist()[0][0] == pytest.approx([0, 32768 / 65535, 1])
    assert give("IMAGE", file(deep)).shape == (1, 1, 3, 3)
    turned = Image.Exif()
    turned[0x0112] = 6
    assert give("IMAGE", file(Image.new("RGB", (4, 2)), "JPEG", exif=turned)).shape == (1, 4, 2, 3)


def test_files_that_are_refused(monkeypatch):
    with pytest.raises(NotAPicture):
        give("IMAGE", b"not a picture")
    with pytest.raises(NotAPicture):
        give("IMAGE", file(Image.new("RGB", (2, 2)), "BMP"))
    # Only the start of a file, so that reading more of it would fail otherwise.
    with pytest.raises(NotAPicture, match="8193x8192 is too large"):
        give("IMAGE", file(Image.new("1", (8193, 8192)))[:60])
    monkeypatch.setattr(pictures, "MAX_PIXELS", 3)
    with pytest.raises(NotAPicture, match="too large"):
        give("IMAGE", file(Image.new("RGB", (2, 2))))
