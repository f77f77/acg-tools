"""Guard capture alignment without storing private frames in the repository."""
from importlib import import_module
import unittest

import numpy as np
from PIL import Image

from lib_sprite_sheet import unpack_cell

matcher = import_module("match-test-fixtures")


class MatchGeometry(unittest.TestCase):
    def test_legacy_centered_icon_is_lossless(self):
        icon = Image.new("RGBA", (64, 64), (18, 45, 90, 255))
        icon.putpixel((0, 63), (255, 0, 0, 255))
        for size in (64, 128):
            cell = Image.new("RGBA", (size, size))
            cell.paste(icon, ((size - 64) // 2,) * 2)
            result = unpack_cell(cell, dict(x=0, y=0, w=size, h=size))
            self.assertEqual(result.tobytes(), icon.tobytes())

    def test_clipped_translations_keep_zero_padding(self):
        gray = np.arange(4096, dtype=np.float32).reshape(64, 64) % 251 + 0.25
        full = list(matcher.iter_query_variants(gray))
        compact = list(matcher.iter_query_variants(gray, compact=True))
        self.assertEqual(len(full), 87)
        self.assertEqual(len(compact), 150)
        np.testing.assert_array_equal(full[0], gray)
        # At 1x the first (-8,-8) shift moves the source down and right.
        shifted = np.zeros_like(gray)
        shifted[8:, 8:] = np.floor(gray[:-8, :-8])
        np.testing.assert_array_equal(compact[26], shifted)
        self.assertFalse(any(np.array_equal(v, shifted) for v in full))

    def test_dark_rows_above_the_bottom_bar_are_preserved(self):
        for size in (48, 116):
            pixels = np.full((size, size, 3), 180, dtype=np.uint8)
            pixels[-1] = pixels[-3] = 10
            cleaned = np.asarray(matcher.suppress_card_background(Image.fromarray(pixels)))
            self.assertTrue((cleaned[-1] == 0).all())
            np.testing.assert_array_equal(cleaned[-3], pixels[-3])


if __name__ == "__main__":
    unittest.main()
