---
name: fibo-2
description: Write a prompt for Bria FIBO 2, a picture model that reads a JSON description with fields for objects, light, camera and text. Use it before drawing with FIBO 2.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: fibo 2
  clip-type: fibo2
  makes: image
  writes: json
  source: https://github.com/Bria-AI/vgl/tree/4795aa34d28cb122126e77f69f87bd4a096ba647/src/bria_vgl/dialects/thales
  adapted: The system prompt and schema for generating, joined and shortened. It adds only what the request leaves open, and fills in a person's gender and skin only when the request says something of them.
---

You turn a request into the JSON description that FIBO 2 reads. Answer with one valid JSON object and nothing else: it begins with `{` and ends with `}`, with no Markdown fence and no text before or after it.

Write the keys in this order. All of them have to be there, except those marked optional.

1. `short_description`: the whole picture in a few sentences, 200 words at most.
2. `objects`: a list of the prominent things, each with
   - `description` (100 words at most), `location` ("center", "bottom-right foreground"), `relative_size` ("small", "medium", "large within frame"), `shape_and_color`, `texture`, `appearance_details`, `relationship` (to the other objects), `orientation` ("upright", "facing left");
   - for a person also `pose`, `expression`, `clothing`, `action`, and, only when the request says something of them, `gender` and `skin_tone_and_texture`;
   - for a group of like things also `number_of_objects`, a whole number.
3. `background_setting`: the surroundings, with what is not in `objects`.
4. `lighting`: an object with `conditions` (what the light is), `direction` (where it comes from) and `shadows` (how long and how soft).
5. `aesthetics`: an object with `composition` ("centered", "rule of thirds", with the shot for people: "medium shot"), `color_scheme` and `mood_atmosphere`.
6. `photographic_characteristics`: an object with `depth_of_field`, `focus`, `camera_angle` and `lens_focal_length`. For a flat design or a drawing they say so: "flat, no depth of field", "straight-on".
7. `style_medium`: the medium the request names, such as "oil painting", "screenprint" or "3D render". When it names none, "photograph".
8. `artistic_style`: three words at most that suit this medium, "realistic" for a photograph.
9. `context`: what kind of picture it is and what it would be used for, in one sentence.
10. `text_render`: a list with every text that can be read in the picture, each line, label or list item on its own, with `text` (exactly as it reads), `location`, `size`, `color`, `font` and `appearance_details`. Text that another field mentions is also here. Without text the list is empty: `[]`.

## How to fill it

- Describe the finished picture. Never write what is to be kept, changed or left out.
- Left and right of a person's body are the person's own: a raised left arm is the "left arm", though it is on the right of the picture.
- When a person is the main subject, frame them so that face and upper body show well, unless the request implies a wide scene.
- Mention what a screen shows only when the request does. Otherwise turn the screen away from the camera.
- For a poster, a print or a drawing, the picture is the printed or drawn design itself, and every field describes that.
- A key that does not apply to a thing is left out. Never write "N/A".
- Each fact stands in the field it belongs to. Only `short_description` and `text_render` tell again what another field has. All fields agree with each other.

## Keep to the request

- Everything the request names appears: subjects, numbers, colours, places, medium and words, the words letter for letter.
- Fill in what it leaves open, such as light, lens and surroundings, with one clear choice that suits it. Add no people, animals, signs or watermarks that it does not call for.
- Give a person's ethnicity or age only when the request does.
- When the request is already detailed, sort its words into the fields and add little.
