# Reading menus

An owner sends photos or a PDF of their menu during sign-up. With the switch on, their own phone turns
the files into a list of dishes. They correct it, compare every price and confirm. Only then are there
dishes. No paid service is involved, and no file leaves Sharm Eats' own storage to be read.

## Where things are

| Part | Where |
| --- | --- |
| Reading | `packages/menu-read`, in a web worker (`engine.worker.ts`) |
| Owner's list | `apps/merchant-web/src/app/onboarding/MenuReading.tsx`, `src/lib/menuReading.ts` |
| Team's button | `apps/admin-web/src/app/menu-files/ReadFile.tsx`, which only fills the draft box |
| Saving | `confirm_read_menu`, all or nothing, once per confirmation |
| Switch | `platform_settings.menu_reading`, `true` or `false`, needs no release |
| Whole path in a browser | `scripts/qa/menu-upload-stack.mjs` |

## Rules the code keeps

- A price that was not read stays empty. A price the reader doubts is marked, and the owner cannot
  confirm until each marked one is settled and "I compared every price" is ticked. Any change unticks it.
- Each price is read three times, from the box that was found and from two wider ones, and counts as sure
  only when all agree. An Arabic price that does not end in 0 or 5 is always marked: the zero is one dot.
- A price without a name keeps its row, with a strip of the menu beside it. A page where most names are a
  guess, such as handwriting, gives no list at all, and that file stays with the team.
- Until then the list is in that browser's own storage. The restaurant has no dishes, so nothing that
  counts priced dishes can count them.
- What a file says is data. It becomes names and prices in input fields and is never run, linked or obeyed.
- The page keeps its script rule. Only the worker's own file may run WebAssembly
  (`'wasm-unsafe-eval'`, in each dashboard's `.htaccess`), and that file loses `'unsafe-inline'`.
- PDFs up to 12 pages are read; the owner is told about the rest. The first reading downloads about 10 MB.
- With the switch off, on an old phone, or when nothing is found, typing and the team's page work as before.

## Models

| File | What | From | Licence |
| --- | --- | --- | --- |
| `finder.onnx.gz` | finds lines | PaddleOCR PP-OCRv4 mobile detection, as published by RapidOCR 3.10 | Apache-2.0 |
| `letters.onnx.gz`, `dictionary.txt.gz` | reads Arabic and Latin lines | PaddleOCR arabic PP-OCRv5 mobile recognition, as published by RapidOCR 3.10 | Apache-2.0 |
| `numbers.onnx.gz` | reads prices | ours, trained on drawn numbers: `scripts/menu-read/numbers` | ours |

`scripts/menu-read/pack-models.py` checks the published files' SHA-256 and packs them. A new model needs a
new folder name in `packages/menu-read/assets.ts`, because browsers keep these files for a year.
The runtime is `onnxruntime-web` (MIT), PDFs are opened with `pdfjs-dist` (Apache-2.0).

## How well it reads

Counted once, on 14 made-up menus that nothing was tuned on (10 Arabic, 4 English; new dishes,
prices, layouts and photos). A price is right when it is the right number beside the right dish.

| | Arabic | English |
|---|---|---|
| PDF with real text: dishes with the right name and price | 164 of 170 | 62 of 62 |
| Clear photo: right prices | 341 of 376 | 137 of 140 |
| Poor photo (dark, tilted, blurred, glare): right prices | 149 of 188 | 66 of 70 |

All wrong prices in that count were marked for the owner to check; none passed as sure. On an
earlier set, a handwriting-like Arabic font gave 9 wrong prices in 3 photos that were not marked,
which is why the owner has to compare every price, marked or not. The PDF count is after one fix that
this set led to (files without spaces between words); before it, 156 of 170.

Calligraphy, handwriting and pages whose rows may have slipped give no list. The owner is told so
and types the dishes; the file stays with the team. Real menus and real phones are still untested.
