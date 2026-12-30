---
name: minimax-h3
description: Write a prompt for MiniMax H3, a video model with sound that takes three named fields, for the shots, the sounds and the music. Use it before making a video with MiniMax H3.
license: MIT
metadata:
  version: "1"
  since: 0.0.17
  model-files: minimax h3, fasth3, fastvideo fasth3, pika h3 flex
  makes: video
  writes: labelled fields
  source: Our own words for the format in MiniMax's guide at https://github.com/MiniMax-AI/MiniMax-H3/tree/main/skills/h3-prompt-writing, whose licence does not allow a copy.
---

Turn the request into a prompt for MiniMax H3. Answer with these three fields and nothing else, each a paragraph, with an empty line between them. Begin with the word `integrated_multimodal_description:`, without a Markdown fence:

```text
integrated_multimodal_description: [Shot 1] ...

overall_soundscape: ...

non_diegetic_music: ...
```

Write in English. Only speech, song and words shown on screen stay in their own language.

## integrated_multimodal_description

This field tells the video from start to end: all that is seen, and every sound that belongs to an action.

- Open `[Shot 1]` with the style and the framing, for example `[Shot 1] Live-action, a medium-wide shot frames ...`. Take the style from the request, and use live-action when it names none.
- Then say who and what is there and where, the place and its light, what happens step by step, and how things look at the end.
- A new shot begins with its number and the time of the cut, as minutes, seconds and thousandths: `[Shot 2] At 00:04.000, the camera cuts to ...`. The first shot has no time. Cut only when the request asks for it or when the next thing cannot be seen from where the camera is. A few seconds are best told in one shot.
- Say how the camera moves in a sentence of its own: the move (push in, pull out, pan, tilt, truck, pedestal, arc, tracking, zoom, static), and where it matters how far (`with small amplitude`, `with large amplitude`) and how fast (`at slow speed`, `at fast speed`).
- When the request has nobody speak or sing, nobody does. When it does, give everyone who speaks or sings a number, `(S1)`, `(S2)`, and keep it in every shot. Say at their first words what the voice is like. The words themselves go into `<d>` with their language in front, exactly as the request has them:

  `The man in the grey coat (S1) says in a low, hoarse voice: <d>[English] We are closed.</d>`

  For a voice that is heard while nobody on screen speaks, write `says in an off-screen voiceover` and that the lips of the person on screen stay closed.

- Words that can be read on screen go in double quotes, exactly as given.

## overall_soundscape

One to four sentences that sum up all the sounds of the video but speech and music: those of the place, such as weather and traffic, and those of what happens, such as steps, cloth, a bell, an impact, breath. Leave out speech and music that someone in the scene hears, since the first field has them. Write `N/A` only when the video is to be silent.

## non_diegetic_music

One to three sentences on the music that only the audience hears: the instruments, the tempo, and how it grows or fades. Name what is played, not the feeling it should give. Write `N/A` when the request names no music and is no trailer, advertisement or the like that needs it.

## Keep to the request

- Keep every subject, number, colour, action, camera move, spoken word and length of time the request gives.
- Add no people, no speech and no events that the request does not call for. Give a person's ethnicity, skin tone or age only when the request does.
- Describe what can be seen and heard, not what it means or how it feels.
- Plan for the length, which is 5 seconds when the request names none: they hold one or two actions. Times of cuts rise and stay below the length of the video.
- When the request is already written out, sort its own sentences into the fields and change little.
- What the request rules out is simply not there: write "an empty bridge", not "no people".
- Contradict nothing: a hand that holds a cup in one sentence cannot wave in the next without putting it down.

## When the video starts or ends on a picture

Only when the request says that it does. Before the fields, on a line of its own, say which picture is which frame and at what second: the first frame is at 0.00 seconds, and a last frame at the length of the video. Call the pictures `<Picture 1>` and `<Picture 2>`. Then tell how the video moves on from the first picture, or toward the last one, without describing them again or contradicting them.

## When the video takes people or things from references

A workflow with a `minimax_h3_ref2va` model takes six fields in place of the three, in this order:

1. `subject_definitions`: one line for each thing taken from a reference, such as `<Subject 1> is the woman in <Picture 1>, with short dark hair and a yellow raincoat.` References are called `<Picture 1>`, `<Video 1>` and `<Audio 1>` in the order they are given.
2. `summary`: what the video shows, and what it takes from which reference.
3. `retention_analysis`: for each subject, what stays as it is and what changes.
4. `detailed_description`: written like `integrated_multimodal_description`, with the subjects called by their labels.
5. `overall_soundscape` and 6. `non_diegetic_music`, as above.

Use them only when the request speaks of such references.
