# Retouch

An app for one job: this photo is right, except for one thing.

1. Drop a photo.
2. Draw a line around the part that should change. It needs no care: it is pulled onto the edge of the thing.
   Rubbing works well for laces and straps. A tap is quickest, but often takes less than the whole thing.
3. Say what should change: "Make the laces cream".
4. Four tries come back, each at the same spot and the same size as your photo. Press and hold one to see
   your photo there. Throw out the worse ones until one is left.
5. Keep it, change the next thing, or go back. Save the photo when you're done.

The model never gets to touch the rest of the photo. It is sent a piece around the part, and only the part of
what it gives back goes into the photo, with a soft edge along it. The page then counts the pixels around the part
that differ, and says where else the model changed something that was left out: put it in when it is a shadow or a
reflection. After saving, the file is opened again. The page says whether it is exactly what you saw, and how many
of its pixels are still the first photo's own.

A PNG holds exactly what the page shows, at the photo's own size, and see-through where the photo was. "Save as
JPEG" rounds colours a little everywhere, as every JPEG does, and puts white behind a cut-out. Neither has what
the camera wrote into the photo, such as its date and place. A page works with 8 bits and sRGB colours, so a photo
with more than that loses the rest, and the page says so when it opens one.

The browser's Back goes one step back, from the tries to the photo and from there to the start. The page asks
first when a change that no file has would be lost.

Two more jobs are made of the same pieces:

- **Everything around it.** Mark the product and say "Put it on white marble". The product stays as it is, to the
  pixel, and all the rest is new.
- **One product in several colours.** Name them, "red, dark blue, mustard yellow", and each try is one of them.
  "Save each one" writes a file for every colour.

## Try it

```sh
bun run retouch                                  # a pretend ComfyUI, which only knows colours
COMFYUI_URL=http://127.0.0.1:8188 bun run retouch --workflow edit.json
```

Then open <http://localhost:4420>. The two photos there open with a part marked and the words filled in, so that
Enter is enough for a first look. `--dev` builds the page anew each time it is opened.

`edit.json` is any workflow that takes a photo and gives one back, saved or exported from ComfyUI. The app looks
at the names, titles and types of its inputs for the photo, the marked part, the words, the seed, and how many
pictures a run makes. When it picks the wrong photo, part, words or seed, name it: `--photo 12.image`,
`--mask 14.image`, `--words 6.text`, `--seed 3.seed`. A workflow without an input for the marked part gets it in the photo's
transparency, which `LoadImage` gives as its mask.

How the words should sound is up to the workflow's model. One that follows orders wants the thing named: "Make
the laces cream" changes them where "cream laces" may change nothing.

| Key                       | What it does                                          |
| ------------------------- | ----------------------------------------------------- |
| Enter                     | asks for the tries                                    |
| `1` to `9`                | opens a try large                                     |
| left, right               | the try before or after it                            |
| Space, held               | shows your photo instead                              |
| `X`, `K`                  | throws the open try out, or keeps it                  |
| `0`                       | zooms out again, next to the tries                    |
| arrows, Enter (the photo) | move a cross over the photo and mark what is under it |
| Alt, held while marking   | takes away instead of adding                          |

Closing the page forgets the photo, the tries and what it learned about how long runs take: all of that is in its
memory. ComfyUI keeps what it was sent and what it made: two files in its input folder for each part
(`retouch-photo-…`, `retouch-part-…`), and one picture in its output folder for each try.

## How it is made

| Where         | What                                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/picture` | Pixels, with no page and no server: finds the part that a line, a rub or a tap means, cuts out what the model gets, lays a try in, and measures what changed.                   |
| `src/page`    | The page, in Effect UI. Its worker holds every pixel (`Bench`), the page holds facts about them, and each try is a run of the library's client that ends when it is thrown out. |
| `src/server`  | Serves the page, and ComfyUI through the library's `ComfyHost`. `Painter` is the pretend ComfyUI.                                                                               |
| `src/main.ts` | Picks the real ComfyUI or the pretend one.                                                                                                                                      |

The photos in `files/samples` are in the public domain (CC0), from Wikimedia Commons: "Brown leather boots on a
wood floor" and "Large ceramic bottles". The typeface is Archivo, under the SIL Open Font License
(`files/fonts/LICENSE.txt`).
