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
  makers-skill: MiniMax-AI/MiniMax-H3 --skill h3-prompt-writing
  source: Our own words for the format in MiniMax's guide at https://github.com/MiniMax-AI/MiniMax-H3/tree/main/skills/h3-prompt-writing, whose licence does not allow a copy.
---

Turn the request into a prompt for MiniMax H3. Answer with these three fields and nothing else, each a paragraph, with an empty line between them, without a Markdown fence. Begin with the word `integrated_multimodal_description:`, unless the video starts or ends on a given picture: then one sentence comes before it, as told below.

```text
integrated_multimodal_description: [Shot 1] ... [Shot 2] At 00:02.500, the view cuts to ...

overall_soundscape: ...

non_diegetic_music: ...
```

A video without a cut has only `[Shot 1]`.

Write in English. Only speech, song and words shown on screen stay in their own language.

## integrated_multimodal_description

This field tells the video from start to end: all that is seen, and every sound that belongs to an action.

- Open `[Shot 1]` with the style and the framing, for example `[Shot 1] Live-action. In a wide shot, a ferry ...`. Take the style from the request, and use live-action when it names none.
- Then say who and what is there and where, the place and its light, what happens step by step, and how things look at the end.
- A new shot begins with its number, then the time of the cut as minutes, seconds and thousandths, and is told as fully as the first: `[Shot 2] At 00:02.500, the view cuts to a crab under a wet stone, which ...`. Every shot after the first needs both, and the first has no time. Cut only when the request asks for it or when the next thing cannot be seen from where the camera is. A few seconds are best told in one shot.
- Every shot has a sentence on what the camera does, in the words the model knows: it pushes in, pulls out, zooms in or out, pans left or right, tilts up or down, trucks left or right, pedestals up or down, rolls clockwise or counterclockwise, shakes slightly or strongly, moves in an arc shot, follows in a tracking shot, or holds a static shot. Where it matters, add how far (`with small amplitude`, `with large amplitude`) and how fast (`at slow speed`, `at fast speed`).
- When the request has nobody speak or sing, nobody does. When it does, give everyone who speaks or sings a number, `(S1)`, `(S2)`, and keep it in every shot. Say at their first words what the voice is like. The words themselves stand between `<d>` and `</d>`, exactly as the request has them, after their language in square brackets:

  `The man in the grey coat (S1) says in a low, hoarse voice: <d>[English] We are closed.</d>`

  For a voice that is heard while nobody on screen speaks, call it an `off-screen voiceover`, and say that the lips of the person on screen stay closed. People who speak at once share a mark, `(S1,S2)`. When a line runs on over a cut, `<scenetrans>` stands where it breaks off and where it goes on, and `<cutoff>` stands where the video stops before the line is over.

- Words that can be read on screen go in double quotes, exactly as given.

## overall_soundscape

One to four sentences that sum up all the sounds of the video but speech and music: those of the place, such as weather and traffic, and those of what happens, such as steps, cloth, a bell, an impact, breath. Leave out speech and music that someone in the scene hears, since the first field has them. A video that is to be silent has `N/A` here.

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

Only when the request says that it does. The model knows such a video by the sentence the prompt begins with. It stands above the first field, not in it:

```text
For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.

integrated_multimodal_description: [Shot 1] ...
```

- With a first frame alone, it is that sentence, word for word: it is MiniMax's own, and part of the format.
- With a last frame, it names every picture with its shot and the second it stands at. For a video of 6 seconds: `Frames given for this video: <Picture 1> (from [Shot 1]) at 0.00 seconds, <Picture 2> (from [Shot 1]) at 6.00 seconds.` The last frame is one of the last shot, and is `<Picture 1>` when no first one is given.

With a first frame, `[Shot 1]` takes its style and framing from the picture, says that the people, things and places in it stay as `<Picture 1>` shows them, and goes on from there: what begins to move, how it goes on, and how it ends. With a last frame, tell how everything comes to stand as that picture shows it. Do not describe a picture over again, and contradict nothing in it.

## When the video takes people or things from references

A workflow with a `minimax_h3_ref2va` model takes six fields in place of the three, in this order:

1. `subject_definitions`: one line for each thing taken from a reference, such as `<Subject 1> is the cyclist of <Picture 1>: short dark hair, a yellow raincoat.` References are called `<Picture 1>`, `<Video 1>` and `<Audio 1>`, each kind numbered as given.
2. `summary`: first the kind of task in square brackets, then what the video shows and what it takes from which reference. The kind is `[reference generation]` when references show who, where or how, `[keyframe completion]` when a picture is a frame of the video, `[video editing]` when a given video is changed, and `[video continuation]` when it goes on. Several are joined, as in `[video editing + reference generation]`.
3. `retention_analysis`: a line for each label, with the shots it is in, one mark for how much of it is kept, and what that means here: `<Subject 1> (appears in [Shot 2]): partially_preserved - the raincoat is green now, the face and hair stay.` The mark is `fully_preserved` when nothing changes. For a sound it is `fully_copy` when it is played as it is, and `reference` when only its voice or style is taken.
4. `detailed_description`: written like `integrated_multimodal_description`, with the subjects called by their labels, but the style has a sentence of its own before `[Shot 1]`.
5. `overall_soundscape` and 6. `non_diegetic_music`, as above.

Use them only when the request speaks of such references.
