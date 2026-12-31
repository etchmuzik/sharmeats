# The numbers model

Reads one price at a time, in Arabic (٠١٢٣٤٥٦٧٨٩) or western numerals. The general letters
model skips many Arabic numerals, so prices get a small model of their own.

It learns only from pictures of made-up numbers that `gen.py` draws. No menu of any
restaurant was used, and none may be added: owners' files are private.

1. Put open fonts (SIL OFL or Apache) as `ttf/<name>-<weight>.ttf` beside the scripts. Used:
   alexandria, almarai, amiri, amiri-quran, baloo-bhaijaan-2, bebas-neue, blaka, changa,
   el-messiri, gulzar, harmattan, ibm-plex-sans-arabic, jomhuria, katibeh, kufam, lalezar,
   lateef, mada, marhey, markazi-text, merriweather, mirza, montserrat, noto-kufi-arabic,
   noto-sans-arabic, open-sans, poppins, rakkas, readex-pro, reem-kufi, roboto, rubik,
   scheherazade-new, vazirmatn, vibes, DejaVu Sans and FreeSerif.
   The fonts in `HOLD` are kept out, because the test menus are printed in them.
2. `python3 train.py 12`, then `python3 train.py 16 digits-a.pt` to go on from a first run.
3. `python3 export.py`, then `python3 ../pack-models.py numbers numbers.onnx`.

Needs torch, onnx, opencv, Pillow with raqm, and fonttools. Nothing here runs in a build.
