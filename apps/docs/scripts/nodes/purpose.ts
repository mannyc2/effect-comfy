/**
 * What the node classes that people use most are for, each in a sentence or two.
 *
 * ComfyUI has texts for some of them as well. Those are under the GPL, and the site has none of
 * them (`../specs.ts`), so write what you know of a node here, and copy nothing from there.
 */
export const purposes: Readonly<Record<string, string>> = {
  // Models
  CheckpointLoaderSimple:
    "Loads a checkpoint: one file with a model, its text encoder and its VAE. ComfyUI looks for them in models/checkpoints.",
  UNETLoader:
    "Loads the model itself, from models/diffusion_models. Its text encoder and its VAE come from loaders of their own.",
  CLIPLoader:
    "Loads the text encoder that reads your prompt, from models/text_encoders. Its type says which model it is for.",
  DualCLIPLoader: "Loads two text encoders at once, for models such as Flux.1 that read the prompt with both.",
  TripleCLIPLoader: "Loads the three text encoders of Stable Diffusion 3 at once.",
  VAELoader:
    "Loads a VAE, from models/vae. It turns pictures into latents, the small form that a model works in, and back.",
  LoraLoaderModelOnly: "Adds a LoRA to a model: a small file that teaches it a style, a person or a shortcut.",
  LoraLoader:
    "Adds a LoRA to a model and its text encoder: a small file that teaches them a style, a person or a shortcut.",
  ControlNetLoader: "Loads a ControlNet, which holds a model to the shapes in a picture, from models/controlnet.",
  UpscaleModelLoader: "Loads a model that makes pictures larger, from models/upscale_models.",
  LatentUpscaleModelLoader: "Loads a model that makes a latent larger, before it is a picture or a video.",
  CLIPVisionLoader: "Loads a model that looks at pictures for another one, from models/clip_vision.",
  LTXAVTextEncoderLoader:
    "Loads the text encoder that reads your prompt for LTX-2. It also needs the LTX-2 checkpoint, for the part that connects the two.",
  LTXVAudioVAELoader: "Loads the part of an LTX-2 checkpoint that turns latents into sound.",
  LoadBackgroundRemovalModel: "Loads a model that tells what is in front in a picture from what is behind it.",

  // Prompts, and what else leads a model
  CLIPTextEncode:
    "Turns a prompt into numbers that a model can follow. A workflow often has two: what you want, and what you don’t.",
  ConditioningZeroOut:
    "Sets a prompt to zeros. That stands in for the negative prompt of a model that doesn’t use one.",
  ConditioningCombine: "Lets a model follow two prompts at the same time.",
  TextEncodeQwenImageEdit:
    "Turns an instruction and a picture into what the first Qwen-Image-Edit can follow. Later ones take TextEncodeQwenImageEditPlus.",
  TextEncodeQwenImageEditPlus:
    "Turns an instruction and up to three pictures into what Qwen-Image-Edit can follow, from version 2509 on.",
  CLIPVisionEncode: "Turns a picture into numbers that a model can follow, as a text encoder does with a prompt.",
  ReferenceLatent:
    "Shows an editing model a picture, as a latent from VAEEncode. Put one after another for more pictures, if the model can take them.",
  FluxKontextMultiReferenceLatentMethod: "Chooses how an editing model tells your reference pictures apart.",
  FluxGuidance:
    "Sets how closely a model such as Flux.1 dev keeps to your prompt. The sampler’s cfg still works, so set that to 1.",
  ControlNetApplyAdvanced:
    "Holds the result to a picture of edges, depth or a pose, for all of the steps or a part of them. It doesn’t find those in a photo: a node such as Canny does.",
  InpaintModelConditioning: "Gets a picture and its mask ready for a model that was made to fill in masked parts.",
  LTXVConditioning: "Tells an LTX model the frame rate, along with the prompts.",
  LTXVAddGuide: "Shows an LTX model a picture that the video should have at a certain frame.",
  LTXVCropGuides: "Takes the pictures that LTXVAddGuide added out of the finished video again.",

  // What a run starts from
  EmptyLatentImage: "Sets the size of a new picture, and how many to make at once.",
  EmptySD3LatentImage:
    "Sets the size of a new picture, and how many to make at once, for models such as SD3, Flux.1 and Qwen-Image.",
  EmptyFlux2LatentImage: "Sets the size of a new picture, and how many to make at once, for Flux.2.",
  EmptyHunyuanLatentVideo: "Sets the size and the length of a new video, for models such as HunyuanVideo and Wan 2.1.",
  EmptyLTXVLatentVideo: "Sets the size and the length of a new video, for LTX models.",
  LTXVEmptyLatentAudio: "Sets the length of the sound that LTX-2 makes along with a video.",
  WanImageToVideo:
    "Starts a video from a picture, for Wan 2.1 and the 14B models of Wan 2.2. It also sets the size and the length.",
  WanFirstLastFrameToVideo:
    "Gives Wan the first and the last picture of a video, to make what is between them. It also sets the size and the length.",
  LTXVImgToVideoInplace: "Puts a picture at the start of a video, for an LTX model to go on from.",
  LTXVPreprocess: "Compresses a picture the way a video is compressed, before an LTX model starts from it.",
  ResolutionSelector:
    "Choose a shape such as 16:9 and a size in megapixels, and it works out both sides in pixels. They are multiples of 8, unless you set another number.",
  RandomNoise: "Makes the noise that a run starts from. The same seed makes the same noise.",
  DisableNoise: "Adds no noise, for a sampler that goes on where another one stopped.",

  // Sampling
  KSampler:
    "Makes the picture, still as a latent. It starts from noise and takes it away step by step, led by the prompts. With denoise below 1 it keeps some of the picture that it gets.",
  KSamplerAdvanced: "A KSampler that can begin and stop at any step, so that two models can share the work.",
  SamplerCustom: "A KSampler that gets its sampler and its steps from other nodes.",
  SamplerCustomAdvanced:
    "A KSampler in parts: the noise, the guidance, the sampler and the steps each come from a node of their own.",
  KSamplerSelect: "Chooses the sampler, which is the method that takes the noise away.",
  BasicScheduler: "Plans how much noise is left after each step.",
  Flux2Scheduler: "Plans how much noise is left after each step for Flux.2, which depends on the size of the picture.",
  LTXVScheduler: "Plans how much noise is left after each step, for LTX models.",
  ManualSigmas: "Takes the noise of each step as numbers that you write yourself.",
  SplitSigmas: "Splits the plan of the steps in two, so that two samplers can share them.",
  CFGGuider:
    "Leads the sampling by two prompts, one for what you want and one for what you don’t. Its cfg says how strictly.",
  BasicGuider: "Leads the sampling by one prompt, with no negative one.",
  CFGNorm: "Holds back what a high cfg adds, where it would get too strong.",
  ModelSamplingAuraFlow:
    "Sets the shift, for models such as Qwen-Image and Z-Image. A higher one spends more of the steps on the composition, and a lower one more on details.",
  ModelSamplingSD3:
    "Sets the shift, for models such as SD3 and Wan. A higher one spends more of the steps on the composition, and a lower one more on details.",
  ModelSamplingFlux: "Sets the shift of Flux.1 to go with the size of the picture.",
  DifferentialDiffusion: "Lets a soft mask change a picture a little where it is gray, and fully where it is white.",

  // Latents
  VAEDecode: "Turns a latent, the small form that a model works in, into a picture.",
  VAEDecodeTiled: "Turns a latent into a picture piece by piece, which takes less memory.",
  VAEDecodeAudio: "Turns a latent into sound.",
  LTXVAudioVAEDecode: "Turns a latent of LTX-2 into sound.",
  VAEEncode: "Turns a picture into a latent, the small form that a model works in.",
  VAEEncodeForInpaint:
    "Turns a picture into a latent with the masked part gray, for a model to fill in. Keep denoise at 1, or the gray shows through.",
  SetLatentNoiseMask: "Keeps a sampler to the masked part of a picture.",
  LatentUpscale:
    "Makes a latent larger, to a width and a height. A sampler then has to add the details. For Flux.2 it comes out twice as large as you say.",
  LatentUpscaleBy: "Makes a latent larger by a factor. A sampler then has to add the details.",
  LTXVLatentUpsampler: "Makes the latent of an LTX video larger, with a model that was made for it.",
  LTXVConcatAVLatent: "Joins a video and a sound into one latent, for models that make both together, such as LTX-2.",
  LTXVSeparateAVLatent: "Takes apart what a model such as LTX-2 made: one latent for the video, and one for the sound.",
  TrimVideoLatent:
    "Takes the beginning off a video while it is a latent. It counts frames of the latent, and one of those is about 4 frames of a Wan video.",
  RepeatLatentBatch: "Repeats a latent, to make several pictures from the same beginning.",

  // Pictures
  LoadImage:
    "Reads a picture from ComfyUI’s input folder. The mask is what you painted on it, or what is see-through in the file.",
  LoadImageMask: "Reads a mask from one color of a picture, or from how see-through it is.",
  SaveImage:
    "Saves pictures as PNG files in ComfyUI’s output folder. The workflow is in each file, so that you can open it again.",
  SaveImageAdvanced: "Saves pictures in ComfyUI’s output folder, as PNG, EXR or AVIF.",
  PreviewImage: "Shows pictures without keeping them: they go to ComfyUI’s temp folder.",
  ImageCompare: "Lays one picture over another, with a slider to see the difference.",
  GetImageSize: "Measures a picture: how wide and how high it is in pixels, and how many came in together.",
  ResizeImageMaskNode: "Resizes a picture or a mask: to a size, by a factor, or to a number of megapixels.",
  ImageScaleToTotalPixels: "Resizes a picture to a number of megapixels, and keeps its proportions.",
  ImageScaleToMaxDimension: "Resizes a picture so that its longer side is as long as you say.",
  ImageScaleBy: "Resizes a picture by a factor.",
  ImageScale: "Resizes a picture to a width and a height. With 0 for one of them it keeps the proportions.",
  ImageUpscaleWithModel:
    "Makes a picture larger with a model that draws in the details, such as ESRGAN. How much larger depends on the model.",
  FluxKontextImageScale:
    "Resizes a picture to about one megapixel, in the closest shape that Flux.1 Kontext works well with. What sticks out is cut off.",
  ImageFromBatch: "Takes one picture out of many, or a few in a row.",
  BatchImagesNode:
    "Puts pictures together, so that the next nodes take them all at once. They all get the size of the first, and what doesn’t fit is cut off.",
  ImageStitch: "Joins two pictures into one, beside each other or one above the other.",
  ImagePadForOutpaint: "Adds room around a picture, and a mask of it, for a model to fill in.",
  ImageCropV2: "Cuts a part out of a picture.",
  ImageInvert: "Turns each color of a picture into its opposite.",
  ImageBlur: "Blurs a picture or a mask.",
  Canny: "Draws the edges in a picture as white lines on black, for a ControlNet to follow.",
  EmptyImage: "Makes a picture of one color.",
  JoinImageWithAlpha: "Makes a picture see-through where a mask says so.",
  RemoveBackground:
    "Finds what is in front in a picture, and gives it as a mask. Invert that before JoinImageWithAlpha, which clears what a mask covers.",
  GLSLShader: "Runs a shader of your own on pictures: a small program that works out the color of each pixel.",

  // Masks
  MaskPreview: "Shows a mask as a picture in black and white.",
  InvertMask: "Swaps what a mask covers and what it doesn’t.",
  ImageToMask:
    "Makes a mask out of the red, green or blue of a picture, or out of its alpha. Alpha masks what is solid, the opposite of LoadImageMask.",
  MaskToImage: "Turns a mask into a picture in black and white.",
  GrowMask: "Makes the masked part larger on all sides, or smaller.",
  SolidMask: "Makes a mask that has the same value everywhere.",
  MaskComposite: "Puts one mask onto another, to add it, take it away or keep what both have.",

  // Video and sound
  LoadVideo: "Reads a video from ComfyUI’s input folder.",
  CreateVideo:
    "Plays pictures one after another as a video, at the fps that you set. A sound that you connect goes with it.",
  SaveVideo: "Writes a video to ComfyUI’s output folder, as MP4, MKV, WebM or MOV.",
  GetVideoComponents: "Takes a video apart, into its pictures, its sound and its frame rate.",
  "Video Slice":
    "Keeps one piece of a video: from a start time, for as many seconds as you say. With 0 seconds it goes on to the end.",
  LoadAudio: "Reads a sound from ComfyUI’s input folder.",
  SaveAudioAdvanced: "Saves a sound in ComfyUI’s output folder, as FLAC, MP3 or Opus.",
  SaveAudio: "Saves a sound as FLAC in ComfyUI’s output folder. It is deprecated, and SaveAudioAdvanced does the same.",
  SaveAudioMP3:
    "Saves a sound as MP3 in ComfyUI’s output folder. It is deprecated, and SaveAudioAdvanced does the same.",
  PreviewAudio: "Lets you listen to a sound without keeping it.",
  SaveGLB: "Saves a 3D model in ComfyUI’s output folder.",

  // Values and texts
  PrimitiveInt: "Holds a whole number, so that you can set it in one place for several nodes.",
  PrimitiveFloat: "Holds a number, so that you can set it in one place for several nodes.",
  PrimitiveBoolean: "Holds a yes or no, so that you can set it in one place for several nodes.",
  PrimitiveString: "Holds a line of text, so that you can write it in one place for several nodes.",
  PrimitiveStringMultiline: "Holds a text, so that you can write it in one place for several nodes.",
  CustomCombo: "Holds a choice from a list that you write yourself.",
  ComfySwitchNode:
    "Passes on one of two things, depending on a yes or no. What only the other one needs isn’t worked out.",
  ComfyMathExpression: "Works out a formula, such as a + b, with the numbers that you connect.",
  ComfyNumberConvert: "Turns a text, a number or a yes or no into a number.",
  PreviewAny:
    "Connect anything to it to read what is in there, such as a number or a whole list. The text also comes out, for other nodes.",
  StringConcatenate: "Joins two texts, with something between them if you like.",
  StringFormat: "Fills values into a text: {a} becomes the first one.",
  StringReplace: "Replaces a piece of a text by another, everywhere it is.",
  RegexExtract: "Takes the part out of a text that fits a pattern.",
  RegexReplace: "Replaces the parts of a text that fit a pattern.",
  JsonExtractString: "Takes one value out of a text in JSON, by its key.",
  CreateList: "Makes a list of what you connect. Most nodes that get it run once for each thing in it.",
  GetItemFromList: "Takes one thing out of a list, by its place. The first has place 0.",
  TextGenerateV2:
    "Writes a text with a language model, from a prompt, and from pictures, videos or sounds if you connect them.",
  TextGenerateLTX2Prompt: "Writes a longer prompt for LTX-2 out of yours, with a language model."
}
