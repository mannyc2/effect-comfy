/**
 * How many of ComfyUI's templates, and of the packs in
 * `scripts/node-links/packs.json`, link an output of one node class to an
 * input of another: by the class that the link comes from, the number of its
 * output, the class that it goes to, and the name of its input.
 * Written by `bun run node-links:update`.
 *
 * Load it with `import()` only, so that a page has it when it asks for it.
 */
import type { NodeLinks } from "./nodeRanking.ts"

export const nodeLinks: NodeLinks = {
  ACN_AdvancedControlNetApply: {
    "0": { ACN_AdvancedControlNetApply: { positive: 2 }, KSampler: { positive: 2 } },
    "1": { ACN_AdvancedControlNetApply: { negative: 2 }, KSampler: { negative: 2 } }
  },
  ACN_AdvancedControlNetApply_v2: { "0": { KSampler: { positive: 2 } }, "1": { KSampler: { negative: 2 } } },
  ACN_SparseCtrlIndexMethodNode: { "0": { ACN_SparseCtrlLoaderAdvanced: { sparse_method: 2 } } },
  ACN_SparseCtrlLoaderAdvanced: { "0": { ACN_AdvancedControlNetApply: { control_net: 2 } } },
  ACN_SparseCtrlRGBPreprocessor: { "0": { ACN_AdvancedControlNetApply: { image: 2 } } },
  ADE_AnimateDiffLoRALoader: { "0": { ADE_ApplyAnimateDiffModelSimple: { motion_lora: 2 } } },
  ADE_ApplyAnimateDiffModelSimple: { "0": { ADE_UseEvolvedSampling: { m_models: 2 } } },
  ADE_LoadAnimateDiffModel: { "0": { ADE_ApplyAnimateDiffModelSimple: { motion_model: 2 } } },
  ADE_MultivalDynamic: { "0": { ADE_ApplyAnimateDiffModelSimple: { scale_multival: 2 } } },
  ADE_UseEvolvedSampling: { "0": { KSampler: { model: 2 } } },
  AILab_ImageCombiner: { "0": { AILab_ImagePreview: { image: 2 } } },
  AILab_LoadImage: { "0": { AILab_ImageCombiner: { background: 2 }, RMBG: { image: 2 } } },
  AILab_QwenVL: {
    "0": {
      GrokImageNode: { prompt: 2 },
      PreviewAny: { source: 3 },
      StringConcatenate: { string_b: 2 },
      UNETLoader: { unet_name: 2 }
    }
  },
  AILab_QwenVL_Advanced: { "0": { PreviewAny: { source: 2 } } },
  AIO_Preprocessor: { "0": { ACN_AdvancedControlNetApply: { image: 2 }, ControlNetApplyAdvanced: { image: 3 } } },
  AddLabel: { "0": { ImageConcatMulti: { image_1: 2, image_2: 2 }, VHS_VideoCombine: { images: 3 } } },
  AddSubtitlesToVideo: { "0": { VHS_VideoCombine: { images: 2 } } },
  AlignYourStepsScheduler: { "0": { SamplerCustom: { sigmas: 2 } } },
  AnimaLLLiteApply: {
    "0": { ComfySwitchNode: { on_false: 3 }, KSampler: { model: 2 }, LoraLoaderModelOnly: { model: 3 } }
  },
  "Any Switch (rgthree)": {
    "0": { "Image Resize (rgthree)": { image: 2 }, SamplerCustomAdvanced: { sampler: 2 }, SaveImage: { images: 2 } }
  },
  AppendStringsToList: {
    "0": { AppendStringsToList: { string1: 2 }, CreateTrajectoryBasedOnKJNodes: { coordinates: 2 } }
  },
  ApplyPulid: { "0": { ApplyPulid: { model: 2 }, IPAdapterUnifiedLoader: { model: 2 }, KSampler: { model: 2 } } },
  ApplyTextureToMesh: { "0": { MeshSmoothNormals: { mesh: 2 } } },
  AspectRatioSimplifier: {
    "0": { LCBoundingBoxes: { image: 2 } },
    "2": { LCPipeEdit: { width: 2 } },
    "3": { LCPipeEdit: { height: 2 } },
    "4": { LCPipeEdit: { latent: 2 }, LCSpeedBoostKSampler: { latent_image: 2 } }
  },
  "Audio IPAdapter Transitions": {
    "0": { IPAdapterBatch: { image: 2 } },
    "1": { IPAdapterBatch: { weight: 2 } },
    "2": { IPAdapterBatch: { image: 2 } },
    "3": { IPAdapterBatch: { weight: 2 } },
    "4": { PreviewImage: { images: 2 } }
  },
  "Audio Peaks Detection": {
    "0": { "Audio IPAdapter Transitions": { peaks_weights: 2 } },
    "2": { ACN_SparseCtrlIndexMethodNode: { indexes: 2 } },
    "3": { "Repeat Image To Count": { count: 2 } },
    "4": { PreviewImage: { images: 2 } }
  },
  AudioAdjustVolume: { "0": { AudioMerge: { audio1: 2, audio2: 2 } } },
  AudioConcat: { "0": { CreateVideo: { audio: 2 } } },
  AudioEncoderEncode: { "0": { WanHuMoImageToVideo: { audio_encoder_output: 2 } } },
  AudioEncoderLoader: { "0": { AudioEncoderEncode: { audio_encoder: 4 }, SheetSage2AudioToABC: { audio_encoder: 2 } } },
  BakeAmbientOcclusion: { "0": { PreviewImage: { images: 2 } } },
  BakeNormalMapFromMesh: { "0": { PreviewImage: { images: 2 } } },
  BakeTextureFromVoxel: {
    "0": { PreviewImage: { images: 2 } },
    "1": { PreviewImage: { images: 2 } },
    "2": { PreviewImage: { images: 2 } }
  },
  BasicGuider: {
    "0": {
      LanPaint_SamplerCustomAdvanced: { guider: 2 },
      SamplerCustomAdvanced: { guider: 87 },
      TeaCacheHunyuanVideoSampler: { guider: 3 }
    }
  },
  BasicPipeToDetailerPipeSDXL: { "0": { FaceDetailerPipe: { detailer_pipe: 2 } } },
  BasicScheduler: {
    "0": {
      ExtendIntermediateSigmas: { sigmas: 2 },
      SamplerCustom: { sigmas: 18 },
      SamplerCustomAdvanced: { sigmas: 88 },
      SetFirstSigma: { sigmas: 5 },
      SplitSigmas: { sigmas: 11 },
      TeaCacheHunyuanVideoSampler: { sigmas: 3 }
    }
  },
  BatchImagesNode: {
    "0": {
      ByteDanceSeedreamNodeV3: { "model.images.image_0": 2 },
      CreateVideo: { images: 11 },
      GeminiImage2Node: { images: 11 },
      GeminiNodeV3: { "model.images.image_0": 2 },
      ImageFromBatch: { image: 3 },
      ImageToMask: { image: 2 },
      KlingOmniProImageToVideoNode: { reference_images: 2 },
      Rodin3D_Regular: { Images: 2 },
      TextGenerateV2: { "images.image0": 6 },
      TripoImageToModelNodeV2: { image: 2 },
      WanVaceToVideo: { control_video: 2 }
    }
  },
  BboxDetectorSEGS: { "0": { SAMDetectorCombined: { segs: 2 } } },
  BerniniConditioning: {
    "0": { SamplerCustom: { positive: 4 } },
    "1": { SamplerCustom: { negative: 4 } },
    "2": { SamplerCustom: { latent_image: 4 } }
  },
  BlockSparseAttention: { "0": { BasicGuider: { model: 6 }, BasicScheduler: { model: 4 }, KSampler: { model: 2 } } },
  BlockifyMask: { "0": { DrawMaskOnImage: { mask: 3 } } },
  BreezeTextToSpeech: { "0": { SaveAudioAdvanced: { audio: 2 } } },
  BreezeVoiceSelector: { "0": { BreezeTextToSpeech: { voice: 2 } } },
  BriaImageEditNode: { "0": { SaveImage: { images: 2 } } },
  BriaRemoveVideoBackground: { "0": { SaveVideo: { video: 2 } } },
  BrushNet: { "0": { KSampler: { model: 2 } }, "1": { KSampler: { positive: 2 } }, "2": { KSampler: { negative: 2 } } },
  BrushNetLoader: { "0": { BrushNet: { brushnet: 2 } } },
  BuildJsonPromptIdeogram: { "0": { PreviewAny: { source: 6 } } },
  ByteDance2DraftToFinalVideoNode: { "0": { SaveVideo: { video: 3 } } },
  ByteDance2FirstLastFrameNode: { "0": { GetVideoComponents: { video: 2 }, SaveVideo: { video: 10 } } },
  ByteDance2ReferenceNodeV2: { "0": { SaveVideo: { video: 15 } } },
  ByteDance2TextToVideoNode: { "0": { SaveVideo: { video: 7 } } },
  ByteDanceSeedAudio: { "0": { SaveAudioAdvanced: { audio: 3 } } },
  ByteDanceSeedAudio15: { "0": { SaveAudioAdvanced: { audio: 2 } }, "1": { SaveText: { text: 2 } } },
  ByteDanceSeedreamNodeV3: { "0": { SaveImage: { images: 9 }, SaveImageAdvanced: { images: 5 } } },
  CFGGuider: { "0": { SamplerCustomAdvanced: { guider: 69 } } },
  CFGNorm: {
    "0": {
      ComfySwitchNode: { on_false: 5 },
      KSampler: { model: 23 },
      LoraLoaderModelOnly: { model: 7 },
      ModelSamplingAuraFlow: { model: 2 },
      SamplerCustom: { model: 2 }
    }
  },
  CFGOverride: { "0": { DualModelGuider: { model: 4 }, RescaleCFG: { model: 2 } } },
  CFGZeroStar: { "0": { KSampler: { model: 2 } } },
  CLIPLoader: {
    "0": {
      CLIPTextEncode: { clip: 189 },
      ClipProjApply: { clip: 2 },
      CogVideoTextEncode: { clip: 2 },
      Krea2EditGroundedEncode: { clip: 2 },
      LoraLoader: { clip: 10 },
      MiniMaxH3ImageConditioning: { clip: 7 },
      MiniMaxH3ImageToVideo: { clip: 26 },
      MiniMaxH3ReferenceToVideo: { clip: 22 },
      MiniMaxMusic3TextEncode: { clip: 2 },
      PH3ImageConditioning: { clip: 3 },
      "Power Lora Loader (rgthree)": { clip: 3 },
      T5TokenizerOptions: { clip: 3 },
      TextEncodeBooguEdit: { clip: 3 },
      TextEncodeFibo2: { clip: 3 },
      TextEncodeKrea2OstrisEdit: { clip: 2 },
      TextEncodeMOSSImageEdit: { clip: 3 },
      TextEncodeMageFlowEdit: { clip: 4 },
      TextEncodeQwenImage21: { clip: 11 },
      TextEncodeQwenImageEdit: { clip: 6 },
      TextEncodeQwenImageEditPlus: { clip: 24 },
      TextGenerate: { clip: 6 },
      TextGenerateLTX2Prompt: { clip: 3 },
      TextGenerateV2: { clip: 37 },
      WeVisOneDetect: { clip: 2 }
    }
  },
  CLIPLoaderGGUF: { "0": { CLIPTextEncode: { clip: 6 }, TextEncodeQwenImageEditPlus: { clip: 2 } } },
  CLIPSetLastLayer: { "0": { CLIPTextEncode: { clip: 7 } } },
  CLIPTextEncode: {
    "0": {
      ACN_AdvancedControlNetApply: { negative: 2, positive: 2 },
      "Anything Everywhere?": { CONDITIONING: 2 },
      BasicGuider: { conditioning: 8 },
      BerniniConditioning: { negative: 5, positive: 5 },
      BrushNet: { negative: 2, positive: 2 },
      CFGGuider: { negative: 18, positive: 18 },
      ComfySwitchNode: { on_false: 3 },
      ConditioningCombine: { conditioning_2: 2 },
      "ConditioningCombineMultiple+": { conditioning_3: 2 },
      ConditioningConcat: { conditioning_from: 3, conditioning_to: 2 },
      ConditioningSetTimestepRange: { conditioning: 2 },
      ConditioningZeroOut: { conditioning: 79 },
      ControlNetApply: { conditioning: 2 },
      ControlNetApplyAdvanced: { negative: 18, positive: 22 },
      ControlNetInpaintingAliMamaApply: { negative: 3, positive: 3 },
      DualCFGGuider: { negative: 4 },
      DualModelGuider: { positive: 4 },
      FluxGuidance: { conditioning: 40 },
      HiDreamO1ReferenceImages: { negative: 5, positive: 5 },
      HunyuanVideo15ImageToVideo: { negative: 4, positive: 4 },
      HunyuanVideo15SuperResolution: { negative: 2, positive: 2 },
      ICLightConditioning: { negative: 2, positive: 2 },
      InpaintModelConditioning: { negative: 7, positive: 3 },
      InstructPixToPixConditioning: { negative: 6, positive: 3 },
      KSampler: { negative: 149, positive: 165 },
      "KSampler (Efficient)": { negative: 2 },
      KSamplerAdvanced: { negative: 16, positive: 16 },
      Kandinsky5ImageToVideo: { negative: 2, positive: 2 },
      LTX2_NAG: { nag_cond_audio: 3, nag_cond_video: 3 },
      LTXVConditioning: { negative: 35, positive: 37 },
      "Prompts Everywhere": { CONDITIONING: 3 },
      ReferenceLatent: { conditioning: 29 },
      ReferenceMultiLatent: { positive: 4 },
      SAM3_Detect: { conditioning: 6 },
      SAM3_VideoTrack: { conditioning: 6 },
      SamplerCustom: { negative: 11, positive: 12 },
      ToBasicPipe: { negative: 7, positive: 4 },
      UltimateSDUpscale: { negative: 5, positive: 5 },
      Wan22FunControlToVideo: { negative: 3, positive: 3 },
      WanAnimate2ToVideo: { negative: 2, positive: 2, positive_pose: 2 },
      WanCameraImageToVideo: { negative: 4, positive: 4 },
      WanFirstLastFrameToVideo: { negative: 8, positive: 7 },
      WanFunControlToVideo: { negative: 2, positive: 2 },
      WanFunInpaintToVideo: { negative: 4, positive: 4 },
      WanHuMoImageToVideo: { negative: 2, positive: 2 },
      WanImageToVideo: { negative: 16, positive: 15 },
      WanImageToVideoSVIPro: { negative: 2 },
      WanMoveTrackToVideo: { negative: 2, positive: 2 },
      WanSCAILToVideo: { negative: 3, positive: 3 },
      WanTrackToVideo: { negative: 2, positive: 2 },
      WanVaceToVideo: { negative: 9, positive: 9 },
      WanVideoTextEmbedBridge: { negative: 3, positive: 3 }
    }
  },
  CLIPTextEncodeFlux: {
    "0": {
      BasicGuider: { conditioning: 2 },
      ConditioningZeroOut: { conditioning: 3 },
      InpaintModelConditioning: { positive: 2 },
      KSampler: { positive: 2 }
    }
  },
  CLIPTextEncodeSDXL: {
    "0": { KSampler: { negative: 5, positive: 4 }, KSamplerAdvanced: { negative: 5, positive: 4 } }
  },
  CLIPTextEncodeSDXLRefiner: { "0": { KSamplerAdvanced: { negative: 3, positive: 3 } } },
  CLIPVisionEncode: {
    "0": {
      Hunyuan3Dv2Conditioning: { clip_vision_output: 3 },
      Hunyuan3Dv2ConditioningMultiView: { back: 2, front: 2, left: 2, right: 2 },
      HunyuanVideo15ImageToVideo: { clip_vision_output: 4 },
      StyleModelApply: { clip_vision_output: 5 },
      USOStyleReference: { clip_vision_output: 3 },
      WanAnimate2ToVideo: { clip_vision_output: 2, clip_vision_output_pose: 2 },
      WanCameraImageToVideo: { clip_vision_output: 3 },
      WanFirstLastFrameToVideo: { clip_vision_end_image: 2, clip_vision_start_image: 2 },
      WanFunControlToVideo: { clip_vision_output: 2 },
      WanFunInpaintToVideo: { clip_vision_output: 2 },
      WanImageToVideo: { clip_vision_output: 8 },
      WanMoveTrackToVideo: { clip_vision_output: 2 },
      WanSCAILToVideo: { clip_vision_output: 3 },
      WanTrackToVideo: { clip_vision_output: 2 }
    }
  },
  CLIPVisionLoader: {
    "0": {
      CLIPVisionEncode: { clip_vision: 35 },
      IPAdapterAdvanced: { clip_vision: 4 },
      IPAdapterApply: { clip_vision: 2 },
      IPAdapterEncoder: { clip_vision: 2 },
      IPAdapterFaceID: { clip_vision: 2 },
      IPAdapterTiled: { clip_vision: 2 },
      TripoSplatConditioning: { clip_vision: 2 },
      WanVideoClipVisionEncode: { clip_vision: 3 }
    }
  },
  CameraCombineFromChaoJie: { "0": { CameraTrajectoryFromChaoJie: { camera_pose: 2 } } },
  CameraPoseVisualizer: { "0": { PreviewImage: { images: 2 } } },
  Canny: {
    "0": {
      ControlNetApplyAdvanced: { image: 4 },
      GetImageSize: { image: 3 },
      InstructPixToPixConditioning: { pixels: 2 },
      PreviewImage: { images: 15 },
      QwenImageDiffsynthControlnet: { image: 4 },
      Wan22FunControlToVideo: { control_video: 2 }
    }
  },
  CannyEdgePreprocessor: { "0": { ControlNetApply: { image: 2 } } },
  CheckpointLoaderSimple: {
    "0": {
      ADE_UseEvolvedSampling: { model: 2 },
      "Anything Everywhere3": { MODEL: 4 },
      ApplyPulid: { model: 2 },
      BasicScheduler: { model: 5 },
      BrushNet: { model: 2 },
      CFGGuider: { model: 4 },
      ComfySwitchNode: { on_false: 2 },
      DifferentialDiffusion: { model: 2 },
      IPAdapterAdvanced: { model: 2 },
      IPAdapterApply: { model: 2 },
      IPAdapterUnifiedLoader: { model: 6 },
      IPAdapterUnifiedLoaderFaceID: { model: 3 },
      KSampler: { model: 82 },
      KSamplerAdvanced: { model: 12 },
      LTX2SamplingPreviewOverride: { model: 2 },
      LoraLoader: { model: 15 },
      LoraLoaderModelOnly: { model: 32 },
      ModelNoiseScale: { model: 2 },
      ModelSamplingAuraFlow: { model: 3 },
      ModelSamplingSD3: { model: 9 },
      OmostDenseDiffusionLayoutNode: { model: 2 },
      "Power Lora Loader (rgthree)": { model: 4 },
      SAM3_Detect: { model: 5 },
      SAM3_VideoTrack: { model: 7 },
      SDPoseKeypointExtractor: { model: 6 },
      SDTurboScheduler: { model: 2 },
      SamplerCustom: { model: 6 },
      TeaCache: { model: 2 },
      ToBasicPipe: { model: 3 },
      UltimateSDUpscale: { model: 4 }
    },
    "1": {
      "Anything Everywhere3": { CLIP: 4 },
      CLIPSetLastLayer: { clip: 7 },
      CLIPTextEncode: { clip: 121 },
      CLIPTextEncodeSDXL: { clip: 6 },
      CLIPTextEncodeSDXLRefiner: { clip: 4 },
      LoraLoader: { clip: 14 },
      OmostDenseDiffusionLayoutNode: { clip: 2 },
      OmostGreedyBagsTextEmbeddingNode: { clip: 2 },
      OmostLayoutCondNode: { clip: 2 },
      "Power Lora Loader (rgthree)": { clip: 3 },
      SenseNovaConditioning: { clip: 3 },
      SenseNovaInterleaveDecode: { clip: 3 },
      TextEncodeAceStepAudio: { clip: 5 },
      "TextEncodeAceStepAudio1.5": { clip: 2 },
      ToBasicPipe: { clip: 4 },
      YuE2GenerateABC: { clip: 2 },
      YuE2GenerateMusic: { clip: 3 }
    },
    "2": {
      "Anything Everywhere": { anything12: 3 },
      "Anything Everywhere3": { VAE: 4 },
      "Anything Everywhere?": { VAE: 2 },
      BrushNet: { vae: 2 },
      ControlNetApplyAdvanced: { vae: 9 },
      InpaintModelConditioning: { vae: 2 },
      LTXVAddGuide: { vae: 6 },
      LTXVImgToVideoInplace: { vae: 13 },
      LTXVLatentUpsampler: { vae: 14 },
      SDPoseKeypointExtractor: { vae: 6 },
      ToBasicPipe: { vae: 5 },
      UltimateSDUpscale: { vae: 5 },
      VAEDecode: { vae: 122 },
      VAEDecodeAudio: { vae: 14 },
      VAEDecodeTiled: { vae: 16 },
      VAEEncode: { vae: 24 },
      VAEEncodeAudio: { vae: 3 },
      VAEEncodeForInpaint: { vae: 3 }
    }
  },
  ClaudeNode: { "0": { PreviewAny: { source: 6 } } },
  ClownsharKSampler_Beta: { "0": { VAEDecode: { samples: 3 } } },
  CogVideoDecode: { "0": { VHS_VideoCombine: { images: 2 } } },
  CogVideoSampler: { "0": { CogVideoDecode: { samples: 2 } } },
  CogVideoTextEncode: {
    "0": { CogVideoSampler: { negative: 2, positive: 2 } },
    "1": { CogVideoTextEncode: { clip: 2 } }
  },
  ColorTransfer: { "0": { BatchImagesNode: { "images.image0": 2 } } },
  ComfyMathExpression: {
    "0": {
      ComfySwitchNode: { on_true: 2 },
      CreateVideo: { fps: 13 },
      LTXVConditioning: { frame_rate: 12 },
      PreviewAny: { source: 2 },
      "pi-Flow Scheduler": { max_raw_t: 2 }
    },
    "1": {
      ComfyMathExpression: { "values.a": 2 },
      EmptyFlux2LatentImage: { height: 3, width: 3 },
      EmptyHiDreamO1LatentImage: { height: 2, width: 2 },
      EmptyLTXVLatentVideo: { height: 7, length: 11, width: 7 },
      EmptyLatentImage: { height: 2, width: 2 },
      Ideogram4Scheduler: { height: 3, width: 3 },
      ImageFromBatch: { batch_index: 4, length: 3 },
      KSampler: { seed: 3 },
      LTXVEmptyLatentAudio: { frame_rate: 6, frames_number: 9 },
      MiniMaxH3ImageToVideo: { height: 2, length: 19, width: 2 },
      MiniMaxH3ReferenceToVideo: { length: 13 },
      ModelPreviewOverrideKJ: { preview_frames: 2 },
      ModelSamplingFlux: { height: 2, width: 2 },
      PreviewAny: { source: 7 },
      PrimitiveInt: { value: 2 },
      RepeatImageBatch: { amount: 2 },
      ResizeImageMaskNode: { "resize_type.height": 10, "resize_type.width": 10 },
      StartLoop: { "mode.num_iterations": 2 },
      StringFormat: { "values.a": 2 },
      WanImageToVideo: { length: 2 }
    },
    "2": { ComfySwitchNode: { switch: 12 } }
  },
  ComfyNumberConvert: { "0": { Ideogram4Scheduler: { mu: 3, std: 3 } }, "1": { Ideogram4Scheduler: { steps: 3 } } },
  ComfySwitchNode: {
    "0": {
      BasicGuider: { model: 11 },
      BasicScheduler: { model: 9, steps: 16 },
      BatchImagesNode: { "images.image0": 2 },
      CLIPTextEncode: { text: 15 },
      ComfySwitchNode: { on_false: 3, on_true: 5 },
      CreateList: { "inputs.input0": 3 },
      CreateVideo: { audio: 4, images: 4 },
      Flux2Scheduler: { steps: 4 },
      GetImageSize: { image: 3 },
      KSampler: { cfg: 25, latent_image: 4, model: 21, steps: 25 },
      KSamplerAdvanced: { cfg: 2, end_at_step: 2, start_at_step: 2, steps: 2 },
      LTXVConcatAVLatent: { audio_latent: 2 },
      MaskPreview: { mask: 2 },
      MiniMaxH3SigmaShift: { model: 2 },
      MinimaxHailuo03FirstLastFrameNode: { "model.prompt": 3 },
      MinimaxHailuo03TextToVideoNode: { "model.prompt": 2 },
      MoGeInference: { image: 3 },
      ModelSamplingAuraFlow: { model: 11 },
      ModelSamplingSD3: { model: 8 },
      PreviewAny: { source: 46 },
      PreviewImage: { images: 4 },
      SamplerCustom: { cfg: 4, latent_image: 2, model: 3, negative: 2, positive: 2 },
      SaveImage: { images: 3 },
      SaveText: { text: 6 },
      SaveVideo: { video: 8 },
      SenseNovaConditioning: { "task.samples": 3 },
      SplitSigmas: { step: 2 },
      TextEncodeMageFlowEdit: { height: 2, "images.image_0": 2, width: 2 },
      TripoSplatPreprocessImage: { mask: 2 },
      VAEDecode: { samples: 2 },
      VedaSparseAttention: { model: 2 },
      WanAnimate2Cache: { model: 2 }
    }
  },
  ConditioningCombine: { "0": { KSampler: { negative: 5, positive: 4 } } },
  "ConditioningCombineMultiple+": { "0": { KSampler: { negative: 2, positive: 2 } } },
  ConditioningConcat: { "0": { KSampler: { positive: 2 } } },
  ConditioningLoader: { "0": { BasicGuider: { conditioning: 3 } } },
  ConditioningSetTimestepRange: { "0": { ConditioningCombine: { conditioning_1: 3, conditioning_2: 3 } } },
  ConditioningZeroOut: {
    "0": {
      CFGGuider: { negative: 8 },
      ConditioningSetTimestepRange: { conditioning: 2 },
      ControlNetApplyAdvanced: { negative: 6 },
      DualModelGuider: { negative: 4 },
      InpaintModelConditioning: { negative: 3 },
      InstructPixToPixConditioning: { negative: 2 },
      KSampler: { negative: 65 },
      LTXVConditioning: { negative: 9 },
      ReferenceLatent: { conditioning: 9 },
      ReferenceMultiLatent: { negative: 2 },
      SamplerCustom: { negative: 4 }
    }
  },
  ContextWindowsManual: { "0": { ComfySwitchNode: { on_true: 2 } } },
  ControlNetApply: { "0": { KSampler: { positive: 4 } } },
  ControlNetApplyAdvanced: {
    "0": { ControlNetApplyAdvanced: { positive: 6 }, KSampler: { positive: 21 }, UltimateSDUpscale: { positive: 2 } },
    "1": { ControlNetApplyAdvanced: { negative: 6 }, KSampler: { negative: 21 }, UltimateSDUpscale: { negative: 2 } }
  },
  ControlNetInpaintingAliMamaApply: { "0": { KSampler: { positive: 3 } }, "1": { KSampler: { negative: 3 } } },
  ControlNetLoader: {
    "0": {
      ControlNetApply: { control_net: 4 },
      ControlNetApplyAdvanced: { control_net: 26 },
      ControlNetInpaintingAliMamaApply: { control_net: 6 },
      SetUnionControlNetType: { control_net: 6 }
    }
  },
  ControlNetLoaderAdvanced: { "0": { ACN_AdvancedControlNetApply: { control_net: 2 } } },
  CreateBoundingBoxes: {
    "2": {
      BuildJsonPromptIdeogram: { element: 6 },
      Flux3LayoutPrompt: { element: 6 },
      MOSSImageLayoutPrompt: { element: 4 }
    }
  },
  CreateCFGScheduleFloatList: {
    "0": { FantasyTalkingWav2VecEmbeds: { audio_cfg_scale: 2 }, WanVideoSampler: { cfg: 2 } }
  },
  CreateCameraInfo: { "0": { RenderSplat: { camera_info: 2 } } },
  CreateHookLora: { "0": { SetClipHooks: { hooks: 2 } } },
  CreateList: {
    "0": { EndLoop: { next_iteration_value: 5, output_value: 4 }, StartLoop: { initial_iteration_value: 4 } }
  },
  CreateScheduleFloatList: { "0": { WanVideoAddPusaNoise: { noise_multipliers: 2 } } },
  CreateShapeImageOnPath: { "0": { VHS_VideoCombine: { images: 3 } } },
  CreateShapeMask: { "0": { GrowMaskWithBlur: { mask: 2 } } },
  CreateTrajectoryBasedOnKJNodes: { "0": { ImageMaximumNode: { video_2: 2 }, VHS_VideoCombine: { images: 2 } } },
  CreateVideo: {
    "0": { ComfySwitchNode: { on_true: 2 }, GetVideoComponents: { video: 3 }, SaveVideo: { video: 151 } }
  },
  CustomCombo: {
    "0": { JsonExtractString: { key: 6 }, StringConcatenate: { string_b: 2 } },
    "1": { ComfyMathExpression: { "values.a": 3 }, RegexExtract: { string: 2 } }
  },
  DA3Inference: { "0": { DA3Render: { da3_geometry: 3 } } },
  DA3Render: { "0": { PreviewImage: { images: 3 } } },
  "DWD Decode": { "0": { CreateVideo: { images: 2 } } },
  DWPreprocessor: { "0": { PreviewImage: { images: 2 } } },
  DecimateMesh: { "0": { MeshSmoothNormals: { mesh: 2 } } },
  "Deep Bump (mtb)": { "0": { "Deep Bump (mtb)": { image: 2 }, SaveImage: { images: 2 } } },
  DeepSeekV3: { "0": { PreviewAny: { source: 3 } } },
  DepthAnythingV2Preprocessor: { "0": { ControlNetApplyAdvanced: { image: 4 }, PreviewImage: { images: 2 } } },
  DepthAnything_V2: { "0": { PreviewImage: { images: 2 } } },
  DetailerForEachDebugPipe: { "0": { PreviewImage: { images: 2 } } },
  DetailerForEachPipe: { "0": { PreviewImage: { images: 2 } } },
  DifferentialDiffusion: { "0": { KSampler: { model: 9 } } },
  DiffusionModelLoaderKJ: { "0": { TorchCompileModelWanVideoV2: { model: 2 } } },
  DiffusionModelSelector: { "0": { DiffusionModelLoaderKJ: { extra_state_dict: 2 } } },
  DisableNoise: { "0": { SamplerCustomAdvanced: { noise: 16 } } },
  DownloadAndLoadCogVideoModel: { "1": { CogVideoDecode: { vae: 2 } } },
  DownloadAndLoadDepthAnythingV2Model: { "0": { DepthAnything_V2: { da_model: 4 } } },
  DownloadAndLoadDepthAnythingV3Model: { "0": { DepthAnything_V3: { da3_model: 2 } } },
  DownloadAndLoadFlorence2Model: { "0": { Florence2Run: { florence2_model: 7 } } },
  DownloadAndLoadNLFModel: { "0": { NLFPredict: { model: 3 } } },
  DownloadAndLoadSAM2Model: { "0": { Sam2Segmentation: { sam2_model: 6 } } },
  DownloadAndLoadWav2VecModel: {
    "0": { FantasyTalkingWav2VecEmbeds: { wav2vec_model: 2 }, MultiTalkWav2VecEmbeds: { wav2vec_model: 2 } }
  },
  DrawBBoxes: { "0": { ImageBlend: { image1: 2 }, PreviewImage: { images: 2 } } },
  DrawGaussianNoiseOnImage: { "0": { WanVideoEncode: { image: 2 } } },
  DrawMaskOnImage: { "0": { VHS_VideoCombine: { images: 4 }, WanVideoEncode: { image: 2 } } },
  DrawNLFPoses: { "0": { VHS_VideoCombine: { images: 2 } } },
  DrawViTPose: { "0": { ImageConcatMulti: { image_3: 2 }, VHS_VideoCombine: { images: 4 } } },
  DualCFGGuider: { "0": { SamplerCustomAdvanced: { guider: 4 } } },
  DualCLIPLoader: {
    "0": {
      CLIPTextEncode: { clip: 54 },
      CLIPTextEncodeFlux: { clip: 8 },
      LTXDirector: { clip: 3 },
      "TextEncodeAceStepAudio1.5": { clip: 7 },
      ToBasicPipe: { clip: 2 }
    }
  },
  DualCLIPLoaderGGUF: { "0": { CLIPTextEncode: { clip: 5 }, CLIPTextEncodeFlux: { clip: 2 } } },
  DualModelGuider: { "0": { SamplerCustomAdvanced: { guider: 3 } } },
  ELLALoader: { "0": { SetEllaTimesteps: { ella: 2 } } },
  EasyCache: { "0": { BasicScheduler: { model: 2 }, CFGGuider: { model: 2 }, ModelSamplingSD3: { model: 2 } } },
  "Eff. Loader SDXL": {
    "0": { "KSampler SDXL (Eff.)": { sdxl_tuple: 2 } },
    "1": { "KSampler SDXL (Eff.)": { latent_image: 2 } },
    "2": { "KSampler SDXL (Eff.)": { optional_vae: 2 } }
  },
  "Efficient Loader": {
    "0": { "KSampler (Efficient)": { model: 3 }, "KSampler Adv. (Efficient)": { model: 2 } },
    "1": { "KSampler (Efficient)": { positive: 3 }, "KSampler Adv. (Efficient)": { positive: 2 } },
    "2": { "KSampler (Efficient)": { negative: 3 }, "KSampler Adv. (Efficient)": { negative: 2 } },
    "3": { "KSampler (Efficient)": { latent_image: 2 }, "KSampler Adv. (Efficient)": { latent_image: 2 } },
    "4": { "KSampler (Efficient)": { optional_vae: 3 }, "KSampler Adv. (Efficient)": { optional_vae: 2 } }
  },
  ElevenLabsTextToDialogue: { "0": { SaveAudioAdvanced: { audio: 2 } } },
  ElevenLabsTextToSpeech: { "0": { SaveAudioAdvanced: { audio: 3 } } },
  ElevenLabsVoiceSelector: {
    "0": { ElevenLabsTextToDialogue: { "inputs.voice0": 2 }, ElevenLabsTextToSpeech: { voice: 3 } }
  },
  "EmptyAceStep1.5LatentAudio": { "0": { KSampler: { latent_image: 8 } } },
  EmptyAceStepLatentAudio: { "0": { KSampler: { latent_image: 4 } } },
  EmptyFlux2LatentImage: {
    "0": {
      KSampler: { latent_image: 17 },
      SamplerCustom: { latent_image: 2 },
      SamplerCustomAdvanced: { latent_image: 23 }
    }
  },
  EmptyHiDreamO1LatentImage: { "0": { ComfySwitchNode: { on_false: 2, on_true: 2 }, KSampler: { latent_image: 3 } } },
  EmptyHunyuanLatentVideo: {
    "0": {
      KSampler: { latent_image: 7 },
      KSamplerAdvanced: { latent_image: 4 },
      SamplerCustomAdvanced: { latent_image: 6 },
      TeaCacheHunyuanVideoSampler: { latent_image: 2 }
    }
  },
  EmptyHunyuanVideo15Latent: { "0": { SamplerCustomAdvanced: { latent_image: 2 } } },
  EmptyImage: {
    "0": {
      ImageCompositeMasked: { destination: 6, source: 5 },
      ImageConcatMulti: { image_2: 2 },
      ImageScaleBy: { image: 6 },
      ImageToMask: { image: 6 },
      PreviewImage: { images: 2 },
      VAEEncode: { pixels: 2 }
    }
  },
  EmptyLTXVLatentVideo: {
    "0": {
      LTXAddVideoICLoRAGuide: { latent: 2 },
      LTXVAddGuide: { latent: 4 },
      LTXVConcatAVLatent: { video_latent: 4 },
      LTXVImgToVideoConditionOnly: { latent: 2 },
      LTXVImgToVideoInplace: { latent: 17 },
      LTXVScheduler: { latent: 3 },
      PromptRelayEncode: { latent: 2 },
      SamplerCustom: { latent_image: 4 }
    }
  },
  EmptyLatentAudio: { "0": { KSampler: { latent_image: 4 } } },
  EmptyLatentHunyuan3Dv2: { "0": { KSampler: { latent_image: 5 } } },
  EmptyLatentImage: {
    "0": {
      ACN_SparseCtrlRGBPreprocessor: { latent_size: 2 },
      CogVideoSampler: { samples: 2 },
      ComfySwitchNode: { on_true: 3 },
      KSampler: { latent_image: 106 },
      KSamplerAdvanced: { latent_image: 13 },
      SamplerCustom: { latent_image: 13 },
      SamplerCustomAdvanced: { latent_image: 19 }
    }
  },
  EmptyLatentImageFromPresetsSDXL: { "0": { KSampler: { latent_image: 2 } } },
  EmptyMiniMaxH3LatentAV: { "0": { SamplerCustomAdvanced: { latent_image: 4 } } },
  EmptyMiniMaxMusic3LatentAudio: { "0": { KSampler: { latent_image: 2 } } },
  EmptyQwenImageLayeredLatentImage: { "0": { KSampler: { latent_image: 3 } } },
  EmptySD3LatentImage: {
    "0": {
      KSampler: { latent_image: 70 },
      SamplerCustom: { latent_image: 2 },
      SamplerCustomAdvanced: { latent_image: 15 }
    }
  },
  EmptyTrellis2LatentStructure: { "0": { KSampler: { latent_image: 2 } } },
  EmptyYuE2LatentAudio: { "0": { KSampler: { latent_image: 3 } } },
  EndLoop: { "0": { GetItemFromList: { list: 4 } } },
  FaceDetailerPipe: {
    "0": { FaceDetailerPipe: { image: 2 } },
    "1": { PreviewImage: { images: 2 } },
    "2": { PreviewImage: { images: 2 } }
  },
  FantasyPortraitFaceDetector: {
    "0": { WanVideoAddFantasyPortrait: { portrait_embeds: 2 } },
    "2": { LandmarksToImage: { landmarks: 2 } }
  },
  FantasyPortraitModelLoader: {
    "0": { FantasyPortraitFaceDetector: { portrait_model: 2 }, WanVideoModelLoader: { fantasyportrait_model: 2 } }
  },
  FantasyTalkingModelLoader: {
    "0": { FantasyTalkingWav2VecEmbeds: { fantasytalking_model: 2 }, WanVideoModelLoader: { fantasytalking_model: 2 } }
  },
  FantasyTalkingWav2VecEmbeds: { "0": { WanVideoSampler: { fantasytalking_embeds: 2 } } },
  FishAudioInstantVoiceClone: { "0": { FishAudioTextToSpeech: { "model.voices.voice0": 2 } } },
  FishAudioSpeechToText: { "0": { SaveText: { text: 2 } }, "2": { SaveText: { text: 2 } } },
  FishAudioTextToSpeech: { "0": { SaveAudioAdvanced: { audio: 5 } } },
  FishAudioVoiceSelector: { "0": { FishAudioTextToSpeech: { "model.voices.voice0": 5 } } },
  FloatConstant: {
    "0": {
      CreateVideo: { fps: 2 },
      LTXVConditioning: { frame_rate: 2 },
      VHS_VideoCombine: { frame_rate: 4 },
      WanVideoSampler: { cfg: 2 }
    }
  },
  Florence2ModelLoader: { "0": { Florence2Run: { florence2_model: 4 } } },
  Florence2Run: {
    "0": { PreviewImage: { images: 2 }, VHS_VideoCombine: { images: 2 } },
    "2": { "ShowText|pysssss": { text: 2 } },
    "3": { Florence2toCoordinates: { data: 2 } }
  },
  Florence2toCoordinates: { "1": { Sam2Segmentation: { bboxes: 2 } } },
  Flux2ImageNode: { "0": { SaveImage: { images: 2 } } },
  Flux2Scheduler: { "0": { SamplerCustomAdvanced: { sigmas: 19 } } },
  Flux31ImageNode: { "0": { SaveImageAdvanced: { images: 3 } } },
  Flux3ImageNode: { "0": { SaveImageAdvanced: { images: 3 } } },
  Flux3LayoutPrompt: { "0": { PreviewAny: { source: 6 } } },
  FluxGuidance: {
    "0": {
      BasicGuider: { conditioning: 17 },
      ConditioningZeroOut: { conditioning: 2 },
      InpaintModelConditioning: { positive: 6 },
      InstructPixToPixConditioning: { positive: 4 },
      KSampler: { positive: 15 },
      ReferenceLatent: { conditioning: 7 },
      StyleModelApply: { conditioning: 3 }
    }
  },
  FluxKontextImageScale: {
    "0": { PreviewImage: { images: 6 }, TextEncodeQwenImageEditPlus: { image1: 14 }, VAEEncode: { pixels: 24 } }
  },
  FluxKontextMultiReferenceLatentMethod: {
    "0": {
      CFGGuider: { positive: 2 },
      ConditioningZeroOut: { conditioning: 2 },
      KSampler: { negative: 13, positive: 12 }
    }
  },
  FluxKontextProImageNode: { "0": { SaveImage: { images: 3 } } },
  FrameInterpolationModelLoader: { "0": { FrameInterpolate: { interp_model: 4 } } },
  FramePackFindNearestBucket: { "0": { "ImageResize+": { width: 2 } }, "1": { "ImageResize+": { height: 2 } } },
  FromBasicPipe: {
    "0": { KSampler: { model: 2 } },
    "2": { VAEDecode: { vae: 2 } },
    "3": { KSampler: { positive: 2 } },
    "4": { KSampler: { negative: 2 } }
  },
  FromBasicPipe_v2: { "2": { CLIPTextEncode: { clip: 2 } }, "3": { VAEDecode: { vae: 2 } } },
  GGUFLoader: { "0": { LLM_local: { model: 2 } } },
  GeminiImage2Node: {
    "0": {
      BatchImagesNode: { "images.image0": 3 },
      ByteDance2FirstLastFrameNode: { first_frame: 3 },
      GeminiImage2Node: { images: 2 },
      SaveImage: { images: 24 },
      SaveImageAdvanced: { images: 2 }
    }
  },
  GeminiImageNode: { "0": { SaveImage: { images: 3 } } },
  GeminiNanoBanana2V2: { "0": { SaveImage: { images: 4 }, SaveImageAdvanced: { images: 4 } } },
  GeminiNanoBanana3: { "0": { SaveImage: { images: 3 } } },
  GeminiNodeV3: { "0": { PreviewAny: { source: 10 }, RegexExtract: { string: 3 } } },
  GeminiVideoOmniV2: { "0": { SaveVideo: { video: 13 } } },
  GeomPackLoadMesh: { "0": { GeomPackPreviewMeshDual: { mesh_1: 2 }, GeomPackUVUnwrap: { trimesh: 2 } } },
  GetICLoRAParameters: { "0": { LTXVAddGuide: { iclora_parameters: 3 } } },
  GetImageRangeFromBatch: {
    "0": {
      Florence2Run: { image: 2 },
      GetImageSizeAndCount: { image: 2 },
      ImageBatchMulti: { image_2: 3 },
      ImageCompositeMasked: { destination: 2, source: 2 },
      ImageConcatMulti: { image_1: 2, image_2: 2 },
      PreviewImage: { images: 2 },
      WanFirstLastFrameToVideo: { start_image: 2 },
      WanImageToVideo: { start_image: 2 },
      WanVideoAddOneToAllPoseEmbeds: { pose_images: 2 },
      WanVideoClipVisionEncode: { image_1: 3 },
      WanVideoEncode: { image: 2 },
      WanVideoVACEStartToEndFrame: { start_image: 2 }
    }
  },
  GetImageSize: {
    "0": {
      ComfyMathExpression: { "values.a": 13 },
      ComfySwitchNode: { on_true: 2 },
      EmptyFlux2LatentImage: { width: 15 },
      EmptyHiDreamO1LatentImage: { width: 2 },
      EmptyImage: { width: 4 },
      EmptyLTXVLatentVideo: { width: 15 },
      EmptyLatentImage: { width: 6 },
      EmptyQwenImageLayeredLatentImage: { width: 3 },
      EmptySD3LatentImage: { width: 6 },
      Flux2Scheduler: { width: 14 },
      ImageScale: { width: 2 },
      MiniMaxH3ImageConditioning: { width: 3 },
      MiniMaxH3ImageToVideo: { prompt: 2 },
      PrimitiveInt: { value: 2 },
      ResizeAndPadImage: { target_width: 8 },
      ResizeImageMaskNode: { "resize_type.width": 2 },
      SolidMask: { width: 2 },
      TextEncodeBooguEdit: { prompt: 2 },
      TopazImageEnhanceV2: { output_width: 4 },
      WanAnimate2ToVideo: { width: 2 },
      WanFirstLastFrameToVideo: { width: 2 },
      WanSCAILToVideo: { width: 2 },
      WanVaceToVideo: { width: 2 }
    },
    "1": {
      ComfyMathExpression: { "values.a": 9 },
      ComfySwitchNode: { on_true: 2 },
      EmptyFlux2LatentImage: { height: 15 },
      EmptyHiDreamO1LatentImage: { height: 2 },
      EmptyImage: { height: 4 },
      EmptyLTXVLatentVideo: { height: 15 },
      EmptyLatentImage: { height: 6, width: 2 },
      EmptyQwenImageLayeredLatentImage: { height: 3 },
      EmptySD3LatentImage: { height: 6 },
      Flux2Scheduler: { height: 14 },
      ImageScale: { height: 2 },
      MiniMaxH3ImageConditioning: { height: 3 },
      PrimitiveInt: { value: 3 },
      ResizeAndPadImage: { target_height: 8 },
      ResizeImageMaskNode: { "resize_type.height": 2 },
      SolidMask: { height: 2 },
      TopazImageEnhanceV2: { output_height: 4 },
      WanAnimate2ToVideo: { height: 2 },
      WanFirstLastFrameToVideo: { height: 2 },
      WanSCAILToVideo: { height: 2 },
      WanVaceToVideo: { height: 2 }
    },
    "2": {
      ComfyMathExpression: { "values.a": 4 },
      EmptyLTXVLatentVideo: { length: 5 },
      ImageFromBatch: { batch_index: 2 },
      LTXVEmptyLatentAudio: { frames_number: 5 },
      MiniMaxH3ReferenceToVideo: { length: 2 },
      PreviewAny: { source: 2 },
      WanSCAILToVideo: { length: 2 },
      WanVaceToVideo: { length: 2 }
    }
  },
  "GetImageSize+": {
    "0": {
      "ConsoleDebug+": { value: 2 },
      EmptyImage: { width: 2 },
      EmptyLatentImage: { width: 2 },
      "ImageResize+": { width: 2 },
      "SimpleMath+": { a: 2 }
    },
    "1": {
      "ConsoleDebug+": { value: 2 },
      EmptyImage: { height: 2 },
      EmptyLatentImage: { height: 2 },
      "ImageResize+": { height: 2 },
      "SimpleMath+": { a: 2 }
    }
  },
  GetImageSizeAndCount: {
    "0": {
      GetImageRangeFromBatch: { images: 3 },
      ImageCompositeMasked: { source: 3 },
      ImageConcatMulti: { image_1: 5 },
      ImageFromBatch: { image: 2 },
      ImageResizeKJ: { image: 3 },
      PoseAndFaceDetection: { images: 4 },
      Sam2Segmentation: { image: 3 },
      VAEEncode: { pixels: 2 },
      VHS_VideoCombine: { images: 4 },
      WanVideoAddOneToAllPoseEmbeds: { pose_images: 2 },
      WanVideoEncode: { image: 2 },
      WanVideoVACEEncode: { input_frames: 3 }
    },
    "1": {
      DrawViTPose: { width: 4 },
      EmptyImage: { width: 4 },
      ImageResizeKJv2: { width: 2 },
      PoseAndFaceDetection: { width: 4 },
      SolidMask: { width: 2 },
      WanVideoEmptyEmbeds: { width: 2 },
      WanVideoImageToVideoEncode: { width: 2 },
      WanVideoVACEEncode: { width: 4 }
    },
    "2": {
      DrawViTPose: { height: 4 },
      EmptyImage: { height: 4 },
      ImageResizeKJv2: { height: 2 },
      PoseAndFaceDetection: { height: 4 },
      SolidMask: { height: 2 },
      WanVideoEmptyEmbeds: { height: 2 },
      WanVideoImageToVideoEncode: { height: 2 },
      WanVideoVACEEncode: { height: 4 }
    },
    "3": {
      EmptyImage: { batch_size: 3 },
      WanVideoAddOneToAllExtendEmbeds: { frames_processed: 2 },
      WanVideoEmptyEmbeds: { num_frames: 2 },
      WanVideoImageToVideoEncode: { num_frames: 3 },
      WanVideoLongCatAvatarExtendEmbeds: { frames_processed: 2 },
      WanVideoVACEEncode: { num_frames: 3 }
    }
  },
  GetImagesFromBatchIndexed: { "0": { ImageUpscaleWithModel: { image: 2 }, PreviewImage: { images: 3 } } },
  GetItemFromList: {
    "0": {
      ComfySwitchNode: { on_false: 4 },
      SenseNovaConditioning: { conditioning: 3, negative: 3 },
      SenseNovaInterleaveDecode: { conditioning: 3, samples: 3 }
    }
  },
  GetLatentRangeFromBatch: { "0": { VAEDecodeTiled: { samples: 2 } } },
  GetLatentSizeAndCount: { "3": { CreateScheduleFloatList: { steps: 2 } } },
  GetMaskSizeAndCount: {
    "1": { CreateShapeImageOnPath: { frame_width: 2 } },
    "2": { CreateShapeImageOnPath: { frame_height: 2 } }
  },
  GetMeshInfo: { "0": { RemeshMesh: { mesh: 2 } } },
  GetVideoComponents: {
    "0": {
      BatchImagesNode: { "images.image0": 5 },
      BerniniConditioning: { source_video: 3 },
      Canny: { image: 4 },
      ComfySwitchNode: { on_false: 3 },
      CreateVideo: { images: 6 },
      GetImageSize: { image: 13 },
      ImageFromBatch: { image: 14 },
      ImageStitch: { image1: 2, image2: 2 },
      ImageUpscaleWithModel: { image: 2 },
      JoinImageWithAlpha: { image: 2 },
      MiniMaxH3ReferenceToVideo: { "ref_videos.ref_video_0": 2 },
      PreviewImage: { images: 2 },
      RelayVSRConditioning: { images: 3 },
      ResizeAndPadImage: { image: 2 },
      ResizeImageMaskNode: { input: 8 },
      SAM3_VideoTrack: { images: 3 },
      VSRDecode: { images: 3 }
    },
    "1": {
      AudioAdjustVolume: { audio: 2 },
      AudioConcat: { audio1: 2, audio2: 2 },
      CreateVideo: { audio: 30 },
      MiniMaxH3ReferenceToVideo: { "ref_video_audios.ref_video_audio_0": 2 }
    },
    "2": {
      ComfyMathExpression: { "values.a": 5 },
      CreateVideo: { fps: 39 },
      LTXVConditioning: { frame_rate: 2 },
      VHS_VideoCombine: { frame_rate: 2 }
    },
    "3": { CreateVideo: { bit_depth: 6 } },
    "4": { CreateVideo: { color_space: 3 } }
  },
  GrokImageEditNodeV2: { "0": { SaveImage: { images: 4 } } },
  GrokImageNode: { "0": { ImageCompare: { image_a: 2 }, "ImageRemoveAlpha+": { image: 2 }, SaveImage: { images: 5 } } },
  GrokVideoNode: { "0": { SaveVideo: { video: 4 } } },
  "GroundingDinoModelLoader (segment anything)": {
    "0": { "GroundingDinoSAMSegment (segment anything)": { grounding_dino_model: 6 } }
  },
  "GroundingDinoSAMSegment (segment anything)": {
    "0": { PreviewImage: { images: 3 } },
    "1": { InvertMask: { mask: 2 }, MaskToImage: { mask: 3 } }
  },
  GrowMask: { "0": { InvertMask: { mask: 3 }, MaskPreview: { mask: 2 }, MaskToImage: { mask: 2 } } },
  GrowMaskWithBlur: {
    "0": {
      BlockifyMask: { masks: 3 },
      ImageCompositeMasked: { mask: 3 },
      MaskToImage: { mask: 3 },
      SetLatentNoiseMask: { mask: 2 },
      WanVideoEncode: { mask: 2 }
    }
  },
  GuiderParameters: { "0": { GuiderParameters: { parameters: 2 }, MultimodalGuider: { parameters: 2 } } },
  H3AudioSmear: { "0": { VAEEncodeAudio: { audio: 2 } } },
  H3InjectSchedule: { "0": { SamplerCustomAdvanced: { sigmas: 2 } } },
  H3JerkOracle: { "0": { H3ManualHoldMap: { oracle_hold_map: 2 } } },
  H3TimeSmear: {
    "0": { VAEEncode: { pixels: 2 } },
    "1": { H3AudioRecover: { hold_map: 2 }, H3AudioSmear: { hold_map: 2 }, H3ExactRecover: { hold_map: 2 } }
  },
  H3V2VInit: { "0": { SamplerCustomAdvanced: { latent_image: 2 } } },
  HappyHorseImageToVideoApi: { "0": { SaveVideo: { video: 2 } } },
  HappyHorseReferenceVideoApi: { "0": { SaveVideo: { video: 2 } } },
  HappyHorseTextToVideoApi: { "0": { SaveVideo: { video: 2 } } },
  HappyWanReferenceToVideoApi: { "0": { SaveVideo: { video: 2 } } },
  HeyGenReferenceToVideoNode: { "0": { SaveVideo: { video: 2 } } },
  HeyGenVoiceCloneTextToSpeechNode: { "0": { SaveAudioAdvanced: { audio: 3 } } },
  HiDreamO1ReferenceImages: {
    "0": {
      ComfySwitchNode: { on_true: 2 },
      CreateList: { "inputs.input0": 3 },
      SenseNovaConditioning: { conditioning: 2 }
    },
    "1": { ComfySwitchNode: { on_true: 2 }, CreateList: { "inputs.input0": 3 }, SenseNovaConditioning: { negative: 2 } }
  },
  HuMoEmbeds: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  Hunyuan3Dv2Conditioning: { "0": { KSampler: { positive: 3 } }, "1": { KSampler: { negative: 3 } } },
  Hunyuan3Dv2ConditioningMultiView: { "1": { KSampler: { negative: 2 } } },
  HunyuanVideo15ImageToVideo: {
    "0": { CFGGuider: { positive: 4 } },
    "1": { CFGGuider: { negative: 4 } },
    "2": { SamplerCustomAdvanced: { latent_image: 4 } }
  },
  HunyuanVideo15LatentUpscaleWithModel: { "0": { HunyuanVideo15SuperResolution: { latent: 2 } } },
  HunyuanVideo15SuperResolution: {
    "0": { CFGGuider: { positive: 2 } },
    "1": { CFGGuider: { negative: 2 } },
    "2": { SamplerCustomAdvanced: { latent_image: 2 } }
  },
  HyperFlowSigmas: { "0": { SamplerCustomAdvanced: { sigmas: 2 } } },
  ICLightConditioning: { "0": { KSampler: { positive: 2 } }, "1": { KSampler: { negative: 2 } } },
  IF_LoadImagesS: { "0": { PreviewImage: { images: 2 } } },
  INPAINT_LoadInpaintModel: { "0": { INPAINT_InpaintWithModel: { inpaint_model: 2 } } },
  INTConstant: {
    "0": {
      ComfyMathExpression: { "values.a": 2 },
      CreateCFGScheduleFloatList: { steps: 2 },
      DepthAnythingV2Preprocessor: { resolution: 2 },
      EmptyImage: { height: 2, width: 2 },
      EmptyLTXVLatentVideo: { height: 2, width: 2 },
      GetImageRangeFromBatch: { num_frames: 2 },
      HuMoEmbeds: { height: 2, width: 2 },
      ImageBatchExtendWithOverlap: { overlap: 3 },
      ImageResizeKJ: { height_input: 2, width_input: 2 },
      ImageResizeKJv2: { height: 5, width: 5 },
      ImageScale: { height: 3, width: 3 },
      "MathExpression|pysssss": { a: 2 },
      MultiTalkWav2VecEmbeds: { num_frames: 2 },
      PrimitiveInt: { value: 2 },
      "RIFE VFI": { multiplier: 2 },
      SimpleCalculatorKJ: { a: 4, "variables.a": 2 },
      "SimpleMath+": { b: 3 },
      SolidMask: { height: 2, width: 2 },
      SomethingToString: { input: 2 },
      VHS_LoadVideo: { custom_height: 2, custom_width: 2, frame_load_cap: 2 },
      VHS_LoadVideoPath: { frame_load_cap: 2 },
      WanVideoAddOneToAllExtendEmbeds: { overlap: 2 },
      WanVideoAnimateEmbeds: { height: 2, width: 2 },
      WanVideoEmptyEmbeds: { height: 2, num_frames: 2, width: 2 },
      WanVideoImageToVideoEncode: { height: 2, num_frames: 2, width: 2 },
      WanVideoLongCatAvatarExtendEmbeds: { num_frames: 2, overlap: 2 },
      WanVideoSampler: { end_step: 2, start_step: 2, steps: 3 }
    }
  },
  IPAdapter: { "0": { KSampler: { model: 3 } } },
  IPAdapterAdvanced: { "0": { KSampler: { model: 7 } } },
  IPAdapterApply: { "0": { KSampler: { model: 2 } } },
  IPAdapterBatch: { "0": { IPAdapterBatch: { model: 2 } } },
  IPAdapterFaceID: { "0": { IPAdapterUnifiedLoader: { model: 2 } } },
  IPAdapterInsightFaceLoader: { "0": { IPAdapterFaceID: { insightface: 2 } } },
  IPAdapterModelLoader: {
    "0": { IPAdapterAdvanced: { ipadapter: 5 }, IPAdapterApply: { ipadapter: 2 }, IPAdapterTiled: { ipadapter: 2 } }
  },
  IPAdapterUnifiedLoader: {
    "0": { IPAdapter: { model: 5 }, IPAdapterAdvanced: { model: 6 }, IPAdapterBatch: { model: 3 } },
    "1": { IPAdapter: { ipadapter: 5 }, IPAdapterAdvanced: { ipadapter: 6 }, IPAdapterBatch: { ipadapter: 3 } }
  },
  IPAdapterUnifiedLoaderFaceID: { "0": { IPAdapterFaceID: { model: 3 } }, "1": { IPAdapterFaceID: { ipadapter: 3 } } },
  Ideogram46MagicPrompt: { "0": { ComfySwitchNode: { on_true: 2 } } },
  Ideogram4Scheduler: { "0": { SamplerCustomAdvanced: { sigmas: 6 } } },
  IdeogramEditApi: { "0": { SaveImageAdvanced: { images: 2 } } },
  IdeogramPreciseEditApi: { "0": { SaveImageAdvanced: { images: 2 } } },
  "Image Rembg (Remove Background)": { "0": { PreviewImage: { images: 2 } } },
  ImageBatch: {
    "0": {
      ImageBatch: { image1: 5, image2: 2 },
      ImageBatchRepeatInterleaving: { images: 2 },
      PreviewImage: { images: 2 }
    }
  },
  ImageBatchExtendWithOverlap: {
    "0": { GetImageSizeAndCount: { image: 2 }, ImageBatchExtendWithOverlap: { source_images: 2 } },
    "1": { WanVideoEncode: { image: 2 } },
    "2": { ImageBatchExtendWithOverlap: { source_images: 2 } }
  },
  ImageBatchMulti: {
    "0": {
      ImageResizeKJ: { image: 2 },
      PrepImageForClipVision: { image: 2 },
      PreviewImage: { images: 2 },
      VHS_VideoCombine: { images: 2 }
    }
  },
  ImageBatchPath: { "0": { AILab_ImagePreview: { image: 2 } } },
  ImageBatchRepeatInterleaving: { "0": { ImageBatch: { image2: 3 } } },
  ImageBlend: { "0": { SaveImage: { images: 2 } } },
  ImageBlur: { "0": { ImageConcatMulti: { image_1: 2 }, ImageToMask: { image: 3 }, WanVideoEncode: { image: 2 } } },
  "ImageCASharpening+": { "0": { PreviewImage: { images: 2 } } },
  ImageCompositeMasked: {
    "0": {
      ImageBatchMulti: { image_1: 2 },
      ImageCompositeMasked: { destination: 2, source: 2 },
      "ImageListToBatch+": { image: 2 },
      ImageUpscaleWithModel: { image: 2 },
      PreviewImage: { images: 10 },
      SaveImage: { images: 4 },
      VAEEncode: { pixels: 4 },
      VHS_VideoCombine: { images: 5 }
    }
  },
  ImageConcanate: { "0": { ImageConcanate: { image1: 2 }, VHS_VideoCombine: { images: 4 } } },
  ImageConcatMulti: {
    "0": {
      AddLabel: { image: 2 },
      ImageConcatMulti: { image_1: 2, image_2: 4, image_3: 2 },
      VHS_VideoCombine: { images: 11 }
    }
  },
  ImageCrop: { "0": { ImageScale: { image: 2 }, PreviewImage: { images: 2 } } },
  "ImageCrop+": { "0": { PreviewImage: { images: 2 } } },
  "ImageDesaturate+": { "0": { PreviewImage: { images: 2 } } },
  "ImageFlip+": { "0": { PreviewImage: { images: 2 } } },
  ImageFromBatch: {
    "0": {
      CLIPVisionEncode: { image: 3 },
      ColorTransfer: { image_ref: 2, image_target: 2 },
      CreateVideo: { images: 3 },
      GetImageSize: { image: 3 },
      ImageStitch: { image1: 3, image2: 2 },
      ImageUpscaleWithModel: { image: 2 },
      PreviewImage: { images: 9 },
      ResizeImageMaskNode: { input: 6 },
      SaveImage: { images: 2 }
    }
  },
  ImageInvert: {
    "0": { ControlNetApplyAdvanced: { image: 2 }, PreviewImage: { images: 8 }, VAEEncode: { pixels: 2 } }
  },
  "ImageListToBatch+": { "0": { PreviewImage: { images: 2 } } },
  ImageListToImageBatch: { "0": { GetImagesFromBatchIndexed: { images: 2 }, VHS_VideoCombine: { images: 3 } } },
  ImageMaximumNode: { "0": { VHS_VideoCombine: { images: 2 } } },
  ImageNoiseAugmentation: { "0": { VAEEncode: { pixels: 2 } } },
  ImageOnlyCheckpointLoader: {
    "0": { KSampler: { model: 2 }, ModelSamplingAuraFlow: { model: 5 } },
    "1": { CLIPVisionEncode: { clip_vision: 5 }, StableZero123_Conditioning: { clip_vision: 2 } },
    "2": { StableZero123_Conditioning: { vae: 2 }, VAEDecode: { vae: 3 }, VAEDecodeHunyuan3D: { vae: 5 } }
  },
  ImagePadForOutpaint: {
    "0": { InpaintModelConditioning: { pixels: 2 }, PreviewImage: { images: 3 } },
    "1": { InpaintModelConditioning: { mask: 2 }, MaskToImage: { mask: 3 } }
  },
  ImagePadForOutpaintMasked: { "1": { ImpactDilateMask: { mask: 2 } } },
  ImagePadKJ: {
    "0": { GetImageSizeAndCount: { image: 2 }, ImageBatch: { image1: 2 }, ImageResizeKJv2: { image: 2 } },
    "1": { WanVideoVACEEncode: { input_masks: 2 } }
  },
  "ImagePosterize+": { "0": { PreviewImage: { images: 2 } } },
  "ImageRandomTransform+": { "0": { ImageBatch: { image2: 2 } } },
  "ImageRemoveAlpha+": { "0": { ImageScaleToTotalPixels: { image: 2 } } },
  "ImageRemoveBackground+": { "1": { ImageCompositeMasked: { mask: 2 }, InvertMask: { mask: 2 } } },
  "ImageResize+": {
    "0": { CLIPVisionEncode: { image: 3 }, PreviewImage: { images: 4 }, VAEEncode: { pixels: 4 } },
    "1": { "SimpleMath+": { a: 2 } },
    "2": { "SimpleMath+": { b: 2 } }
  },
  ImageResizeKJ: {
    "0": {
      Florence2Run: { image: 2 },
      GetImageRangeFromBatch: { images: 3 },
      GetImageSizeAndCount: { image: 4 },
      ImageConcatMulti: { image_1: 2 },
      PreviewImage: { images: 2 },
      "Repeat Image To Count": { image: 2 },
      RepeatImageBatch: { image: 2 },
      VAEEncode: { pixels: 3 },
      WanVideoEncode: { image: 2 }
    },
    "1": { ImageResizeKJ: { width: 2 }, WanVideoEmptyEmbeds: { width: 2 } },
    "2": { ImageResizeKJ: { height: 2 }, WanVideoEmptyEmbeds: { height: 2 } }
  },
  ImageResizeKJv2: {
    "0": {
      AddLabel: { image: 2 },
      CLIPVisionEncode: { image: 2 },
      DrawGaussianNoiseOnImage: { image: 2 },
      DrawMaskOnImage: { image: 2 },
      GetImageRangeFromBatch: { images: 4 },
      GetImageSize: { image: 2 },
      GetImageSizeAndCount: { image: 3 },
      GetImagesFromBatchIndexed: { images: 2 },
      ImageBatch: { image1: 2, image2: 2 },
      ImageBatchExtendWithOverlap: { source_images: 2 },
      ImageBatchMulti: { image_1: 3 },
      ImageCompositeMasked: { destination: 2, source: 2 },
      ImageConcatMulti: { image_1: 4, image_2: 3 },
      ImagePadKJ: { image: 2 },
      "ImageRemoveBackground+": { image: 3 },
      ImageToMask: { image: 2 },
      NLFPredict: { images: 3 },
      PoseAndFaceDetection: { images: 2 },
      PoseDetectionOneToAllAnimation: { images: 2, ref_image: 2 },
      PoseDetectionVitPoseToDWPose: { images: 3 },
      PreviewImage: { images: 7 },
      RepeatImageBatch: { image: 3 },
      ResizeImageMaskNode: { input: 2 },
      ResizeImagesByLongerEdge: { images: 3 },
      Sam2Segmentation: { image: 2 },
      SplineEditor: { bg_image: 2 },
      VAEEncode: { pixels: 3 },
      VHS_VideoCombine: { images: 4 },
      WanImageToVideo: { start_image: 2 },
      WanVideoATITracksVisualize: { images: 2 },
      WanVideoAddSCAILReferenceEmbeds: { ref_image: 2 },
      WanVideoAnimateEmbeds: { ref_images: 2 },
      WanVideoClipVisionEncode: { image_1: 3, image_2: 2 },
      WanVideoEncode: { image: 3 },
      WanVideoImageToVideoEncode: { end_image: 2, start_image: 4 },
      WanVideoImageToVideoSkyreelsv3_audio: { start_image: 2 },
      WanVideoVACEEncode: { ref_images: 3 },
      WanVideoVACEStartToEndFrame: { control_images: 2, end_image: 2, start_image: 3 }
    },
    "1": { ImageResizeKJv2: { width: 3 }, WanVideoImageToVideoEncode: { width: 3 } },
    "2": { ImageResizeKJv2: { height: 3 }, WanVideoImageToVideoEncode: { height: 3 } }
  },
  ImageScale: {
    "0": {
      AIO_Preprocessor: { image: 2 },
      Canny: { image: 3 },
      DepthAnythingV2Preprocessor: { image: 3 },
      GetImageSize: { image: 3 },
      "Image Comparer (rgthree)": { image_a: 2 },
      "ImageCASharpening+": { image: 2 },
      ImageCompositeMasked: { source: 3 },
      ImageFromBatch: { image: 2 },
      ImageResizeKJv2: { image: 2 },
      ImageScale: { image: 2 },
      ImageToMask: { image: 3 },
      LineArtPreprocessor: { image: 3 },
      MiniMaxH3ImageToVideo: { first_frame: 2, last_frame: 2 },
      PreviewImage: { images: 7 },
      SaveImage: { images: 4 },
      VAEEncode: { pixels: 8 },
      VHS_VideoCombine: { images: 2 },
      WanImageToVideo: { start_image: 2 },
      "[Comfy3D] Unique3D MVDiffusion Model": { reference_image: 2 }
    }
  },
  ImageScaleBy: {
    "0": {
      GetImageSize: { image: 12 },
      "GetImageSize+": { image: 2 },
      GetImageSizeAndCount: { image: 2 },
      ImageCompositeMasked: { source: 2 },
      ImageToMask: { image: 2 },
      PreviewImage: { images: 5 },
      VAEEncode: { pixels: 17 }
    }
  },
  ImageScaleToMaxDimension: {
    "0": { Canny: { image: 2 }, GetImageSize: { image: 3 }, LTXVPreprocess: { image: 2 }, VAEEncode: { pixels: 7 } }
  },
  ImageScaleToTotalPixels: {
    "0": {
      Canny: { image: 4 },
      ComfySwitchNode: { on_true: 2 },
      GetImageSize: { image: 25 },
      ImageUpscaleWithModel: { image: 4 },
      PreviewImage: { images: 2 },
      TextEncodeQwenImageEdit: { image: 5 },
      TextEncodeQwenImageEditPlus: { image1: 4 },
      TextGenerateV2: { "images.image0": 2 },
      VAEEncode: { pixels: 26 }
    }
  },
  ImageStitch: {
    "0": {
      FluxKontextImageScale: { image: 6 },
      FluxKontextProImageNode: { input_image: 2 },
      GeminiNodeV3: { "model.images.image_0": 2 },
      GetImageSize: { image: 4 },
      ImageStitch: { image1: 4, image2: 2 },
      PreviewImage: { images: 4 },
      ResizeImageMaskNode: { input: 5 },
      SaveImage: { images: 2 }
    }
  },
  ImageToMask: {
    "0": {
      ComfySwitchNode: { on_false: 2 },
      GrowMaskWithBlur: { mask: 2 },
      ImageCompositeMasked: { mask: 4 },
      InvertMask: { mask: 4 },
      JoinImageWithAlpha: { alpha: 2 },
      MaskComposite: { destination: 2 },
      MaskPreview: { mask: 5 },
      "MaskPreview+": { mask: 2 },
      MaskToImage: { mask: 4 },
      MasksToMaskList: { masks: 2 },
      SetLatentNoiseMask: { mask: 4 },
      ThresholdMask: { mask: 5 },
      WanVaceToVideo: { control_masks: 4 },
      WanVideoAddTTMLatents: { mask: 2 },
      "[Comfy3D] ExplicitTarget Color Projection": { reference_masks: 2 },
      "[Comfy3D] ExplicitTarget Mesh Optimization": { normal_masks: 2 },
      "[Comfy3D] Fast Normal Maps To Mesh": { front_side_back_normal_masks: 2 },
      "[Comfy3D] FlexiCubes MVS": { reference_masks: 2 }
    }
  },
  ImageUpscaleWithModel: {
    "0": {
      ImageResizeKJv2: { image: 2 },
      ImageScale: { image: 8 },
      ImageScaleBy: { image: 10 },
      ImageUpscaleWithModel: { image: 4 },
      PreviewImage: { images: 3 },
      SaveImage: { images: 4 },
      VAEEncode: { pixels: 3 },
      VHS_VideoCombine: { images: 3 },
      "[Comfy3D] Get Masks From Normal Maps": { normal_maps: 2 },
      "[Comfy3D] Rotate Normal Maps Horizontally": { normal_maps: 2 }
    }
  },
  ImpactFloat: { "0": { UltimateSDUpscale: { upscale_by: 2 } } },
  ImpactSelectNthItemOfAnyList: { "0": { RepeatImageBatch: { image: 2 } } },
  ImpactSwitch: { "0": { CLIPTextEncode: { text: 2 }, PreviewAny: { source: 2 } } },
  "InjectLatentNoise+": { "0": { KSampler: { latent_image: 2 }, SamplerCustomAdvanced: { latent_image: 2 } } },
  InpaintCropImproved: {
    "0": { InpaintStitchImproved: { stitcher: 5 } },
    "1": { InpaintModelConditioning: { pixels: 3 }, VAEEncode: { pixels: 2 } },
    "2": { InpaintModelConditioning: { mask: 3 }, SetLatentNoiseMask: { mask: 2 } }
  },
  InpaintModelConditioning: {
    "0": { KSampler: { positive: 9 } },
    "1": { KSampler: { negative: 10 } },
    "2": { KSampler: { latent_image: 8 }, SamplerCustomAdvanced: { latent_image: 2 } }
  },
  InpaintPreprocessor: { "0": { PreviewImage: { images: 2 } } },
  InpaintStitchImproved: { "0": { PreviewImage: { images: 2 }, SaveImage: { images: 3 } } },
  InstructPixToPixConditioning: {
    "0": { DualCFGGuider: { cond1: 2 }, KSampler: { positive: 6 } },
    "1": { DualCFGGuider: { cond2: 2 }, KSampler: { negative: 6 } },
    "2": { KSampler: { latent_image: 5 }, SamplerCustomAdvanced: { latent_image: 2 } }
  },
  InvertMask: {
    "0": {
      ApplyPulid: { attn_mask: 2 },
      ComfySwitchNode: { on_false: 2 },
      DrawGaussianNoiseOnImage: { mask: 2 },
      DrawMaskOnImage: { mask: 2 },
      JoinImageWithAlpha: { alpha: 13 },
      MaskPreview: { mask: 2 },
      MaskToImage: { mask: 6 }
    }
  },
  JoinImageWithAlpha: {
    "0": {
      PreviewImage: { images: 8 },
      ResizeImageMaskNode: { input: 2 },
      SaveImage: { images: 6 },
      SaveImageAdvanced: { images: 2 },
      SeedVR2VideoUpscaler: { image: 2 }
    }
  },
  JsonExtractString: {
    "0": {
      ComfyNumberConvert: { value: 4 },
      ComfySwitchNode: { on_true: 5 },
      PreviewAny: { source: 3 },
      StringReplace: { replace: 2, string: 4 }
    }
  },
  KSampler: {
    "0": {
      ComfySwitchNode: { on_false: 2, on_true: 4 },
      KSampler: { latent_image: 4 },
      LTXVSeparateAVLatent: { av_latent: 2 },
      LatentCut: { samples: 2 },
      LatentUpscaleBy: { samples: 5 },
      ReplaceVideoLatentFrames: { destination: 2 },
      Trellis2TextureStage: { shape_latent: 2 },
      Trellis2UpsampleStage: { shape_latent: 2 },
      TrimVideoLatent: { samples: 9 },
      VAEDecode: { samples: 280 },
      VAEDecodeAudio: { samples: 22 },
      VAEDecodeAudioTiled: { samples: 2 },
      VAEDecodeHunyuan3D: { samples: 5 },
      VAEDecodeTiled: { samples: 5 },
      VAEDecodeTripoSplat: { samples: 2 },
      VSRDecode: { samples: 3 },
      VaeDecodeShapeTrellis: { samples: 2 },
      VaeDecodeStructureTrellis2: { samples: 2 },
      VaeDecodeTextureTrellis: { samples: 2 }
    }
  },
  "KSampler (Efficient)": { "5": { PreviewImage: { images: 3 }, SaveImage: { images: 2 } } },
  KSamplerAdvanced: { "0": { KSamplerAdvanced: { latent_image: 22 }, VAEDecode: { samples: 36 } } },
  KSamplerSelect: {
    "0": {
      "Any Switch (rgthree)": { any_01: 2, any_02: 3 },
      "Anything Everywhere?": { SAMPLER: 2 },
      DetailDaemonSamplerNode: { sampler: 3 },
      LyingSigmaSampler: { sampler: 2 },
      SamplerCustom: { sampler: 30 },
      SamplerCustomAdvanced: { sampler: 147 },
      TeaCacheHunyuanVideoSampler: { sampler: 3 }
    }
  },
  Kandinsky5ImageToVideo: {
    "0": { KSampler: { positive: 2 } },
    "1": { KSampler: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  Kling4ImageNode: { "0": { SaveImageAdvanced: { images: 2 } } },
  KlingFirstLastFrameNode: { "0": { SaveVideo: { video: 3 } } },
  KlingImageToVideoWithAudio: { "0": { SaveVideo: { video: 2 } } },
  KlingMotionControl: { "0": { SaveVideo: { video: 2 } } },
  KlingOmniProEditVideoNode: { "0": { SaveVideo: { video: 2 } } },
  KlingOmniProImageNode: { "0": { SaveImage: { images: 2 } } },
  KlingOmniProImageToVideoNode: { "0": { SaveVideo: { video: 3 } } },
  KlingOmniProTextToVideoNode: { "0": { SaveVideo: { video: 2 } } },
  KlingVideoNode: { "0": { SaveVideo: { video: 2 } } },
  Krea2EditGroundedEncode: { "0": { KSampler: { negative: 2, positive: 2 } } },
  Krea2ImageNode: { "0": { SaveImage: { images: 2 } } },
  Krea3ImageNode: { "0": { SaveImageAdvanced: { images: 2 } } },
  "LC Bypasser": { "0": { "LC Bypasser Panel": { hub: 2 } } },
  LCBoundingBoxes: { "0": { LCDynamicOverlay: { image_a: 2 } }, "2": { LCMOSSLayoutPrompt: { elements: 2 } } },
  LCControlPanel: { "0": { "LC Bypasser": { enable: 2 } }, "1": { LCInvertBoolean: { value: 2 } } },
  LCDynamicOverlay: { "0": { LCImageStitchMulti: { image_01: 2 } } },
  LCEasyFolder: { "0": { SaveImage: { filename_prefix: 3 } } },
  LCImageSplit: { "0": { LCTextOverlay: { image: 2 } } },
  LCImageStitchMulti: { "0": { SaveImage: { images: 2 } } },
  LCInvertBoolean: { "0": { AspectRatioSimplifier: { resolution_source: 2 } } },
  LCJoinStrings: { "0": { LCVisionPromptBatch: { base_prompt: 2 } } },
  LCLoraLoader: { "0": { LCSpeedBoostKSampler: { model: 2 } }, "1": { LCPromptToConditioningZero: { clip: 2 } } },
  LCMOSSLayoutPrompt: { "3": { LCShowText: { text: 2 } } },
  LCOptimizer: {
    "0": { LCLoraLoader: { model: 2 }, ModelSamplingAuraFlow: { model: 2 } },
    "1": { LCLoraLoader: { clip: 2 }, LCPipeEdit: { clip_1: 2 }, LCPromptToConditioningZero: { clip: 2 } },
    "2": { LCPipeEdit: { vae_1: 2 }, VAEDecode: { vae: 2 } }
  },
  LCPersonMask: { "1": { LCPreviewMask: { mask: 2 } } },
  LCPipeEdit: { "0": { LCPipeOut: { pipe: 2 } } },
  LCPositive: {
    "0": { LCJoinStrings: { string_1: 2 }, LCMOSSLayoutPrompt: { prompt: 2 }, LCPipeEdit: { positive_prompt: 2 } }
  },
  LCPromptToConditioningZero: {
    "0": { LCSpeedBoostKSampler: { positive: 2 } },
    "1": { LCSpeedBoostKSampler: { negative: 2 } }
  },
  LCSamplerConfigureSimple: {
    "0": { LCPipeEdit: { total_steps: 2 } },
    "1": { LCPipeEdit: { cfg_1: 2 } },
    "2": { LCPipeEdit: { denoise: 2 } },
    "3": { LCPipeEdit: { sampler_name: 2 } },
    "4": { LCPipeEdit: { scheduler: 2 } },
    "5": { LCPipeEdit: { detailer_steps: 2 } }
  },
  LCSeed: {
    "0": {
      LCPipeEdit: { seed: 2 },
      LCSpeedBoostKSampler: { seed: 2 },
      LCVisionCaption: { seed: 2 },
      LCVisionPromptBatch: { seed: 2 }
    }
  },
  LCShowText: { "0": { LCJoinStrings: { string_2: 2 } } },
  LCSpeedBoostKSampler: { "0": { VAEDecode: { samples: 2 } } },
  LCTextOverlay: { "0": { SaveImage: { images: 2 } } },
  LCTextRemove: { "0": { LCShowText: { text: 2 } } },
  LCVisionCaption: { "0": { "LC Bypasser": { "LC Vision Caption 📝": 2 }, LCTextRemove: { text: 2 } } },
  LCVisionFilter: { "0": { LCVisionCaption: { vision_model: 2 } } },
  LCVisionLoader: {
    "0": {
      LCVisionCaption: { vision_model: 2 },
      LCVisionFilter: { vision_model: 2 },
      LCVisionPromptBatch: { vision_model: 2 }
    }
  },
  LCVisionPromptBatch: {
    "0": { LCPromptToConditioningZero: { string: 2 }, LCVisionImageWithPrompt: { prompt: 2 } },
    "2": { LCShowText: { text: 2 } },
    "4": { LCShowText: { text: 2 } }
  },
  LLM_local: { "0": { clear_model: { any: 2 } } },
  LTX2SamplingPreviewOverride: { "0": { CFGGuider: { model: 2 }, LoraLoaderModelOnly: { model: 4 } } },
  LTXAVTextEncoderLoader: { "0": { CLIPTextEncode: { clip: 22 }, LoraLoader: { clip: 6 } } },
  LTXAddVideoICLoRAGuide: {
    "0": { CFGGuider: { positive: 3 }, LTXVCropGuides: { positive: 3 } },
    "1": { CFGGuider: { negative: 3 }, LTXVCropGuides: { negative: 3 } },
    "2": { LTXVConcatAVLatent: { video_latent: 4 } }
  },
  LTXDirector: {
    "0": { BasicScheduler: { model: 2 }, CFGGuider: { model: 2 } },
    "1": { ConditioningZeroOut: { conditioning: 2 }, LTXVConditioning: { positive: 3 } },
    "2": { LTXDirectorGuide: { latent: 2 } },
    "3": { LTXVConcatAVLatent: { audio_latent: 3 } },
    "4": { LTXDirectorGuide: { guide_data: 2 } },
    "5": { CreateVideo: { fps: 2 }, LTXVConditioning: { frame_rate: 2 } }
  },
  LTXDirectorGuide: {
    "0": { CFGGuider: { positive: 2 } },
    "1": { CFGGuider: { negative: 2 } },
    "2": { LTXVConcatAVLatent: { video_latent: 2 } }
  },
  LTXVAddGuide: {
    "0": {
      CFGGuider: { positive: 4 },
      KSampler: { positive: 3 },
      LTXVAddGuide: { positive: 3 },
      LTXVCropGuides: { positive: 9 }
    },
    "1": {
      CFGGuider: { negative: 4 },
      KSampler: { negative: 3 },
      LTXVAddGuide: { negative: 3 },
      LTXVCropGuides: { negative: 9 }
    },
    "2": { LTXVAddGuide: { latent: 3 }, LTXVConcatAVLatent: { video_latent: 8 } }
  },
  LTXVAudioVAEDecode: { "0": { CreateVideo: { audio: 30 }, VHS_VideoCombine: { audio: 3 } } },
  LTXVAudioVAEEncode: { "0": { SetLatentNoiseMask: { samples: 8 } } },
  LTXVAudioVAELoader: {
    "0": {
      LTXVAudioVAEDecode: { audio_vae: 21 },
      LTXVAudioVAEEncode: { audio_vae: 5 },
      LTXVEmptyLatentAudio: { audio_vae: 18 }
    }
  },
  LTXVAudioVideoMask: { "1": { LTXVConcatAVLatent: { audio_latent: 2 } } },
  LTXVConcatAVLatent: {
    "0": { KSampler: { latent_image: 2 }, LTXVScheduler: { latent: 10 }, SamplerCustomAdvanced: { latent_image: 34 } }
  },
  LTXVConditioning: {
    "0": {
      CFGGuider: { positive: 15 },
      LTXAddVideoICLoRAGuide: { positive: 3 },
      LTXDirectorGuide: { positive: 2 },
      LTXVAddGuide: { positive: 9 },
      LTXVCropGuides: { positive: 12 },
      LTXVDualCFGGuider: { positive: 4 },
      SamplerCustom: { positive: 5 }
    },
    "1": {
      CFGGuider: { negative: 16 },
      LTX2_NAG: { nag_cond_video: 2 },
      LTXAddVideoICLoRAGuide: { negative: 3 },
      LTXDirectorGuide: { negative: 2 },
      LTXVAddGuide: { negative: 9 },
      LTXVAddGuideMulti: { negative: 2 },
      LTXVCropGuides: { negative: 12 },
      LTXVDualCFGGuider: { negative: 4 },
      MultimodalGuider: { negative: 2 },
      SamplerCustom: { negative: 5 }
    }
  },
  LTXVCropGuides: {
    "0": { CFGGuider: { positive: 13 } },
    "1": { CFGGuider: { negative: 13 } },
    "2": { LTXVLatentUpsampler: { samples: 15 }, VAEDecode: { samples: 6 }, VAEDecodeTiled: { samples: 11 } }
  },
  LTXVDualCFGGuider: { "0": { SamplerCustomAdvanced: { guider: 5 } } },
  LTXVEmptyLatentAudio: { "0": { LTXVConcatAVLatent: { audio_latent: 29 } } },
  LTXVImgToVideoInplace: { "0": { LTXVAddGuide: { latent: 5 }, LTXVConcatAVLatent: { video_latent: 16 } } },
  LTXVLatentUpsampler: {
    "0": {
      LTXDirectorGuide: { latent: 2 },
      LTXVConcatAVLatent: { video_latent: 6 },
      LTXVImgToVideoInplace: { latent: 15 }
    }
  },
  LTXVPreprocess: {
    "0": { LTXVAddGuide: { image: 5 }, LTXVImgToVideoInplace: { image: 13 }, TextGenerateLTX2Prompt: { image: 2 } }
  },
  LTXVScheduler: { "0": { SamplerCustom: { sigmas: 5 }, SamplerCustomAdvanced: { sigmas: 9 } } },
  LTXVSeparateAVLatent: {
    "0": {
      LTXVConcatAVLatent: { video_latent: 2 },
      LTXVCropGuides: { latent: 29 },
      LTXVLatentUpsampler: { samples: 11 },
      MinimaxH3LatentUpscaler3D: { latent: 2 },
      VAEDecode: { samples: 12 },
      VAEDecodeTiled: { samples: 16 }
    },
    "1": {
      LTXVAudioVAEDecode: { samples: 34 },
      LTXVConcatAVLatent: { audio_latent: 30 },
      VAEDecodeAudio: { samples: 3 }
    }
  },
  LandmarksToImage: { "0": { VHS_VideoCombine: { images: 2 } } },
  LatentApplyOperationCFG: { "0": { KSampler: { model: 4 } } },
  LatentCut: { "0": { LatentCutToBatch: { samples: 2 } } },
  LatentCutToBatch: { "0": { VAEDecode: { samples: 4 } } },
  LatentOperationTonemapReinhard: { "0": { LatentApplyOperationCFG: { operation: 4 } } },
  LatentRotate: { "0": { KSampler: { latent_image: 2 } } },
  LatentUpscaleBy: { "0": { KSampler: { latent_image: 5 } } },
  LatentUpscaleModelLoader: {
    "0": { HunyuanVideo15LatentUpscaleWithModel: { model: 2 }, LTXVLatentUpsampler: { upscale_model: 27 } }
  },
  "LayerMask: LoadFlorence2Model": {
    "0": {
      "LayerMask: ObjectDetectorFL2": { florence2_model: 2 },
      "LayerUtility: Florence2Image2Prompt": { florence2_model: 2 }
    }
  },
  "LayerMask: ObjectDetectorFL2": { "0": { "LayerMask: SAM2Ultra": { bboxes: 2 } } },
  "LayerMask: PersonMaskUltra V2": {
    "0": { "LayerUtility: ImageBlend": { layer_image: 2 } },
    "1": { "MaskPreview+": { mask: 2 } }
  },
  "LayerMask: SAM2Ultra": { "0": { PreviewImage: { images: 2 } } },
  "LayerMask: SegmentAnythingUltra V2": {
    "0": { "LayerUtility: ImageBlend": { layer_image: 2 } },
    "1": { "MaskPreview+": { mask: 2 } }
  },
  "LayerStyle: DropShadow": { "0": { PreviewImage: { images: 2 } } },
  "LayerStyle: DropShadow V2": { "0": { PreviewImage: { images: 2 } } },
  "LayerUtility: ColorName": { "0": { "LayerUtility: SimpleTextImage": { text: 2 }, "ShowText|pysssss": { text: 2 } } },
  "LayerUtility: GetMainColors": {
    "0": { PreviewImage: { images: 2 } },
    "2": { "LayerUtility: ColorName": { color: 2 }, "LayerUtility: SimpleTextImage": { text_color: 2 } }
  },
  "LayerUtility: ImageBlend": {
    "0": { "LayerUtility: ImageBlend": { background_image: 2 }, PreviewImage: { images: 2 } }
  },
  "LayerUtility: ImageCombineAlpha": { "0": { PreviewImage: { images: 2 } } },
  "LayerUtility: ImageReel": { "0": { "LayerUtility: ImageReelComposit": { reel_1: 3 } } },
  "LayerUtility: ImageReelComposit": { "0": { PreviewImage: { images: 3 } } },
  "LayerUtility: LaMa": { "0": { PreviewImage: { images: 2 } } },
  "LayerUtility: SimpleTextImage": { "0": { "LayerStyle: DropShadow V2": { layer_image: 2 } } },
  LdmPipelineLoader: { "0": { DiffusersMVSchedulerLoader: { pipeline: 2 } } },
  LeapfusionHunyuanI2VPatcher: { "0": { ModelSamplingSD3: { model: 2 } } },
  "Load Whisper (mtb)": { "0": { "Audio To Text (mtb)": { pipeline: 2 } } },
  "Load image with metadata [Crystools]": { "3": { "Metadata extractor [Crystools]": { metadata_raw: 2 } } },
  Load3D: { "6": { TencentSmartTopologyNode: { model_3d: 2 } } },
  LoadAndApplyICLightUnet: { "0": { KSampler: { model: 2 } } },
  LoadAudio: {
    "0": {
      AILab_Qwen3ASR: { audio: 2 },
      "Audio To Text (mtb)": { audio: 2 },
      AudioCrop: { audio: 2 },
      AudioEncoderEncode: { audio: 3 },
      AudioSeparation: { audio: 2 },
      CreateVideo: { audio: 3 },
      ElevenLabsInstantVoiceClone: { "files.audio0": 6 },
      FishAudioInstantVoiceClone: { "files.audio0": 5 },
      FishAudioSpeechToText: { audio: 2 },
      HeyGenVoiceCloneTextToSpeechNode: { "model.audio": 3 },
      PreviewAudio: { audio: 2 },
      SET_AudioBatch: { audio1: 2, audio2: 2 },
      SET_AudioDownload: { audio_bypass: 2 },
      SET_AudioInfo: { audio: 2 },
      TrimAudio: { audio: 2 },
      TrimAudioDuration: { audio: 8 }
    }
  },
  LoadBackgroundRemovalModel: { "0": { RemoveBackground: { bg_removal_model: 7 } } },
  LoadDA3Model: { "0": { DA3Inference: { da3_model: 4 } } },
  LoadEXR: { "0": { PreviewImage: { images: 2 } } },
  LoadImage: {
    "0": {
      AILab_QwenVL: { image: 3 },
      AIO_Preprocessor: { image: 3 },
      ApplyPulid: { image: 2 },
      ApplyPulidFlux: { image: 2 },
      AspectRatioSimplifier: { image: 3 },
      BatchImagesNode: { "images.image0": 41 },
      BerniniConditioning: { "reference_images.reference_image_0": 2 },
      ByteDance2FirstLastFrameNode: { first_frame: 5, last_frame: 3 },
      ByteDance2ReferenceNodeV2: { "model.reference_images.image_0": 12 },
      ByteDanceCreateImageAsset: { image: 2 },
      ByteDanceSeedreamNodeV3: { "model.images.image_0": 7 },
      CLIPVisionEncode: { image: 27 },
      CameraAngle: { image: 2 },
      Canny: { image: 4 },
      CannyEdgePreprocessor: { image: 2 },
      ClaudeNode: { "images.image_0": 6 },
      ComfySwitchNode: { on_false: 8, on_true: 4 },
      ControlNetApplyAdvanced: { image: 5 },
      CreateBoundingBoxes: { background: 9 },
      DepthAnythingV2Preprocessor: { image: 3 },
      DrawBBoxes: { image: 2 },
      FaceDetailerPipe: { image: 2 },
      Florence2Run: { image: 4 },
      Flux2ImageNode: { "model.images.image_0": 2 },
      Flux31ImageNode: { "images.image_0": 2 },
      Flux3ImageNode: { "images.image_0": 2 },
      FluxKontextImageScale: { image: 17 },
      FramePackFindNearestBucket: { image: 3 },
      GeminiImage2Node: { images: 16 },
      GeminiNanoBanana2V2: { "model.images.image_0": 7 },
      GeminiNanoBanana3: { "images.image_0": 2 },
      GeminiNodeV3: { "model.images.image_0": 5 },
      GeminiVideoOmniV2: { "model.images.image_0": 5 },
      GetImageSize: { image: 18 },
      "GetImageSize+": { image: 4 },
      GetImageSizeAndCount: { image: 4 },
      GrokImageEditNodeV2: { "model.images.image_0": 4 },
      GrokVideoNode: { image: 3 },
      "GroundingDinoSAMSegment (segment anything)": { image: 3 },
      HappyHorseImageToVideoApi: { first_frame: 2 },
      HappyHorseReferenceVideoApi: { "model.reference_images.image0": 2 },
      HiDreamO1ReferenceImages: { "images.image_0": 2 },
      INPAINT_InpaintWithModel: { image: 2 },
      IPAdapter: { image: 5 },
      IPAdapterAdvanced: { image: 5 },
      IPAdapterTiled: { image: 2 },
      IdeogramEditApi: { "model.images.image_0": 2 },
      IdeogramPreciseEditApi: { "model.images.image_0": 2 },
      "Image Comparer (rgthree)": { image_a: 2, image_b: 7 },
      "Image Resize": { image: 2 },
      ImageBatch: { image1: 11, image2: 11 },
      ImageBatchMulti: { image_1: 2, image_2: 2, image_3: 2, image_4: 2 },
      ImageBlur: { image: 2 },
      "ImageCASharpening+": { image: 2 },
      ImageCompare: { image_a: 65, image_b: 4 },
      ImageCompositeMasked: { destination: 3 },
      ImageConcatMulti: { image_2: 2 },
      "ImageCrop+": { image: 2 },
      "ImageDesaturate+": { image: 2 },
      "ImageFlip+": { image: 3 },
      ImageFromBatch: { image: 3 },
      ImageGenResolutionFromImage: { image: 2 },
      ImageInvert: { image: 2 },
      ImagePadForOutpaint: { image: 8 },
      "ImagePosterize+": { image: 2 },
      "ImageRandomTransform+": { image: 2 },
      "ImageRemoveBackground+": { image: 2 },
      ImageResize: { pixels: 2 },
      "ImageResize+": { image: 11 },
      ImageResizeKJ: { image: 9 },
      ImageResizeKJv2: { image: 14 },
      ImageScale: { image: 23 },
      ImageScaleBy: { image: 12 },
      ImageScaleToMaxDimension: { image: 11 },
      ImageScaleToTotalPixels: { image: 43 },
      ImageStitch: { image1: 11, image2: 9 },
      ImageToMask: { image: 8 },
      ImageUpscaleWithModel: { image: 5 },
      InpaintCropImproved: { image: 2 },
      InpaintModelConditioning: { pixels: 4 },
      InpaintPreprocessor: { image: 2 },
      InspyrenetRembg: { image: 2 },
      JWImageResizeByLongerSide: { image: 2 },
      JoinImageWithAlpha: { image: 17 },
      KlingMotionControl: { reference_image: 2 },
      Krea2EditGroundedEncode: { image: 2 },
      "LC Bypasser": { "Load Image": 2 },
      LCImageSplit: { image_a: 2 },
      LCPersonMask: { image: 2 },
      LCVisionCaption: { reference_image_1: 2 },
      "LayerMask: ObjectDetectorFL2": { image: 2 },
      "LayerMask: PersonMaskUltra V2": { images: 2 },
      "LayerMask: RemBgUltra": { image: 2 },
      "LayerMask: SAM2Ultra": { image: 2 },
      "LayerMask: SegmentAnythingUltra V2": { image: 2 },
      "LayerStyle: DropShadow": { background_image: 2 },
      "LayerStyle: DropShadow V2": { background_image: 2 },
      "LayerUtility: GetImageSize": { image: 3 },
      "LayerUtility: GetMainColors": { image: 2 },
      "LayerUtility: ImageBlend": { background_image: 2 },
      "LayerUtility: SimpleTextImage": { size_as: 2 },
      LtxApi25ImageToVideo: { image: 2 },
      "MaskFromRGBCMYBW+": { image: 3 },
      MeshyImageToModelNode: { image: 3 },
      MiniMaxH3ImageConditioning: { "images.image_0": 2 },
      MiniMaxH3ImageToVideo: { first_frame: 10, last_frame: 4 },
      MiniMaxH3ReferenceToVideo: { "ref_images.ref_image_0": 20 },
      MinimaxHailuo03ContextIRNode: { "model.reference_images.image_0": 2 },
      MinimaxHailuo03FirstLastFrameNode: { first_frame: 4, last_frame: 2 },
      MinimaxHailuo03ReferenceNode: { "model.reference_images.image_0": 2 },
      MinimaxHailuo03RegenerateNode: { "model.reference_images.image_0": 2 },
      "Mute / Bypass Repeater (rgthree)": { "Load Image": 2 },
      NKDReferenceImage: { image: 2 },
      OpenAIChatNodeV2: { "model.images.image_0": 2 },
      OpenAIGPTImageNodeV2: { "model.images.image_0": 8 },
      OpenRouterImageNode: { "model.images.image_0": 2 },
      OpenRouterLLMNode: { "model.images.image_0": 6 },
      Painter: { image: 6 },
      PixverseImageToVideoNode: { image: 2 },
      PixverseV6ImageToVideoNode: { image: 2 },
      PrepImageForClipVision: { image: 3 },
      PreviewImage: { images: 13 },
      QuiverImageToSVGNodeV2: { "model.image": 2 },
      RMBG: { image: 2 },
      ReActorFaceSwap: { source_image: 2 },
      RecraftCreateStyleNode: { "images.image0": 2 },
      ReferenceMultiLatent: { "images.image0": 2 },
      RemoveBackground: { image: 5 },
      RepeatImageBatch: { image: 3 },
      ResizeAndPadImage: { image: 9 },
      ResizeImageMaskNode: { input: 37 },
      ResizeImageMixlab: { image: 2 },
      ResizeImagesByLongerEdge: { images: 5 },
      RunwayImageToVideoNodeGen4: { start_frame: 2 },
      RunwayTextToImageNode: { reference_image: 2 },
      SAM3DBodyProcess: { image: 2 },
      SAM3Segmentation: { image: 2 },
      SAM3_VideoTrack: { images: 3 },
      TencentHunyuan3D36ImageToModelNode: { image: 2 },
      TextEncodeBooguEdit: { "images.image_0": 2 },
      TextEncodeFibo2: { "images.image_0": 3 },
      TextEncodeQwenImage21: { "images.image_0": 6 },
      TextEncodeQwenImageEdit: { image: 2 },
      TextEncodeQwenImageEditPlus: { image1: 5, image2: 6, image3: 4 },
      TextGenerateV2: { "images.image0": 7 },
      TopazImageEnhanceV2: { image: 6 },
      TripoImageToModelNodeV2: { image: 3 },
      TripoMultiviewToModelNode: { image: 3, image_back: 3, image_left: 2 },
      TripoSplatPreprocessImage: { image: 2 },
      VAEEncode: { pixels: 19 },
      VAEEncodeForInpaint: { pixels: 3 },
      Wan22FunControlToVideo: { ref_image: 2 },
      Wan22ImageToVideoLatent: { start_image: 2 },
      WanCameraImageToVideo: { start_image: 3 },
      WanFirstLastFrameToVideo: { end_image: 4, start_image: 4 },
      WanFunInpaintToVideo: { end_image: 3, start_image: 3 },
      WanImageToVideo: { start_image: 9 },
      WanImageToVideoApi: { image: 2 },
      WanSCAILToVideo: { reference_image: 2 },
      WanVaceToVideo: { reference_image: 3 },
      WanVideoImageToVideoEncode: { start_image: 2 },
      WavespeedImageUpscaleNode: { image: 2 },
      WeVisOneDetect: { image: 2 },
      "easy imageScaleDownToSize": { images: 2 }
    },
    "1": {
      INPAINT_InpaintWithModel: { mask: 2 },
      ImageCompositeMasked: { mask: 2 },
      ImpactGaussianBlurMask: { mask: 2 },
      InpaintCropImproved: { mask: 2 },
      InpaintModelConditioning: { mask: 5 },
      InpaintPreprocessor: { mask: 2 },
      InvertMask: { mask: 6 },
      JoinImageWithAlpha: { alpha: 8 },
      MaskToImage: { mask: 9 },
      SAM3DBodyProcess: { mask: 2 },
      VAEEncodeForInpaint: { mask: 2 }
    }
  },
  LoadImageMask: { "0": { "MaskBlur+": { mask: 2 }, "MaskFlip+": { mask: 2 } } },
  LoadImageOutput: { "0": { ImageStitch: { image1: 4, image2: 4 } } },
  LoadImagesFromFolderKJ: { "0": { PreviewImage: { images: 3 } } },
  LoadLynxResampler: { "0": { LynxEncodeFaceIP: { resampler: 2 } } },
  LoadMoGeModel: { "0": { MoGeInference: { moge_model: 8 } } },
  LoadSAM3DBodyModel: { "0": { SAM3DBodyProcess: { model: 2 } } },
  LoadVQVAE: { "0": { MTVCrafterEncodePoses: { vqvae: 2 } } },
  LoadVideo: {
    "0": {
      BriaRemoveVideoBackground: { video: 2 },
      GeminiVideoOmniV2: { "model.videos.video_0": 4 },
      GetVideoComponents: { video: 50 },
      KlingMotionControl: { reference_video: 2 },
      TopazVideoEnhanceV2: { video: 3 },
      "Video Slice": { video: 13 },
      VideoTemporalCrop: { video: 2 }
    }
  },
  LoadVideoDepthAnythingModel: { "0": { VideoDepthAnythingProcess: { vda_model: 2 } } },
  LoadWanVideoT5TextEncoder: { "0": { WanVideoTextEncode: { t5: 10 } } },
  "Lora Loader (LoraManager)": { "2": { "TriggerWord Toggle (LoraManager)": { trigger_words: 3 } } },
  LoraLoader: {
    "0": {
      KSampler: { model: 7 },
      KSamplerAdvanced: { model: 2 },
      LoraLoader: { model: 5 },
      ModelSamplingSD3: { model: 6 },
      ToBasicPipe: { model: 2 }
    },
    "1": {
      CLIPTextEncode: { clip: 19 },
      Ideogram46MagicPrompt: { clip: 2 },
      LoraLoader: { clip: 5 },
      TextGenerateLTX2Prompt: { clip: 6 },
      ToBasicPipe: { clip: 2 }
    }
  },
  LoraLoaderModelOnly: {
    "0": {
      ApplyPulid: { model: 2 },
      BasicGuider: { model: 9 },
      BasicScheduler: { model: 12 },
      CFGGuider: { model: 19 },
      ComfySwitchNode: { on_false: 8, on_true: 54 },
      DifferentialDiffusion: { model: 2 },
      GetICLoRAParameters: { iclora_model: 2 },
      IPAdapterUnifiedLoader: { model: 2 },
      KSampler: { model: 17 },
      LeapfusionHunyuanI2VPatcher: { model: 2 },
      LoraLoader: { model: 3 },
      LoraLoaderModelOnly: { model: 42 },
      MiniMaxH3SigmaShift: { model: 9 },
      ModelAttentionBackend: { model: 6 },
      ModelPreviewOverrideKJ: { model: 2 },
      ModelSamplingAuraFlow: { model: 35 },
      ModelSamplingFlux: { model: 4 },
      ModelSamplingSD3: { model: 18 },
      PathchSageAttentionKJ: { model: 4 },
      "Power Lora Loader (rgthree)": { model: 2 },
      SamplerCustom: { model: 4 },
      SkipLayerGuidanceDiTSimple: { model: 3 },
      TorchCompileModelWanVideoV2: { model: 2 },
      USOStyleReference: { model: 2 },
      "easy ifElse": { on_true: 2 }
    }
  },
  LotusConditioning: { "0": { BasicGuider: { conditioning: 5 } } },
  LtxApi25ImageToVideo: { "0": { SaveVideo: { video: 2 } } },
  LumaRay32ExtendVideoNode: { "0": { SaveVideo: { video: 3 } } },
  LynxEncodeFaceIP: { "0": { WanVideoAddLynxEmbeds: { lynx_ip_embeds: 2 } } },
  MOSSImageLayoutPrompt: { "0": { PreviewAny: { source: 3 } } },
  MTVCrafterEncodePoses: {
    "0": { WanVideoAddMTVMotion: { mtv_crafter_motion: 2 } },
    "1": { DrawNLFPoses: { poses: 2 } }
  },
  MZ_ChatGLM3: { "0": { KSampler: { negative: 2, positive: 2 } } },
  MZ_ChatGLM3Loader: { "0": { MZ_ChatGLM3: { chatglm3_model: 2 }, MZ_ChatGLM3_V2: { chatglm3_model: 2 } } },
  MZ_ChatGLM3_V2: { "0": { KSampler: { negative: 2, positive: 2 } } },
  MZ_KolorsUNETLoader: { "1": { MZ_ChatGLM3: { hid_proj: 2 } } },
  MakeCircularVAE: { "0": { VAEDecode: { vae: 2 } } },
  ManualSigmas: { "0": { SamplerCustomAdvanced: { sigmas: 42 } } },
  MarigoldV2PostProcess: { "0": { SaveImageAdvanced: { images: 3 } } },
  "MaskBatch+": { "0": { "MaskBatch+": { mask1: 2 } } },
  "MaskBlur+": { "0": { ImageCompositeMasked: { mask: 2 }, "MaskPreview+": { mask: 3 }, MaskToImage: { mask: 2 } } },
  MaskComposite: {
    "0": {
      ApplyPulid: { attn_mask: 2 },
      InvertMask: { mask: 3 },
      MaskComposite: { destination: 4, source: 3 },
      "MaskFlip+": { mask: 2 },
      MaskToImage: { mask: 3 }
    }
  },
  "MaskFlip+": { "0": { "MaskPreview+": { mask: 2 } } },
  MaskToImage: {
    "0": {
      BatchImagesNode: { "images.image0": 2 },
      ImageBlur: { image: 3 },
      ImageCompositeMasked: { destination: 3, source: 3 },
      ImageListToImageBatch: { images: 2 },
      ImageScale: { image: 2 },
      ImageScaleBy: { image: 2 },
      PreviewImage: { images: 34 },
      RepeatImageBatch: { image: 4 },
      SaveImage: { images: 2 },
      VAEEncode: { pixels: 2 },
      VHS_VideoCombine: { images: 6 }
    }
  },
  MaskToSEGS: { "0": { DetailerForEachDebugPipe: { segs: 2 }, DetailerForEachPipe: { segs: 4 } } },
  "MathExpression|pysssss": { "0": { ImageFromBatch: { batch_index: 2 }, WanImageToVideo: { length: 2 } } },
  MelBandRoFormerModelLoader: { "0": { MelBandRoFormerSampler: { model: 3 } } },
  MelBandRoFormerSampler: { "0": { LTXVAudioVAEEncode: { audio: 2 } } },
  MergeImageChannels: { "0": { PreviewImage: { images: 2 } } },
  MeshSmoothNormals: { "0": { MeshToFile3D: { mesh: 2 }, PaintMesh: { mesh: 2 }, UnwrapMesh: { mesh: 2 } } },
  MeshToFile3D: { "0": { Preview3DAdvanced: { model_3d: 2 }, Save3DAdvanced: { model_3d: 2 } } },
  MeshyImageToModelNode: { "2": { SaveGLB: { mesh: 2 } } },
  MeshyTextToModelNode: {
    "0": { SaveText: { text: 2 } },
    "2": { SaveGLB: { mesh: 3 } },
    "3": { SaveGLB: { mesh: 2 } }
  },
  MiniMaxChunkFeedForward: { "0": { LoraLoaderModelOnly: { model: 2 }, MiniMaxLowVRAMAttention: { model: 2 } } },
  MiniMaxH3AddGuide: { "0": { BasicGuider: { conditioning: 4 }, MiniMaxH3AddGuide: { positive: 2 } } },
  MiniMaxH3ChainContext: {
    "0": { BasicGuider: { conditioning: 3 } },
    "1": { MiniMaxH3LoopTrim: { trim_frames: 3 } },
    "3": { SamplerCustomAdvanced: { latent_image: 3 } }
  },
  MiniMaxH3ChainCurrent: {
    "0": {
      MiniMaxH3ChainContext: { state: 3 },
      MiniMaxH3ChainLoopEnd: { state: 3 },
      MiniMaxH3ChainReview: { state: 3 },
      MiniMaxH3ChainSegmentSave: { state: 3 },
      MiniMaxH3LoopTrim: { state: 2 }
    },
    "4": { MiniMaxH3ImageToVideo: { prompt: 2 }, MiniMaxH3ReferenceToVideo: { prompt: 2 } },
    "5": { RandomNoise: { noise_seed: 3 } },
    "6": { MiniMaxH3ImageToVideo: { length: 2 }, MiniMaxH3ReferenceToVideo: { length: 2 } },
    "7": { BasicScheduler: { steps: 3 } },
    "8": { MiniMaxH3ImageToVideo: { width: 2 }, MiniMaxH3ReferenceToVideo: { width: 2 } },
    "9": { MiniMaxH3ImageToVideo: { height: 2 }, MiniMaxH3ReferenceToVideo: { height: 2 } }
  },
  MiniMaxH3ChainLoopEnd: { "0": { MiniMaxH3ChainAssemble: { manifest: 3 } } },
  MiniMaxH3ChainLoopStart: {
    "0": { MiniMaxH3ChainLoopEnd: { flow: 3 } },
    "1": { MiniMaxH3ChainCurrent: { state: 3 } }
  },
  MiniMaxH3ChainManifestLoad: { "0": { MiniMaxH3ChainAssemble: { manifest: 2 } } },
  MiniMaxH3ChainPlanModern: { "0": { MiniMaxH3ChainScenePromptEditor: { plan: 2 } } },
  MiniMaxH3ChainPreflight: { "0": { MiniMaxH3ChainLoopStart: { plan: 2 } } },
  MiniMaxH3ChainReview: { "0": { MiniMaxH3ChainLoopEnd: { segment: 3 } } },
  MiniMaxH3ChainScenePromptEditor: {
    "0": {
      MiniMaxH3ChainLoopStart: { plan: 2 },
      MiniMaxH3ChainManifestLoad: { plan: 2 },
      MiniMaxH3ChainPreflight: { plan: 2 }
    }
  },
  MiniMaxH3ChainSegmentSave: { "0": { MiniMaxH3ChainReview: { segment: 3 } } },
  MiniMaxH3GenerationProfile: { "0": { MiniMaxH3ChainPlanModern: { chain_policy: 2 } } },
  MiniMaxH3ImageConditioning: {
    "0": { BasicGuider: { conditioning: 2 }, ConditioningZeroOut: { conditioning: 6 }, KSampler: { positive: 5 } },
    "1": { KSampler: { latent_image: 5 }, SamplerCustomAdvanced: { latent_image: 2 } }
  },
  MiniMaxH3ImageToVideo: {
    "0": {
      BasicGuider: { conditioning: 24 },
      MiniMaxH3AddGuide: { positive: 2 },
      MiniMaxH3ChainContext: { conditioning: 2 },
      MiniMaxH3MotionContext: { conditioning: 2 }
    },
    "1": {
      MiniMaxH3ChainContext: { latent: 2 },
      MiniMaxH3MotionContext: { latent: 2 },
      SamplerCustomAdvanced: { latent_image: 23 }
    }
  },
  MiniMaxH3LoopTrim: {
    "0": { MiniMaxH3ChainLoopEnd: { images: 3 }, MiniMaxH3ChainSegmentSave: { images: 3 } },
    "1": { MiniMaxH3ChainReview: { audio: 3 }, MiniMaxH3ChainSegmentSave: { audio: 3 } },
    "2": { MiniMaxH3ChainSegmentSave: { images_with_overlap: 3 } }
  },
  MiniMaxH3MemoryEfficientSageAttentionPatch: {
    "0": { LoraLoaderModelOnly: { model: 2 }, MiniMaxLowVRAMAttention: { model: 2 } }
  },
  MiniMaxH3MotionContext: {
    "0": { BasicGuider: { conditioning: 2 } },
    "1": { MiniMaxH3MotionContextTrim: { trim_frames: 2 } }
  },
  MiniMaxH3MotionContextLoadLatent: { "0": { MiniMaxH3MotionContext: { context_latent: 2 } } },
  MiniMaxH3MotionContextTrim: { "0": { CreateVideo: { images: 2 } }, "1": { CreateVideo: { audio: 2 } } },
  MiniMaxH3ReferenceToVideo: {
    "0": {
      BasicGuider: { conditioning: 18 },
      ConditioningZeroOut: { conditioning: 2 },
      MiniMaxH3ChainContext: { conditioning: 2 },
      MiniMaxH3MotionContext: { conditioning: 2 }
    },
    "1": {
      MiniMaxH3ChainContext: { latent: 2 },
      MiniMaxH3MotionContext: { latent: 2 },
      SamplerCustomAdvanced: { latent_image: 19 }
    }
  },
  MiniMaxH3SigmaShift: {
    "0": {
      BasicGuider: { model: 11 },
      BasicScheduler: { model: 9 },
      LoraLoaderModelOnly: { model: 2 },
      MiniMaxH3SparkAttentionSM120: { model: 2 },
      ModelAttentionBackend: { model: 7 }
    }
  },
  MiniMaxH3SparkAttentionSM120: { "0": { BasicGuider: { model: 2 }, "pi-Flow Scheduler": { model: 2 } } },
  MiniMaxLowVRAMAttention: { "0": { MiniMaxChunkFeedForward: { model: 2 } } },
  MiniMaxMusic3TextEncode: {
    "0": { ConditioningZeroOut: { conditioning: 2 }, KSampler: { positive: 2 } },
    "1": { EmptyMiniMaxMusic3LatentAudio: { seconds: 2 } }
  },
  MinimalPauseNode: { "0": { StringEditNode: { text: 2 } } },
  MinimaxH3ImageNode: { "0": { SaveImage: { images: 2 } } },
  MinimaxH3LatentUpscaler3D: { "0": { LTXVConcatAVLatent: { video_latent: 3 } } },
  MinimaxHailuo03ContextIRNode: { "0": { ComfySwitchNode: { on_true: 6 } } },
  MinimaxHailuo03FirstLastFrameNode: { "0": { ComfySwitchNode: { on_false: 3 }, SaveVideo: { video: 4 } } },
  MinimaxHailuo03ReferenceNode: { "0": { SaveVideo: { video: 2 } } },
  MinimaxHailuo03RegenerateNode: { "0": { ComfySwitchNode: { on_true: 6 } } },
  MinimaxHailuo03TextToVideoNode: { "0": { ComfySwitchNode: { on_false: 2 }, SaveVideo: { video: 3 } } },
  MoGeInference: { "0": { MoGeGeometryToFOV: { moge_geometry: 2 }, MoGeRender: { moge_geometry: 5 } } },
  MoGePointMapToMesh: { "0": { SaveGLB: { mesh: 2 } } },
  MoGeRender: { "0": { ImageToMask: { image: 2 }, PreviewImage: { images: 5 } } },
  MochaEmbeds: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  "Model Patch Seamless (mtb)": { "1": { KSampler: { model: 2 } } },
  ModelAttentionBackend: {
    "0": {
      BasicGuider: { model: 4 },
      BasicScheduler: { model: 5 },
      BlockSparseAttention: { model: 7 },
      CFGGuider: { model: 2 },
      KSampler: { model: 2 },
      LoraLoaderModelOnly: { model: 5 },
      MiniMaxH3SigmaShift: { model: 5 },
      ModelSamplingFlux: { model: 2 }
    }
  },
  ModelNoiseScale: { "0": { BasicScheduler: { model: 2 } } },
  ModelPatchLoader: {
    "0": {
      AnimaLLLiteApply: { model_patch: 5 },
      QwenImageDiffsynthControlnet: { model_patch: 7 },
      USOStyleReference: { model_patch: 3 },
      ZImageFunControlnet: { model_patch: 2 }
    }
  },
  ModelPreviewOverrideKJ: { "0": { BasicGuider: { model: 4 } } },
  ModelSamplingAuraFlow: {
    "0": {
      BasicGuider: { model: 3 },
      BasicScheduler: { model: 10 },
      CFGGuider: { model: 4 },
      CFGNorm: { model: 29 },
      KSampler: { model: 59 },
      LCPipeEdit: { model_1: 2 },
      QwenImageDiffsynthControlnet: { model: 2 },
      SkipLayerGuidanceDiTSimple: { model: 2 },
      ZImageFunControlnet: { model: 2 }
    }
  },
  ModelSamplingFlux: {
    "0": { BasicGuider: { model: 14 }, BasicScheduler: { model: 18 }, CFGGuider: { model: 3 }, CFGNorm: { model: 2 } }
  },
  ModelSamplingSD3: {
    "0": {
      BasicGuider: { model: 9 },
      BasicScheduler: { model: 4 },
      CFGGuider: { model: 6 },
      KSampler: { model: 37 },
      KSamplerAdvanced: { model: 16 },
      LatentApplyOperationCFG: { model: 4 },
      LoraLoaderModelOnly: { model: 2 },
      SamplerCustom: { model: 5 },
      UNetTemporalAttentionMultiply: { model: 3 }
    }
  },
  Morphology: { "0": { PreviewImage: { images: 2 } } },
  MultiTalkModelLoader: { "0": { WanVideoModelLoader: { multitalk_model: 2 } } },
  MultiTalkWav2VecEmbeds: {
    "0": { WanVideoLongCatAvatarExtendEmbeds: { audio_embeds: 2 }, WanVideoSampler: { multitalk_embeds: 2 } }
  },
  NKDKleinPresampling: {
    "0": { ClownsharKSampler_Beta: { model: 2 } },
    "1": { ClownsharKSampler_Beta: { positive: 2 } },
    "2": { ClownsharKSampler_Beta: { negative: 2 } },
    "3": { ClownsharKSampler_Beta: { latent_image: 2 } }
  },
  NLFPredict: { "0": { MTVCrafterEncodePoses: { poses: 2 }, RenderNLFPoses: { nlf_poses: 3 } } },
  NunchakuFluxDiTLoader: { "0": { NunchakuFluxLoraLoader: { model: 2 } } },
  NunchakuFluxLoraLoader: { "0": { KSampler: { model: 2 } } },
  NunchakuQwenImageDiTLoader: { "0": { ModelSamplingAuraFlow: { model: 3 } } },
  OmostDenseDiffusionLayoutNode: { "0": { KSampler: { model: 2 } }, "1": { KSampler: { positive: 2 } } },
  OmostGreedyBagsTextEmbeddingNode: { "0": { KSampler: { positive: 2 } } },
  OmostLayoutCondNode: { "0": { KSampler: { positive: 2 } } },
  OmostRenderCanvasConditioningNode: { "0": { PreviewImage: { images: 2 } } },
  OnnxDetectionModelLoader: {
    "0": {
      PoseAndFaceDetection: { model: 5 },
      PoseDetectionOneToAllAnimation: { model: 2 },
      PoseDetectionVitPoseToDWPose: { vitpose_model: 3 }
    }
  },
  OpenAIChatNodeV2: { "0": { PreviewAny: { source: 2 } } },
  OpenAIGPTImageNodeV2: { "0": { SaveImage: { images: 10 }, SaveImageAdvanced: { images: 4 } } },
  OpenRouterImageNode: { "0": { SaveImageAdvanced: { images: 4 } } },
  OpenRouterLLMNode: { "0": { PreviewAny: { source: 6 } } },
  OviMMAudioVAELoader: { "0": { WanVideoDecodeOviAudio: { mmaudio_vae: 2 } } },
  PH3ImageConditioning: {
    "0": { BasicGuider: { conditioning: 3 } },
    "1": { SamplerCustomAdvanced: { latent_image: 3 } }
  },
  PaintMesh: { "0": { MeshToFile3D: { mesh: 2 } } },
  Painter: { "0": { AnimaLLLiteApply: { image: 2 } } },
  PathchSageAttentionKJ: {
    "0": {
      KSampler: { model: 3 },
      LoraLoaderModelOnly: { model: 4 },
      MiniMaxH3MemoryEfficientSageAttentionPatch: { model: 2 },
      ModelPatchTorchSettings: { model: 2 },
      ModelSamplingSD3: { model: 2 },
      PatchModelPatcherOrder: { model: 3 }
    }
  },
  PatinaMaterialNode: {
    "0": { SaveImage: { images: 2 } },
    "1": { SaveImage: { images: 2 } },
    "2": { SaveImage: { images: 2 } },
    "3": { SaveImage: { images: 2 } },
    "4": { SaveImage: { images: 2 } },
    "5": { SaveImage: { images: 2 } },
    "6": { SaveText: { text: 2 } }
  },
  "Pipe from any [Crystools]": { "2": { VAEDecode: { vae: 2 } } },
  PixverseImageToVideoNode: { "0": { SaveVideo: { video: 2 } } },
  PixverseTemplateNode: { "0": { PixverseImageToVideoNode: { pixverse_template: 2 } } },
  PixverseV6ImageToVideoNode: { "0": { SaveVideo: { video: 2 } } },
  PixverseV6TextToVideoNode: { "0": { SaveVideo: { video: 2 } } },
  PointsEditor: {
    "0": { Sam2Segmentation: { coordinates_positive: 3 } },
    "1": { Sam2Segmentation: { coordinates_negative: 2 } }
  },
  PoseAndFaceDetection: {
    "0": { DrawViTPose: { pose_data: 5 } },
    "1": { ImageConcatMulti: { image_2: 2 }, VHS_VideoCombine: { images: 3 } },
    "3": { Sam2Segmentation: { bboxes: 4 } }
  },
  PoseDetectionOneToAllAnimation: { "0": { VHS_VideoCombine: { images: 2 } } },
  PoseDetectionVitPoseToDWPose: { "0": { RenderNLFPoses: { dw_poses: 3, ref_dw_pose: 2 } } },
  "Power Lora Loader (rgthree)": {
    "0": {
      "Anything Everywhere": { anything: 2 },
      CFGGuider: { model: 2 },
      KSampler: { model: 2 },
      "Power Lora Loader (rgthree)": { model: 2 }
    },
    "1": { "Anything Everywhere": { anything11: 2 }, CLIPTextEncode: { clip: 4 } }
  },
  PrepImageForClipVision: { "0": { "Audio IPAdapter Transitions": { images: 2 }, IPAdapterAdvanced: { image: 3 } } },
  PreviewAny: {
    "0": {
      ByteDance2ReferenceNodeV2: { "model.prompt": 2 },
      CLIPTextEncode: { text: 21 },
      ComfySwitchNode: { on_false: 4, on_true: 2 },
      EndLoop: { "terminations.termination0": 3 },
      IdeogramEditApi: { "model.prompt": 2 },
      IdeogramPreciseEditApi: { "model.prompt": 2 },
      MiniMaxH3ImageConditioning: { prompt: 3 },
      PH3ImageConditioning: { prompt: 2 },
      PreviewAny: { source: 2 },
      PrimitiveStringMultiline: { value: 3 },
      RegexReplace: { string: 3 },
      StringConcatenate: { string_a: 3, string_b: 17 },
      StringReplace: { replace: 9 },
      TextEncodeFibo2: { prompt: 3 },
      TextEncodeQwenImage21: { prompt: 4 },
      TextEncodeQwenImageEditPlus: { prompt: 2 },
      TextGenerateV2: { prompt: 2 },
      YuE2GenerateMusic: { abc: 3 }
    }
  },
  PreviewBridge: { "0": { VAEEncode: { pixels: 2 } } },
  PreviewImage: {
    "0": {
      ApplyTextureToMesh: { base_color: 2, metallic: 2, normal_map: 2, occlusion: 2, roughness: 2 },
      ImageCompare: { image_a: 2 },
      ImageStitch: { image2: 2 }
    }
  },
  PrimitiveBoolean: {
    "0": {
      ComfySwitchNode: { switch: 89 },
      "LC Bypasser": { enable: 2 },
      LTXVImgToVideoInplace: { bypass: 8, strength: 2 },
      PrimitiveBoolean: { value: 2 },
      SCAIL2ColoredMask: { replacement_mode: 3 },
      WanSCAILToVideo: { replacement_mode: 3 }
    }
  },
  PrimitiveFloat: {
    "0": {
      ComfyMathExpression: { "values.a": 47 },
      ComfySwitchNode: { on_false: 33, on_true: 33 },
      CreateVideo: { fps: 8 },
      "EmptyAceStep1.5LatentAudio": { seconds: 2 },
      EmptyLatentAudio: { seconds: 2 },
      GLSLShader: { "floats.u_float0": 2 },
      KSampler: { cfg: 4 },
      LTXFloatToInt: { a: 2 },
      LTXVConditioning: { frame_rate: 8 },
      SimpleCalculatorKJ: { b: 2, "variables.a": 3 },
      "TextEncodeAceStepAudio1.5": { duration: 2 },
      TrimAudioDuration: { duration: 4 },
      VHS_VideoCombine: { frame_rate: 3 }
    }
  },
  PrimitiveInt: {
    "0": {
      BakeTextureFromVoxel: { texture_size: 2 },
      ComfyMathExpression: { "values.a": 39 },
      ComfySwitchNode: { on_false: 50, on_true: 49 },
      EmptyFlux2LatentImage: { height: 5, width: 5 },
      EmptyImage: { height: 2, width: 2 },
      EmptyLTXVLatentVideo: { height: 2, length: 7, width: 2 },
      EmptyLatentImage: { height: 2, width: 2 },
      EmptySD3LatentImage: { batch_size: 2 },
      Flux2Scheduler: { height: 4, width: 4 },
      FrameInterpolate: { multiplier: 2 },
      HunyuanVideo15ImageToVideo: { height: 2, width: 2 },
      ImageFromBatch: { batch_index: 2, length: 2 },
      ImageResizeKJv2: { height: 2, width: 2 },
      KSampler: { seed: 10, steps: 4 },
      LTXVEmptyLatentAudio: { frame_rate: 11, frames_number: 7 },
      "MathExpression|pysssss": { a: 3, b: 4 },
      MiniMaxH3SparkAttentionSM120: { steps: 2 },
      ModelSamplingFlux: { height: 2, width: 2 },
      PreviewAny: { source: 4 },
      PrimitiveInt: { value: 2 },
      RandomNoise: { noise_seed: 3 },
      ResizeAndPadImage: { target_height: 2, target_width: 2 },
      ResizeImageMaskNode: { "resize_type.height": 11, "resize_type.longer_size": 2, "resize_type.width": 11 },
      SamplerCustom: { noise_seed: 2 },
      SolidMask: { height: 3, width: 3 },
      "TextEncodeAceStepAudio1.5": { seed: 3 },
      UnwrapMesh: { resolution: 2 },
      "easy mathInt": { b: 2 },
      "pi-Flow Scheduler": { steps: 2 }
    }
  },
  PrimitiveString: {
    "0": {
      CLIPTextEncode: { text: 2 },
      ComfySwitchNode: { on_false: 3, on_true: 2 },
      "Text Concatenate": { text_b: 2 }
    }
  },
  PrimitiveStringMultiline: {
    "0": {
      CLIPTextEncode: { text: 19 },
      ClaudeNode: { prompt: 5 },
      ComfySwitchNode: { on_false: 45, on_true: 2 },
      GeminiImage2Node: { prompt: 3 },
      Ideogram46MagicPrompt: { prompt: 2 },
      MiniMaxH3ImageConditioning: { prompt: 2 },
      MiniMaxH3ImageToVideo: { prompt: 4 },
      MiniMaxH3ReferenceToVideo: { prompt: 10 },
      MinimaxHailuo03ContextIRNode: { "model.prompt": 6 },
      OpenRouterLLMNode: { prompt: 5 },
      RegexReplace: { replace: 2, string: 4 },
      StringConcatenate: { string_a: 15, string_b: 27 },
      StringFormat: { "values.a": 2 },
      StringReplace: { replace: 12, string: 7 },
      TextEncodeQwenImageEditPlus: { prompt: 2 },
      TextGenerate: { system_prompt: 2 },
      TextGenerateLTX2Prompt: { prompt: 7 },
      TextGenerateV2: { prompt: 14, system_prompt: 22 }
    }
  },
  PromptRelayEncode: { "1": { LTXVConditioning: { positive: 2 } } },
  PromptUtilitiesLoadPreset: { "0": { CLIPTextEncode: { text: 2 } } },
  PulidEvaClipLoader: { "0": { ApplyPulid: { eva_clip: 2 } } },
  PulidFluxEvaClipLoader: { "0": { ApplyPulidFlux: { eva_clip: 2 } } },
  PulidFluxInsightFaceLoader: { "0": { ApplyPulidFlux: { face_analysis: 2 } } },
  PulidFluxModelLoader: { "0": { ApplyPulidFlux: { pulid_flux: 2 } } },
  PulidInsightFaceLoader: { "0": { ApplyPulid: { face_analysis: 2 } } },
  PulidModelLoader: { "0": { ApplyPulid: { pulid: 2 } } },
  QuadrupleCLIPLoader: { "0": { CLIPTextEncode: { clip: 9 } } },
  QuiverImageToSVGNodeV2: { "0": { SaveSVGNode: { svg: 2 } } },
  QuiverTextToSVGNodeV2: { "0": { SaveSVGNode: { svg: 2 } } },
  QwenImage21Cache: { "0": { CFGGuider: { model: 3 }, KSampler: { model: 6 } } },
  QwenImageDiffsynthControlnet: { "0": { KSampler: { model: 2 }, ModelSamplingAuraFlow: { model: 5 } } },
  "RIFE VFI": { "0": { VHS_VideoCombine: { images: 4 } } },
  RMBG: { "0": { AILab_Preview: { image: 2 } }, "1": { AILab_Preview: { mask: 2 } } },
  RTDETR_detect: { "0": { DrawBBoxes: { bboxes: 2 }, SDPoseKeypointExtractor: { bboxes: 3 } } },
  RTXVideoSuperResolution: { "0": { CreateVideo: { images: 2 }, VHS_VideoCombine: { images: 2 } } },
  RandomNoise: {
    "0": {
      LanPaint_SamplerCustomAdvanced: { noise: 2 },
      SamplerCustomAdvanced: { noise: 147 },
      TeaCacheHunyuanVideoSampler: { noise: 3 }
    }
  },
  ReCamMasterPoseVisualizer: { "0": { PreviewImage: { images: 2 } } },
  RebatchImages: { "0": { CreateVideo: { images: 2 }, DetailerForEachPipe: { image: 2 } } },
  RecraftColorRGB: {
    "0": { RecraftColorRGB: { recraft_color: 3 }, RecraftControls: { background_color: 7, colors: 7 } }
  },
  RecraftControls: {
    "0": { RecraftTextToImageNode: { recraft_controls: 2 }, RecraftV4TextToVectorNode: { recraft_controls: 2 } }
  },
  RecraftCreateStyleNode: { "0": { PreviewAny: { source: 2 }, RecraftStyleV3InfiniteStyleLibrary: { style_id: 2 } } },
  RecraftStyleV3DigitalIllustration: { "0": { RecraftTextToImageNode: { recraft_style: 2 } } },
  RecraftStyleV3InfiniteStyleLibrary: { "0": { RecraftTextToImageNode: { recraft_style: 2 } } },
  RecraftTextToImageNode: { "0": { RecraftVectorizeImageNode: { image: 2 }, SaveImage: { images: 4 } } },
  RecraftV4TextToImageNode: { "0": { SaveImage: { images: 3 } } },
  RecraftV4TextToVectorNode: { "0": { SaveSVGNode: { svg: 2 } } },
  RecraftVectorizeImageNode: { "0": { SaveSVGNode: { svg: 2 } } },
  ReferenceLatent: {
    "0": {
      BasicGuider: { conditioning: 5 },
      CFGGuider: { negative: 11, positive: 11 },
      FluxGuidance: { conditioning: 9 },
      FluxKontextMultiReferenceLatentMethod: { conditioning: 4 },
      InpaintModelConditioning: { negative: 2, positive: 2 },
      KSampler: { negative: 6, positive: 9 },
      ReferenceLatent: { conditioning: 11 }
    }
  },
  ReferenceMultiLatent: {
    "0": { KSampler: { positive: 3 } },
    "1": { KSampler: { negative: 3 } },
    "2": { KSampler: { latent_image: 3 } }
  },
  RegexExtract: { "0": { PreviewAny: { source: 2 }, RegexReplace: { string: 2 }, StringConcatenate: { string_a: 2 } } },
  RegexReplace: {
    "0": {
      ByteDanceSeedreamNodeV3: { prompt: 2 },
      JsonExtractString: { json_string: 3 },
      PreviewAny: { source: 4 },
      RegexReplace: { string: 6 }
    }
  },
  RegionalSampler: { "0": { VAEDecode: { samples: 2 } } },
  RelayVSRConditioning: { "0": { KSampler: { negative: 3, positive: 3 } }, "1": { KSampler: { latent_image: 3 } } },
  RemeshMesh: {
    "0": { BakeAmbientOcclusion: { high_poly: 2 }, BakeNormalMapFromMesh: { high_poly: 2 }, DecimateMesh: { mesh: 2 } }
  },
  RemoveBackground: { "0": { ComfySwitchNode: { on_true: 3 }, InvertMask: { mask: 3 }, MaskPreview: { mask: 2 } } },
  RenderNLFPoses: { "0": { VHS_VideoCombine: { images: 3 } } },
  RenderSplat: { "0": { CreateVideo: { images: 2 } } },
  RenderUVAtlas: { "0": { PreviewImage: { images: 2 } } },
  "Repeat Image To Count": { "0": { ACN_SparseCtrlRGBPreprocessor: { image: 2 } } },
  RepeatImageBatch: { "0": { BatchImagesNode: { "images.image0": 3 }, WanVideoWanDrawWanMoveTracks: { images: 2 } } },
  RepeatLatentBatch: { "0": { KSampler: { latent_image: 3 }, SamplerCustomAdvanced: { latent_image: 2 } } },
  ReplaceVideoLatentFrames: { "0": { WanVideoDecode: { samples: 2 } } },
  RescaleCFG: { "0": { KSampler: { model: 2 }, ModelSamplingSD3: { model: 2 } } },
  ResizeAndPadImage: { "0": { BatchImagesNode: { "images.image0": 7 } } },
  ResizeImageMaskNode: {
    "0": {
      CLIPVisionEncode: { image: 5 },
      ComfySwitchNode: { on_true: 3 },
      CreateVideo: { images: 4 },
      DrawBBoxes: { image: 2 },
      GetImageSize: { image: 27 },
      HiDreamO1ReferenceImages: { "images.image_0": 2 },
      HunyuanVideo15ImageToVideo: { start_image: 2 },
      ImageCompare: { image_a: 6 },
      ImageFromBatch: { image: 2 },
      ImageScaleBy: { image: 2 },
      LTXVImgToVideoInplace: { image: 2 },
      LTXVPreprocess: { image: 13 },
      MiniMaxH3ImageConditioning: { "images.image_0": 2 },
      RTDETR_detect: { image: 3 },
      ResizeImageMaskNode: { input: 12 },
      SAM3_VideoTrack: { images: 2 },
      SDPoseKeypointExtractor: { image: 5 },
      SeedVR2PostProcessing: { original_resized_images: 3 },
      SeedVR2Preprocess: { resized_images: 3 },
      TextGenerateLTX2Prompt: { image: 2 },
      TextGenerateV2: { "images.image0": 3 },
      VAEEncode: { pixels: 4 },
      WanAnimate2ToVideo: { pose_video: 2, reference_image: 2 },
      WanSCAILToVideo: { pose_video: 2 }
    }
  },
  ResizeImagesByLongerEdge: { "0": { LTXVPreprocess: { image: 5 }, VAEEncode: { pixels: 2 } } },
  ResolutionSelector: {
    "0": {
      ComfyMathExpression: { "values.a": 2 },
      CreateBoundingBoxes: { width: 3 },
      EmptyFlux2LatentImage: { width: 8 },
      EmptyLatentImage: { width: 7 },
      EmptySD3LatentImage: { width: 5 },
      ImageScale: { width: 3 },
      MOSSImageLayoutPrompt: { width: 3 },
      MiniMaxH3ImageToVideo: { prompt: 10, width: 8 },
      MiniMaxH3ReferenceToVideo: { width: 15 },
      PrimitiveInt: { value: 9 },
      TextEncodeMageFlowEdit: { prompt: 2 },
      TextGenerateV2: { max_length: 2 }
    },
    "1": {
      ComfyMathExpression: { "values.a": 2 },
      CreateBoundingBoxes: { height: 3 },
      EmptyFlux2LatentImage: { height: 8 },
      EmptyLatentImage: { height: 7, width: 3 },
      EmptySD3LatentImage: { height: 5 },
      ImageScale: { height: 3 },
      KSampler: { seed: 2 },
      MOSSImageLayoutPrompt: { height: 3 },
      MiniMaxH3ImageToVideo: { height: 8, width: 9 },
      MiniMaxH3ReferenceToVideo: { height: 15 },
      PrimitiveInt: { value: 10 }
    }
  },
  Rodin3D_Detail: { "1": { Preview3DAdvanced: { model_3d: 2 } } },
  Rodin3D_Regular: { "1": { Preview3DAdvanced: { model_3d: 2 } } },
  Rodin3D_Sketch: { "1": { Preview3DAdvanced: { model_3d: 2 } } },
  Rodin3D_Smooth: { "1": { Preview3DAdvanced: { model_3d: 2 } } },
  RunwayTextToImageNode: { "0": { SaveImage: { images: 2 } } },
  SAM3DBodyExportFBX: { "0": { SAM3DBodyPreviewRiggedMesh: { fbx_output_path: 2 } } },
  SAM3DBodyProcess: { "0": { SAM3DBodyExportFBX: { mesh_data: 2 } } },
  SAM3PointCollector: { "0": { SAM3VideoSegmentation: { positive_points: 2 } } },
  SAM3Propagate: {
    "0": { SAM3VideoOutput: { masks: 2 } },
    "1": { SAM3VideoOutput: { scores: 2 } },
    "2": { SAM3VideoOutput: { video_state: 2 } }
  },
  SAM3VideoOutput: { "0": { MaskToImage: { mask: 2 } } },
  SAM3VideoSegmentation: { "0": { SAM3Propagate: { video_state: 2 } } },
  SAM3_Detect: { "0": { MaskPreview: { mask: 3 } } },
  SAM3_VideoTrack: {
    "0": { SAM3_TrackToMask: { track_data: 2 }, SCAIL2ColoredMask: { driving_track_data: 3, ref_track_data: 3 } }
  },
  "SAMModelLoader (segment anything)": { "0": { "GroundingDinoSAMSegment (segment anything)": { sam_model: 5 } } },
  SCAIL2ColoredMask: {
    "0": { PreviewImage: { images: 2 }, WanSCAILToVideo: { pose_video_mask: 2 } },
    "1": { PreviewImage: { images: 3 }, WanSCAILToVideo: { reference_image_mask: 3 } }
  },
  SDPoseDrawKeypoints: { "0": { ImageBlend: { image2: 2 }, PreviewImage: { images: 2 }, SaveImage: { images: 2 } } },
  SDPoseKeypointExtractor: { "0": { SDPoseDrawKeypoints: { keypoints: 5 } } },
  SDTurboScheduler: { "0": { SamplerCustom: { sigmas: 2 } } },
  "SDXLEmptyLatentSizePicker+": { "0": { KSampler: { latent_image: 2 } } },
  SDXLPromptStyler: { "1": { CLIPTextEncodeSDXL: { text_g: 2 } } },
  SET_AudioDownload: { "0": { SET_AudioBatch: { audio1: 2, audio2: 2 }, SET_AudioInfo: { audio: 2 } } },
  SET_AudioInfo: { "2": { PreviewAny: { source: 2 } }, "4": { PreviewAny: { source: 2 } } },
  SET_AudioNormalize: { "0": { PreviewAudio: { audio: 2 } } },
  SET_SelectAudioFromBatch: { "0": { PreviewAudio: { audio: 2 } } },
  Sam2Segmentation: {
    "0": { GrowMaskWithBlur: { mask: 4 }, ImageAndMaskPreview: { mask: 2 }, MaskToImage: { mask: 2 } }
  },
  SamplerCustom: {
    "0": { SamplerCustom: { latent_image: 7 }, TrimVideoLatent: { samples: 2 }, VAEDecode: { samples: 26 } },
    "1": { VAEDecode: { samples: 6 } }
  },
  SamplerCustomAdvanced: {
    "0": {
      "DWD Decode": { samples: 2 },
      HunyuanVideo15LatentUpscaleWithModel: { samples: 2 },
      "InjectLatentNoise+": { latent: 2 },
      LTXVSeparateAVLatent: { av_latent: 30 },
      MiniMaxH3ChainLoopEnd: { sampled_latent: 3 },
      MiniMaxH3ChainSegmentSave: { sampled_latent: 3 },
      SamplerCustomAdvanced: { latent_image: 7 },
      VAEDecode: { samples: 116 },
      VAEDecodeAudio: { samples: 43 },
      VAEDecodeTiled: { samples: 7 }
    },
    "1": {
      LTXVSeparateAVLatent: { av_latent: 18 },
      SamplerCustomAdvanced: { latent_image: 2 },
      VAEDecode: { samples: 6 },
      VAEDecodeAudio: { samples: 6 }
    }
  },
  SamplerEulerAncestral: { "0": { SamplerCustomAdvanced: { sampler: 3 } } },
  SaveAudioAdvanced: { "0": { AudioAdjustVolume: { audio: 2 } } },
  SaveImage: { "0": { ImageCompare: { image_a: 2, image_b: 28 }, LCNotify: { any: 3 } } },
  SaveImageAdvanced: { "0": { ImageCompare: { image_a: 2, image_b: 28 } } },
  SaveText: { "0": { MinimaxHailuo03RegenerateNode: { "model.prompt": 6 } } },
  SaveVideo: { "0": { GetVideoComponents: { video: 4 }, MinimaxHailuo03RegenerateNode: { video: 6 } } },
  SeamlessTile: { "0": { KSampler: { model: 2 } } },
  "Seed (rgthree)": {
    "0": { KSampler: { seed: 7 }, RandomNoise: { noise_seed: 6 }, SamplerCustom: { noise_seed: 2 } }
  },
  SeedNode: { "0": { KSampler: { seed: 5 }, MiniMaxMusic3TextEncode: { seed: 2 }, YuE2GenerateMusic: { seed: 2 } } },
  SeedVR2Conditioning: { "0": { KSampler: { positive: 3 } }, "1": { KSampler: { negative: 3 } } },
  SeedVR2LoadDiTModel: { "0": { SeedVR2VideoUpscaler: { dit: 5 } } },
  SeedVR2LoadVAEModel: { "0": { SeedVR2VideoUpscaler: { vae: 5 } } },
  SeedVR2PostProcessing: { "0": { SaveImage: { images: 2 } } },
  SeedVR2Preprocess: { "0": { VAEEncode: { pixels: 3 } } },
  SeedVR2TorchCompileSettings: {
    "0": { SeedVR2LoadDiTModel: { torch_compile_args: 2 }, SeedVR2LoadVAEModel: { torch_compile_args: 2 } }
  },
  SeedVR2VideoUpscaler: { "0": { CreateVideo: { images: 2 }, SaveImage: { images: 3 } } },
  SenseNovaConditioning: {
    "0": { CreateList: { "inputs.input0": 3 }, KSampler: { positive: 3 } },
    "1": { PreviewAny: { source: 3 } },
    "2": { CreateList: { "inputs.input0": 3 }, KSampler: { negative: 3 } },
    "3": { ComfySwitchNode: { switch: 3 } }
  },
  SenseNovaInterleaveDecode: { "1": { ComfySwitchNode: { on_true: 2 } } },
  SetClipHooks: { "0": { CLIPTextEncode: { clip: 3 } } },
  SetEllaTimesteps: { "0": { EllaTextEncode: { ella: 2 } } },
  SetFirstSigma: { "0": { SamplerCustomAdvanced: { sigmas: 6 } } },
  SetLatentNoiseMask: {
    "0": { ComfySwitchNode: { on_true: 2 }, KSampler: { latent_image: 18 }, LTXVConcatAVLatent: { audio_latent: 5 } }
  },
  SetUnionControlNetType: { "0": { ControlNetApplyAdvanced: { control_net: 5 } } },
  "ShowText|pysssss": { "0": { CLIPTextEncode: { text: 4 } } },
  SimpleCalculatorKJ: {
    "1": {
      EmptyLTXVLatentVideo: { length: 2 },
      LTXVEmptyLatentAudio: { frames_number: 2 },
      RenderNLFPoses: { height: 2, width: 2 }
    }
  },
  "SimpleMath+": {
    "0": {
      "ConsoleDebug+": { value: 2 },
      GetImageRangeFromBatch: { num_frames: 2 },
      ImageScale: { height: 2, width: 2 },
      "SimpleMath+": { a: 4 }
    }
  },
  SkipLayerGuidanceDiT: { "0": { ModelSamplingSD3: { model: 3 } } },
  SkipLayerGuidanceDiTSimple: {
    "0": { BasicScheduler: { model: 2 }, ComfySwitchNode: { on_true: 6 }, KSampler: { model: 3 } }
  },
  SolidMask: {
    "0": {
      ImageCompositeMasked: { mask: 2 },
      MaskComposite: { destination: 8, source: 7 },
      MaskToImage: { mask: 4 },
      SetLatentNoiseMask: { mask: 8 },
      VHS_DuplicateMasks: { mask: 2 }
    }
  },
  SomethingToString: { "0": { AddLabel: { text: 2 } } },
  SpectrumApplyMiniMaxH3: { "0": { BasicGuider: { model: 2 }, BasicScheduler: { model: 2 } } },
  SplatToFile3D: { "0": { SaveGLB: { mesh: 2 } } },
  SplatToMesh: { "0": { SaveGLB: { mesh: 2 } } },
  SplineEditor: {
    "0": { CreateTrajectoryBasedOnKJNodes: { masks: 2 }, GetMaskSizeAndCount: { mask: 2 } },
    "1": { AppendStringsToList: { string1: 4, string2: 4 }, CreateShapeImageOnPath: { coordinates: 3 } }
  },
  SplitImageWithAlpha: {
    "0": { ImageCompositeMasked: { destination: 2 } },
    "1": { ImageCompositeMasked: { mask: 2 }, MaskToImage: { mask: 2 } }
  },
  SplitSigmas: {
    "0": { SamplerCustom: { sigmas: 5 }, SamplerCustomAdvanced: { sigmas: 8 } },
    "1": { SamplerCustom: { sigmas: 7 }, SamplerCustomAdvanced: { sigmas: 8 }, SetFirstSigma: { sigmas: 2 } }
  },
  StableZero123_Conditioning: {
    "0": { KSampler: { positive: 2 } },
    "1": { KSampler: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  StartLoop: {
    "0": { ComfyMathExpression: { "values.a": 4 } },
    "1": { ComfySwitchNode: { switch: 4 } },
    "4": { GetItemFromList: { list: 5 } }
  },
  "String Literal": { "0": { CLIPTextEncode: { text: 2 } } },
  StringConcatenate: {
    "0": {
      CLIPTextEncode: { text: 10 },
      ComfySwitchNode: { on_true: 3 },
      PreviewAny: { source: 4 },
      SaveText: { text: 16 },
      StringConcatenate: { string_a: 20, string_b: 17 },
      TextEncodeQwenImageEditPlus: { prompt: 2 },
      TextGenerate: { prompt: 5 },
      TextGenerateV2: { prompt: 5 }
    }
  },
  StringConstantMultiline: { "0": { CLIPTextEncode: { text: 3 } } },
  StringFormat: { "0": { CLIPTextEncode: { text: 2 }, PreviewAny: { source: 2 }, TextGenerateV2: { prompt: 2 } } },
  StringReplace: {
    "0": {
      CLIPTextEncode: { text: 2 },
      JsonExtractString: { json_string: 4 },
      PreviewAny: { source: 2 },
      RegexExtract: { regex_pattern: 3 },
      StringConcatenate: { string_b: 3 },
      StringReplace: { string: 9 },
      TextGenerateV2: { prompt: 7 }
    }
  },
  StyleModelApply: { "0": { BasicGuider: { conditioning: 3 }, StyleModelApply: { conditioning: 2 } } },
  StyleModelLoader: { "0": { StyleModelApply: { style_model: 5 } } },
  "T5TextEncoderLoader #ELLA": { "0": { EllaTextEncode: { text_encoder: 2 } } },
  T5TokenizerOptions: { "0": { CLIPTextEncode: { clip: 3 } } },
  TeaCacheHunyuanVideoSampler: { "0": { VAEDecodeTiled: { samples: 3 } } },
  TencentHunyuan3D36ImageToModelNode: {
    "0": { SaveGLB: { mesh: 2 } },
    "1": { SaveGLB: { mesh: 2 } },
    "2": { SaveImage: { images: 2 } },
    "3": { SaveImage: { images: 2 } },
    "4": { SaveImage: { images: 2 } }
  },
  TencentModelTo3DUVNode: { "0": { SaveGLB: { mesh: 2 } } },
  TencentSmartTopologyNode: { "0": { SaveGLB: { mesh: 2 } } },
  "Text Concatenate": { "0": { "Text Concatenate": { text_a: 2, text_b: 2 } } },
  "Text Multiline": { "0": { CLIPTextEncode: { text: 3 } } },
  TextEncodeAceStepAudio: { "0": { ConditioningZeroOut: { conditioning: 5 }, KSampler: { positive: 5 } } },
  "TextEncodeAceStepAudio1.5": { "0": { ConditioningZeroOut: { conditioning: 9 }, KSampler: { positive: 8 } } },
  TextEncodeBooguEdit: { "0": { SamplerCustom: { positive: 3 } }, "1": { SamplerCustom: { negative: 3 } } },
  TextEncodeFibo2: {
    "0": { KSampler: { positive: 3 } },
    "1": { KSampler: { negative: 3 } },
    "2": { KSampler: { latent_image: 3 } }
  },
  TextEncodeKrea2OstrisEdit: { "0": { FluxKontextMultiReferenceLatentMethod: { conditioning: 2 } } },
  TextEncodeMOSSImageEdit: { "0": { KSampler: { negative: 3, positive: 2 } } },
  TextEncodeMageFlowEdit: {
    "0": { KSampler: { positive: 4 } },
    "1": { KSampler: { negative: 4 } },
    "2": { KSampler: { latent_image: 4 } }
  },
  TextEncodeQwenImage21: {
    "0": { CFGGuider: { positive: 3 }, KSampler: { positive: 9 } },
    "1": { CFGGuider: { negative: 3 }, KSampler: { negative: 9 } },
    "2": { ComfySwitchNode: { on_false: 3 }, KSampler: { latent_image: 4 } }
  },
  TextEncodeQwenImageEdit: { "0": { KSampler: { negative: 5, positive: 5 } } },
  TextEncodeQwenImageEditPlus: {
    "0": {
      ConditioningZeroOut: { conditioning: 2 },
      FluxKontextMultiReferenceLatentMethod: { conditioning: 11 },
      KSampler: { negative: 11, positive: 11 },
      ReferenceLatent: { conditioning: 3 }
    }
  },
  TextGenerate: { "0": { ComfySwitchNode: { on_true: 4 } } },
  TextGenerateLTX2Prompt: { "0": { ComfySwitchNode: { on_true: 8 }, PreviewAny: { source: 2 } } },
  TextGenerateV2: {
    "0": {
      ComfySwitchNode: { on_false: 2, on_true: 27 },
      JsonExtractString: { json_string: 3 },
      PreviewAny: { source: 8 }
    }
  },
  ToBasicPipe: {
    "0": {
      BasicPipeToDetailerPipeSDXL: { base_basic_pipe: 2 },
      DetailerForEachPipe: { basic_pipe: 4 },
      EditBasicPipe: { basic_pipe: 2 },
      FromBasicPipe: { basic_pipe: 3 },
      FromBasicPipe_v2: { basic_pipe: 2 }
    }
  },
  TopazImageEnhanceV2: { "0": { SaveImage: { images: 3 }, SaveImageAdvanced: { images: 3 } } },
  TopazVideoEnhanceV2: { "0": { SaveVideo: { video: 3 } } },
  TorchCompileModelWanVideoV2: { "0": { PathchSageAttentionKJ: { model: 2 } } },
  "TransparentBGSession+": { "0": { "ImageRemoveBackground+": { rembg_session: 3 } } },
  Trellis2ShapeStage: {
    "0": { KSampler: { positive: 2 }, Trellis2UpsampleStage: { positive: 2 } },
    "1": { KSampler: { negative: 2 }, Trellis2UpsampleStage: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  Trellis2TextureStage: {
    "0": { KSampler: { positive: 2 } },
    "1": { KSampler: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  Trellis2UpsampleStage: {
    "0": { KSampler: { positive: 2 }, Trellis2TextureStage: { positive: 2 } },
    "1": { KSampler: { negative: 2 }, Trellis2TextureStage: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  TrimAudioDuration: {
    "0": {
      CreateVideo: { audio: 2 },
      LTXVAudioVAEEncode: { audio: 3 },
      MelBandRoFormerSampler: { audio: 3 },
      PreviewAudio: { audio: 2 },
      VHS_VideoCombine: { audio: 2 }
    }
  },
  TrimVideoLatent: { "0": { VAEDecode: { samples: 13 } } },
  TripleCLIPLoader: { "0": { CLIPTextEncode: { clip: 6 } } },
  TripoImageToModelNodeV2: {
    "1": { Preview3DAdvanced: { model_3d: 2 }, SaveGLB: { mesh: 4 } },
    "2": { SaveGLB: { mesh: 2 } }
  },
  TripoMultiviewToModelNode: { "2": { SaveGLB: { mesh: 3 } }, "3": { SaveGLB: { mesh: 2 } } },
  TripoSplatConditioning: {
    "0": { KSampler: { positive: 2 } },
    "1": { KSampler: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  TripoSplatPreprocessImage: { "0": { PreviewImage: { images: 2 }, TripoSplatConditioning: { image: 2 } } },
  TripoSplatSamplingPreview: { "0": { ComfySwitchNode: { on_true: 2 } } },
  TripoTextToModelNodeV2: { "1": { SaveGLB: { mesh: 4 } }, "2": { SaveGLB: { mesh: 2 } } },
  UNETLoader: {
    "0": {
      AnimaLLLiteApply: { model: 5 },
      ApplyPulid: { model: 2 },
      ApplyPulidFlux: { model: 2 },
      BasicGuider: { model: 17 },
      BasicScheduler: { model: 39 },
      BlockSparseAttention: { model: 3 },
      CFGGuider: { model: 11 },
      CFGNorm: { model: 4 },
      CFGOverride: { model: 4 },
      ComfySwitchNode: { on_false: 46 },
      DifferentialDiffusion: { model: 5 },
      DualCFGGuider: { model: 3 },
      DualModelGuider: { model_negative: 3 },
      EasyCache: { model: 2 },
      FantasticLoraLoaderMulti: { model: 2 },
      KSampler: { model: 50 },
      LTX2SamplingPreviewOverride: { model: 2 },
      LTXVDualCFGGuider: { model: 4 },
      LoraLoader: { model: 8 },
      LoraLoaderModelOnly: { model: 129 },
      MiniMaxH3SigmaShift: { model: 12 },
      ModelAttentionBackend: { model: 9 },
      ModelSamplingAuraFlow: { model: 43 },
      ModelSamplingFlux: { model: 9 },
      ModelSamplingSD3: { model: 37 },
      PathchSageAttentionKJ: { model: 10 },
      "Power Lora Loader (rgthree)": { model: 4 },
      QwenImage21Cache: { model: 6 },
      QwenImageDiffsynthControlnet: { model: 2 },
      RTDETR_detect: { model: 4 },
      RelayVSRConditioning: { model: 3 },
      SamplerCustom: { model: 4 },
      SeedVR2Conditioning: { model: 3 },
      SkipLayerGuidanceDiT: { model: 2 },
      SkipLayerGuidanceDiTSimple: { model: 7 },
      TeaCache: { model: 2 },
      TripoSplatSamplingPreview: { model: 2 },
      "easy ifElse": { on_false: 2 }
    }
  },
  UNetTemporalAttentionMultiply: { "0": { CFGZeroStar: { model: 3 } } },
  USOStyleReference: { "0": { ModelSamplingFlux: { model: 2 }, USOStyleReference: { model: 3 } } },
  UltimateSDUpscale: { "0": { PreviewImage: { images: 3 }, SaveImage: { images: 2 } } },
  UltralyticsDetectorProvider: { "0": { BboxDetectorCombined_v2: { bbox_detector: 2 } } },
  UnetLoaderGGUF: {
    "0": {
      BasicScheduler: { model: 2 },
      LoraLoaderModelOnly: { model: 8 },
      ModelSamplingAuraFlow: { model: 2 },
      ModelSamplingSD3: { model: 2 },
      PathchSageAttentionKJ: { model: 2 },
      "Power Lora Loader (rgthree)": { model: 3 }
    }
  },
  UnwrapMesh: {
    "0": {
      ApplyTextureToMesh: { mesh: 2 },
      BakeAmbientOcclusion: { low_poly: 2 },
      BakeNormalMapFromMesh: { low_poly: 2 },
      BakeTextureFromVoxel: { mesh: 2 },
      RenderUVAtlas: { mesh: 2 }
    }
  },
  UpscaleModelLoader: {
    "0": { ImageUpscaleWithModel: { upscale_model: 30 }, UltimateSDUpscale: { upscale_model: 8 } }
  },
  VAEDecode: {
    "0": {
      "Any Switch (rgthree)": { any_01: 2 },
      BatchImagesNode: { "images.image0": 5 },
      ColorMatch: { image_target: 2 },
      ComfySwitchNode: { on_false: 8, on_true: 3 },
      CreateVideo: { images: 93 },
      FrameInterpolate: { images: 2 },
      GetImageRangeFromBatch: { images: 2 },
      GetImageSizeAndCount: { image: 3 },
      H3ExactRecover: { images: 2 },
      H3TimeSmear: { images: 2 },
      "Image Comparer (rgthree)": { image_a: 9, image_b: 7 },
      ImageBatchExtendWithOverlap: { new_images: 3 },
      ImageBlend: { image1: 2, image2: 2 },
      ImageCompare: { image_a: 2, image_b: 7 },
      ImageCompositeMasked: { destination: 5, source: 6 },
      ImageFromBatch: { image: 9 },
      ImageInvert: { image: 5 },
      ImageListToImageBatch: { images: 2 },
      ImageMaskSwitch: { images1: 2 },
      ImageResizeKJv2: { image: 2 },
      ImageScale: { image: 5 },
      ImageScaleBy: { image: 8 },
      ImageStitch: { image1: 2 },
      ImageUpscaleWithModel: { image: 12 },
      InpaintStitchImproved: { inpainted_image: 5 },
      LCVisionImageWithPrompt: { images: 2 },
      MarigoldV2PostProcess: { image: 3 },
      MiniMaxH3LoopTrim: { images: 3 },
      MiniMaxH3MotionContextTrim: { images: 2 },
      PreviewBridge: { images: 2 },
      PreviewImage: { images: 96 },
      RTXVideoSuperResolution: { images: 2 },
      RebatchImages: { images: 2 },
      SDPromptSaver: { images: 2 },
      SaveAnimatedWEBP: { images: 11 },
      SaveImage: { images: 218 },
      SaveImageAdvanced: { images: 18 },
      SaveImageWithMetaData: { images: 2 },
      SaveWEBM: { images: 3 },
      SeedVR2PostProcessing: { images: 3 },
      UltimateSDUpscale: { image: 3 },
      VHS_VideoCombine: { images: 10 },
      WanSCAILToVideo: { previous_frames: 2 },
      "easy cleanGpuUsed": { anything: 3 }
    }
  },
  VAEDecodeAudio: {
    "0": {
      CreateVideo: { audio: 37 },
      H3AudioRecover: { audio: 2, reference: 2 },
      H3AudioSmear: { audio: 2 },
      MiniMaxH3LoopTrim: { audio: 3 },
      MiniMaxH3MotionContextTrim: { audio: 2 },
      PreviewAudio: { audio: 3 },
      SaveAudioAdvanced: { audio: 16 },
      SaveAudioMP3: { audio: 2 },
      TrimAudioDuration: { audio: 2 },
      VHS_VideoCombine: { audio: 2 }
    }
  },
  VAEDecodeHunyuan3D: { "0": { VoxelToMesh: { voxel: 5 } } },
  VAEDecodeTiled: {
    "0": {
      CreateVideo: { images: 23 },
      PreviewImage: { images: 2 },
      SaveAnimatedWEBP: { images: 6 },
      SaveImage: { images: 4 },
      VHS_VideoCombine: { images: 6 }
    }
  },
  VAEDecodeTripoSplat: { "0": { RenderSplat: { splat: 2 }, SplatToFile3D: { splat: 2 }, SplatToMesh: { splat: 2 } } },
  VAEEncode: {
    "0": {
      ComfySwitchNode: { on_true: 2 },
      ICLightConditioning: { foreground: 2 },
      KSampler: { latent_image: 67 },
      KSamplerAdvanced: { latent_image: 4 },
      LTXVConcatAVLatent: { video_latent: 3 },
      LTXVLatentUpsampler: { samples: 2 },
      LatentUpscale: { samples: 2 },
      LeapfusionHunyuanI2VPatcher: { latent: 2 },
      "Mute / Bypass Repeater (rgthree)": { "VAE Encode": 2 },
      ReferenceLatent: { latent: 35 },
      RepeatLatentBatch: { samples: 3 },
      SamplerCustom: { latent_image: 2 },
      SamplerCustomAdvanced: { latent_image: 11 },
      SeedVR2Conditioning: { vae_conditioning: 2 },
      SetLatentNoiseMask: { samples: 21 },
      WanImageToVideoSVIPro: { anchor_samples: 2 }
    }
  },
  VAEEncodeAudio: { "0": { H3V2VInit: { audio_latent: 2 }, KSampler: { latent_image: 3 } } },
  VAEEncodeForInpaint: { "0": { KSampler: { latent_image: 3 } } },
  VAELoader: {
    "0": {
      BerniniConditioning: { vae: 6 },
      ControlNetApplyAdvanced: { vae: 7 },
      ControlNetInpaintingAliMamaApply: { vae: 5 },
      HunyuanVideo15ImageToVideo: { vae: 4 },
      InpaintModelConditioning: { vae: 10 },
      InstructPixToPixConditioning: { vae: 8 },
      Kandinsky5ImageToVideo: { vae: 2 },
      LTX2SamplingPreviewOverride: { vae: 2 },
      LTXVAddGuide: { vae: 2 },
      LTXVAudioVAEDecode: { audio_vae: 9 },
      LTXVAudioVAEEncode: { audio_vae: 4 },
      LTXVEmptyLatentAudio: { audio_vae: 8 },
      LTXVImgToVideoInplace: { vae: 4 },
      LTXVLatentUpsampler: { vae: 9 },
      MiniMaxH3AddGuide: { audio_vae: 2, vae: 4 },
      MiniMaxH3ChainContext: { audio_vae: 2, vae: 3 },
      MiniMaxH3ImageConditioning: { vae: 6 },
      MiniMaxH3ImageToVideo: { vae: 28 },
      MiniMaxH3MotionContext: { audio_vae: 2, vae: 2 },
      MiniMaxH3ReferenceToVideo: { audio_vae: 24, vae: 24 },
      PH3ImageConditioning: { vae: 3 },
      QwenImageDiffsynthControlnet: { vae: 6 },
      ReferenceMultiLatent: { vae: 4 },
      TextEncodeBooguEdit: { vae: 3 },
      TextEncodeFibo2: { vae: 3 },
      TextEncodeKrea2OstrisEdit: { vae: 2 },
      TextEncodeMOSSImageEdit: { vae: 3 },
      TextEncodeMageFlowEdit: { vae: 4 },
      TextEncodeQwenImage21: { vae: 8 },
      TextEncodeQwenImageEdit: { vae: 6 },
      TextEncodeQwenImageEditPlus: { vae: 24 },
      ToBasicPipe: { vae: 3 },
      Trellis2UpsampleStage: { vae: 2 },
      TripoSplatConditioning: { vae: 2 },
      TripoSplatSamplingPreview: { vae: 2 },
      VAEDecode: { vae: 331 },
      VAEDecodeAudio: { vae: 52 },
      VAEDecodeAudioTiled: { vae: 2 },
      VAEDecodeTiled: { vae: 26 },
      VAEDecodeTripoSplat: { vae: 2 },
      VAEEncode: { vae: 101 },
      VAEEncodeAudio: { vae: 5 },
      VAEEncodeTiled: { vae: 2 },
      VSRDecode: { vae: 3 },
      VaeDecodeShapeTrellis: { vae: 2 },
      VaeDecodeStructureTrellis2: { vae: 2 },
      VaeDecodeTextureTrellis: { vae: 2 },
      Wan22FunControlToVideo: { vae: 3 },
      Wan22ImageToVideoLatent: { vae: 2 },
      WanAnimate2ToVideo: { vae: 2 },
      WanCameraImageToVideo: { vae: 4 },
      WanFirstLastFrameToVideo: { vae: 8 },
      WanFunControlToVideo: { vae: 2 },
      WanFunInpaintToVideo: { vae: 4 },
      WanHuMoImageToVideo: { vae: 2 },
      WanImageToVideo: { vae: 16 },
      WanMoveTrackToVideo: { vae: 2 },
      WanSCAILToVideo: { vae: 3 },
      WanTrackToVideo: { vae: 2 },
      WanVaceToVideo: { vae: 9 },
      ZImageFunControlnet: { vae: 2 }
    }
  },
  VAELoaderKJ: {
    "0": {
      LTX2SamplingPreviewOverride: { vae: 5 },
      LTXAddVideoICLoRAGuide: { vae: 2 },
      LTXDirector: { audio_vae: 2 },
      LTXVAudioVAEDecode: { audio_vae: 6 },
      LTXVAudioVAEEncode: { audio_vae: 2 },
      LTXVEmptyLatentAudio: { audio_vae: 2 },
      LTXVLatentUpsampler: { vae: 5 },
      ModelPreviewOverrideKJ: { vae: 2 },
      VAEDecode: { vae: 4 }
    }
  },
  VHS_BatchManager: { "0": { VHS_LoadVideo: { meta_batch: 2 }, VHS_VideoCombine: { meta_batch: 2 } } },
  VHS_LoadAudioUpload: { "0": { CreateVideo: { audio: 2 }, VHS_VideoCombine: { audio: 2 } } },
  VHS_LoadImagesPath: { "0": { ImageScale: { image: 2 }, PreviewImage: { images: 3 } } },
  VHS_LoadVideo: {
    "0": {
      AddSubtitlesToVideo: { images: 2 },
      DWPreprocessor: { image: 2 },
      DrawMaskOnImage: { image: 3 },
      GetImageSizeAndCount: { image: 9 },
      ImageBlur: { image: 2 },
      ImageConcatMulti: { image_4: 2 },
      ImageFromBatch: { image: 3 },
      ImageResizeKJ: { image: 4 },
      ImageResizeKJv2: { image: 4 },
      ImageScaleBy: { image: 4 },
      ImageUpscaleWithModel: { image: 2 },
      "LayerUtility: ImageScaleByAspectRatio V2": { image: 2 },
      PointsEditor: { bg_image: 2 },
      Sam2Segmentation: { image: 2 },
      VAEEncode: { pixels: 2 },
      VHS_VideoCombine: { images: 3 }
    },
    "1": { WanVideoVACEStartToEndFrame: { num_frames: 2 } },
    "2": { VHS_VideoCombine: { audio: 11 } },
    "3": {
      VHS_VideoInfo: { video_info: 8 },
      VHS_VideoInfoLoaded: { video_info: 4 },
      VHS_VideoInfoSource: { video_info: 5 }
    }
  },
  VHS_LoadVideoPath: {
    "0": {
      ImageFromBatch: { image: 3 },
      ImageResizeKJv2: { image: 2 },
      ImageScale: { image: 2 },
      VAEEncode: { pixels: 2 },
      VHS_VideoCombine: { images: 2 }
    },
    "2": { VHS_VideoCombine: { audio: 5 } },
    "3": { VHS_VideoInfo: { video_info: 2 }, VHS_VideoInfoLoaded: { video_info: 2 } }
  },
  VHS_VideoCombine: {
    "0": {
      VHS_PruneOutputs: { filenames: 3 },
      VHS_SelectFilename: { filenames: 4 },
      "easy forLoopEnd": { initial_value1: 2 }
    }
  },
  VHS_VideoInfo: { "0": { VHS_VideoCombine: { frame_rate: 6 } }, "5": { VHS_VideoCombine: { frame_rate: 3 } } },
  VHS_VideoInfoLoaded: { "0": { VHS_VideoCombine: { frame_rate: 4 } } },
  VHS_VideoInfoSource: { "0": { VHS_VideoCombine: { frame_rate: 3 } } },
  VOSR2ModelLoader: { "0": { VOSR2Upscale: { model: 2 } } },
  VOSR2Upscale: { "0": { SaveImage: { images: 2 } } },
  VSRDecode: { "0": { CreateVideo: { images: 3 } } },
  VaeDecodeShapeTrellis: {
    "0": { BakeTextureFromVoxel: { reference_mesh: 2 }, GetMeshInfo: { mesh: 2 } },
    "1": { VaeDecodeTextureTrellis: { shape_subdivides: 2 } }
  },
  VaeDecodeStructureTrellis2: { "0": { Trellis2ShapeStage: { voxel: 2 }, VoxelToMesh: { voxel: 2 } } },
  VaeDecodeTextureTrellis: { "0": { BakeTextureFromVoxel: { voxel_colors: 2 }, PaintMesh: { voxel_colors: 2 } } },
  VedaSparseAttention: { "0": { BasicGuider: { model: 2 } } },
  "Video Slice": {
    "0": { ByteDance2ReferenceNodeV2: { "model.reference_videos.video_0": 2 }, GetVideoComponents: { video: 9 } }
  },
  VideoDepthAnythingProcess: { "0": { VideoDepthAnythingOutput: { depths: 2 } } },
  VideoTemporalCrop: { "0": { GetVideoComponents: { video: 2 } } },
  VoxelToMesh: { "0": { MeshToFile3D: { mesh: 2 }, SaveGLB: { mesh: 4 } } },
  Wan22ImageToVideoLatent: { "0": { KSampler: { latent_image: 2 } } },
  Wan3ReferenceToVideoApi: { "0": { SaveVideo: { video: 2 } } },
  WanAnimate2Cache: { "0": { BasicScheduler: { model: 2 }, ModelSamplingSD3: { model: 2 } } },
  WanAnimate2ToVideo: {
    "0": { SamplerCustom: { positive: 2 } },
    "1": { SamplerCustom: { negative: 2 } },
    "2": { SamplerCustom: { latent_image: 2 } },
    "3": { TrimVideoLatent: { trim_amount: 2 } }
  },
  WanCameraEmbedding: {
    "0": { WanCameraImageToVideo: { camera_conditions: 4 } },
    "1": { WanCameraImageToVideo: { width: 4 } },
    "2": { WanCameraImageToVideo: { height: 4 } },
    "3": { WanCameraImageToVideo: { length: 4 } }
  },
  WanCameraImageToVideo: {
    "0": { KSampler: { positive: 3 } },
    "1": { KSampler: { negative: 3 } },
    "2": { KSampler: { latent_image: 3 } }
  },
  WanFirstLastFrameToVideo: {
    "0": { KSampler: { positive: 2 }, KSamplerAdvanced: { positive: 5 } },
    "1": { KSampler: { negative: 2 }, KSamplerAdvanced: { negative: 5 } },
    "2": { KSampler: { latent_image: 2 }, KSamplerAdvanced: { latent_image: 5 } }
  },
  WanFunControlToVideo: {
    "0": { KSampler: { positive: 2 } },
    "1": { KSampler: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  WanFunInpaintToVideo: {
    "0": { KSampler: { positive: 3 } },
    "1": { KSampler: { negative: 3 } },
    "2": { KSampler: { latent_image: 3 } }
  },
  WanHuMoImageToVideo: {
    "0": { KSampler: { positive: 2 } },
    "1": { KSampler: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  WanImageToVideo: {
    "0": { KSampler: { positive: 6 }, KSamplerAdvanced: { positive: 5 } },
    "1": { KSampler: { negative: 6 }, KSamplerAdvanced: { negative: 5 } },
    "2": {
      KSampler: { latent_image: 6 },
      KSamplerAdvanced: { latent_image: 5 },
      SamplerCustomAdvanced: { latent_image: 2 }
    }
  },
  WanImageToVideoApi: { "0": { SaveVideo: { video: 2 } } },
  WanMoveTrackToVideo: {
    "0": { KSampler: { positive: 2 } },
    "1": { KSampler: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  WanSCAILToVideo: {
    "0": { SamplerCustom: { positive: 2 } },
    "1": { SamplerCustom: { negative: 2 } },
    "2": { SamplerCustom: { latent_image: 2 } }
  },
  WanTextToVideoApi: { "0": { SaveVideo: { video: 2 } } },
  WanTrackToVideo: {
    "0": { KSampler: { positive: 2 } },
    "1": { KSampler: { negative: 2 } },
    "2": { KSampler: { latent_image: 2 } }
  },
  WanVaceToVideo: {
    "0": { KSampler: { positive: 8 } },
    "1": { KSampler: { negative: 8 } },
    "2": { KSampler: { latent_image: 8 } },
    "3": { TrimVideoLatent: { trim_amount: 9 } }
  },
  WanVideoATITracks: { "0": { WanVideoSampler: { model: 2 } } },
  WanVideoATITracksVisualize: { "0": { VHS_VideoCombine: { images: 2 } } },
  WanVideoAddControlEmbeds: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoAddFantasyPortrait: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoAddFlashVSRInput: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoAddLynxEmbeds: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoAddMTVMotion: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoAddOneToAllExtendEmbeds: {
    "0": { WanVideoAddOneToAllPoseEmbeds: { embeds: 2 } },
    "1": { WanVideoAddOneToAllPoseEmbeds: { pose_images: 2 } }
  },
  WanVideoAddOneToAllPoseEmbeds: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoAddOneToAllReferenceEmbeds: {
    "0": { WanVideoAddOneToAllExtendEmbeds: { embeds: 2 }, WanVideoAddOneToAllPoseEmbeds: { embeds: 2 } }
  },
  WanVideoAddPusaNoise: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoAddSCAILReferenceEmbeds: { "0": { WanVideoAddSCAILPoseEmbeds: { embeds: 2 } } },
  WanVideoAddStandInLatent: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoAddSteadyDancerEmbeds: { "0": { WanVideoSamplerSettings: { image_embeds: 2 } } },
  WanVideoAddTTMLatents: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoAddWanMoveTracks: {
    "0": { WanVideoSampler: { image_embeds: 2 } },
    "1": { WanVideoWanDrawWanMoveTracks: { tracks: 2 } }
  },
  WanVideoAnimateEmbeds: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoBlockSwap: {
    "0": { WanVideoModelLoader: { block_swap_args: 4 }, WanVideoSetBlockSwap: { block_swap_args: 3 } }
  },
  WanVideoClipVisionEncode: {
    "0": {
      WanVideoAddSCAILReferenceEmbeds: { clip_embeds: 2 },
      WanVideoAddSteadyDancerEmbeds: { clip_vision_embeds: 3 },
      WanVideoAnimateEmbeds: { clip_embeds: 2 },
      WanVideoImageToVideoEncode: { clip_embeds: 3 },
      WanVideoImageToVideoMultiTalk: { clip_embeds: 2 },
      WanVideoImageToVideoSkyreelsv3_audio: { clip_embeds: 2 }
    }
  },
  WanVideoContextOptions: {
    "0": { WanVideoSampler: { context_options: 2 }, WanVideoSamplerSettings: { context_options: 2 } }
  },
  WanVideoControlEmbeds: {
    "0": {
      WanVideoEmptyEmbeds: { control_embeds: 2 },
      WanVideoImageToVideoEncode: { control_embeds: 3 },
      WanVideoSampler: { image_embeds: 2 }
    }
  },
  WanVideoControlnet: { "0": { WanVideoSampler: { model: 2 } } },
  WanVideoControlnetLoader: { "0": { WanVideoControlnet: { controlnet: 2 } } },
  WanVideoDecode: {
    "0": {
      GetImageRangeFromBatch: { images: 3 },
      GetImageSizeAndCount: { image: 4 },
      ImageBatchExtendWithOverlap: { new_images: 2 },
      ImageConcatMulti: { image_1: 2, image_2: 3 },
      VHS_VideoCombine: { images: 6 },
      WanVideoATITracksVisualize: { images: 2 },
      WanVideoImageToVideoSkyreelsv3_audio: { reference_video: 2 },
      WanVideoWanDrawWanMoveTracks: { images: 2 }
    }
  },
  WanVideoDecodeOviAudio: { "0": { VHS_VideoCombine: { audio: 2 } } },
  WanVideoDiffusionForcingSampler: { "0": { WanVideoDecode: { samples: 2 } } },
  WanVideoEmptyEmbeds: {
    "0": {
      WanVideoAddFlashVSRInput: { embeds: 2 },
      WanVideoAddLynxEmbeds: { embeds: 2 },
      WanVideoAddOneToAllReferenceEmbeds: { embeds: 2 },
      WanVideoAddSCAILReferenceEmbeds: { embeds: 2 },
      WanVideoAddStandInLatent: { embeds: 2 },
      WanVideoDiffusionForcingSampler: { image_embeds: 2 },
      WanVideoSampler: { image_embeds: 4 }
    }
  },
  WanVideoEmptyMMAudioLatents: { "0": { WanVideoSampler: { samples: 2 } } },
  WanVideoEncode: {
    "0": {
      GetLatentSizeAndCount: { latent: 2 },
      ReplaceVideoLatentFrames: { source: 2 },
      WanVideoAddControlEmbeds: { latents: 2 },
      WanVideoAddOneToAllExtendEmbeds: { prev_latents: 2 },
      WanVideoAddStandInLatent: { ip_image_latent: 2 },
      WanVideoAddSteadyDancerEmbeds: { pose_latents_positive: 3 },
      WanVideoAddTTMLatents: { reference_latents: 2 },
      WanVideoControlEmbeds: { latents: 4 },
      WanVideoDiffusionForcingSampler: { prefix_samples: 2 },
      WanVideoEmptyEmbeds: { extra_latents: 2 },
      WanVideoLongCatAvatarExtendEmbeds: { prev_latents: 2, ref_latent: 2 },
      WanVideoPhantomEmbeds: { phantom_latent_1: 2, phantom_latent_2: 2 },
      WanVideoReCamMasterCameraEmbed: { latents: 2 },
      WanVideoReCamMasterDefaultCamera: { latents: 2 },
      WanVideoSampler: { samples: 3 },
      WanVideoUniLumosEmbeds: { background_latents: 2, foreground_latents: 2 }
    }
  },
  WanVideoEnhanceAVideo: { "0": { WanVideoSampler: { feta_args: 2 } } },
  WanVideoExperimentalArgs: {
    "0": { WanVideoDiffusionForcingSampler: { experimental_args: 2 }, WanVideoSampler: { experimental_args: 3 } }
  },
  WanVideoExtraModelSelect: {
    "0": { WanVideoExtraModelSelect: { prev_model: 2 }, WanVideoModelLoader: { extra_model: 2 } }
  },
  WanVideoFlashVSRDecoderLoader: { "0": { WanVideoDecode: { vae: 2 } } },
  WanVideoFunCameraEmbeds: { "0": { WanVideoImageToVideoEncode: { control_embeds: 2 } } },
  WanVideoImageToVideoEncode: {
    "0": {
      WanVideoAddControlEmbeds: { embeds: 2 },
      WanVideoAddFantasyPortrait: { embeds: 2 },
      WanVideoAddMTVMotion: { embeds: 2 },
      WanVideoAddSteadyDancerEmbeds: { embeds: 3 },
      WanVideoAddTTMLatents: { embeds: 2 },
      WanVideoAddWanMoveTracks: { image_embeds: 2 },
      WanVideoSampler: { image_embeds: 5 }
    }
  },
  WanVideoImageToVideoMultiTalk: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoLoraSelect: {
    "0": { WanVideoLoraSelect: { prev_lora: 3 }, WanVideoModelLoader: { lora: 3 }, WanVideoSetLoRAs: { lora: 5 } }
  },
  WanVideoLoraSelectMulti: { "0": { WanVideoModelLoader: { lora: 3 }, WanVideoSetLoRAs: { lora: 3 } } },
  WanVideoModelLoader: {
    "0": {
      WanVideoDiffusionForcingSampler: { model: 2 },
      WanVideoSampler: { model: 7 },
      WanVideoSetBlockSwap: { model: 3 },
      WanVideoSetLoRAs: { model: 3 },
      WanVideoTextEncode: { model_to_offload: 4 }
    }
  },
  WanVideoOviCFG: { "0": { WanVideoSampler: { text_embeds: 2 } } },
  WanVideoPassImagesFromSamples: { "0": { VHS_VideoCombine: { images: 2 } } },
  WanVideoPhantomEmbeds: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoReCamMasterCameraEmbed: {
    "0": { WanVideoSampler: { image_embeds: 2 } },
    "1": { ReCamMasterPoseVisualizer: { camera_poses: 2 } }
  },
  WanVideoReCamMasterDefaultCamera: { "0": { WanVideoReCamMasterCameraEmbed: { camera_poses: 2 } } },
  WanVideoSLG: { "0": { WanVideoDiffusionForcingSampler: { slg_args: 2 }, WanVideoSampler: { slg_args: 3 } } },
  WanVideoSampler: {
    "0": {
      WanVideoDecode: { samples: 8 },
      WanVideoDecodeOviAudio: { samples: 2 },
      WanVideoPassImagesFromSamples: { samples: 2 },
      WanVideoSampler: { samples: 5 }
    },
    "1": { WanVideoDecode: { samples: 3 } }
  },
  WanVideoSamplerFromSettings: { "0": { WanVideoDecode: { samples: 2 } } },
  WanVideoSamplerSettings: { "0": { WanVideoSamplerFromSettings: { sampler_inputs: 2 } } },
  WanVideoScheduler: { "3": { WanVideoSamplerSettings: { scheduler: 2 } } },
  WanVideoSetBlockSwap: { "0": { WanVideoSetLoRAs: { model: 3 } } },
  WanVideoSetLoRAs: { "0": { WanVideoSampler: { model: 4 }, WanVideoSamplerSettings: { model: 2 } } },
  WanVideoSigmaToStep: { "0": { WanVideoScheduler: { end_step: 2 } } },
  WanVideoTeaCache: { "0": { WanVideoSampler: { cache_args: 2, teacache_args: 2 } } },
  WanVideoTextEmbedBridge: { "0": { WanVideoDiffusionForcingSampler: { text_embeds: 2 } } },
  WanVideoTextEncode: { "0": { WanVideoSampler: { text_embeds: 8 } } },
  WanVideoTextEncodeCached: {
    "0": { WanVideoApplyNAG: { original_text_embeds: 2 }, WanVideoSamplerSettings: { text_embeds: 2 } },
    "1": { WanVideoApplyNAG: { nag_text_embeds: 2 } }
  },
  WanVideoTorchCompileSettings: { "0": { WanVideoModelLoader: { compile_args: 7 } } },
  WanVideoUniLumosEmbeds: { "0": { WanVideoSampler: { image_embeds: 2 } } },
  WanVideoVACEEncode: { "0": { WanVideoSampler: { image_embeds: 4 } } },
  WanVideoVACEModelSelect: { "0": { WanVideoModelLoader: { vace_model: 3 } } },
  WanVideoVACEStartToEndFrame: {
    "0": { GetImageSizeAndCount: { image: 4 }, PreviewImage: { images: 4 } },
    "1": { MaskPreview: { mask: 2 }, WanVideoVACEEncode: { input_masks: 4 } }
  },
  WanVideoVAELoader: {
    "0": {
      HuMoEmbeds: { vae: 2 },
      MochaEmbeds: { vae: 2 },
      WanVideoAddLynxEmbeds: { vae: 2 },
      WanVideoAddOneToAllReferenceEmbeds: { vae: 2 },
      WanVideoAddSCAILPoseEmbeds: { vae: 2 },
      WanVideoAddSCAILReferenceEmbeds: { vae: 2 },
      WanVideoAnimateEmbeds: { vae: 2 },
      WanVideoDecode: { vae: 9 },
      WanVideoEncode: { vae: 5 },
      WanVideoImageToVideoEncode: { vae: 6 },
      WanVideoImageToVideoMultiTalk: { vae: 2 },
      WanVideoImageToVideoSkyreelsv3_audio: { vae: 2 },
      WanVideoVACEEncode: { vae: 3 }
    }
  },
  WanVideoWanDrawWanMoveTracks: { "0": { VHS_VideoCombine: { images: 2 } } },
  WavespeedImageUpscaleNode: { "0": { ImageCompare: { image_b: 2 }, SaveImage: { images: 2 } } },
  WhisperModelLoader: { "0": { HuMoEmbeds: { whisper_model: 2 } } },
  WidgetToString: { "0": { AddLabel: { text: 2 } } },
  YuE2GenerateMusic: {
    "0": { ConditioningZeroOut: { conditioning: 3 }, KSampler: { positive: 3 } },
    "1": { EmptyYuE2LatentAudio: { seconds: 3 }, PreviewAny: { source: 2 } }
  },
  "[Comfy3D] CRM CCMs MVDiffusion Model": { "0": { SaveImage: { images: 2 } } },
  "[Comfy3D] CRM Images MVDiffusion Model": { "0": { SaveImage: { images: 2 } } },
  "[Comfy3D] CharacterGen Reconstruction Model": { "0": { "[Comfy3D] Switch Mesh Axis": { mesh: 2 } } },
  "[Comfy3D] Convert 3DGS to Mesh with NeRF and Marching Cubes": { "0": { "[Comfy3D] Save 3D Mesh": { mesh: 2 } } },
  "[Comfy3D] Convolutional Reconstruction Model": { "0": { "[Comfy3D] Switch Mesh Axis": { mesh: 2 } } },
  "[Comfy3D] Craftsman Shape Diffusion Model": { "0": { "[Comfy3D] Save 3D Mesh": { mesh: 2 } } },
  "[Comfy3D] ExplicitTarget Color Projection": { "0": { "[Comfy3D] Save 3D Mesh": { mesh: 2 } } },
  "[Comfy3D] ExplicitTarget Mesh Optimization": {
    "0": { "[Comfy3D] Fast Clean Mesh": { mesh: 2 }, "[Comfy3D] Save 3D Mesh": { mesh: 2 } }
  },
  "[Comfy3D] Fast Clean Mesh": {
    "0": { "[Comfy3D] ExplicitTarget Color Projection": { mesh: 2 }, "[Comfy3D] Save 3D Mesh": { mesh: 2 } }
  },
  "[Comfy3D] Fast Normal Maps To Mesh": { "0": { "[Comfy3D] Save 3D Mesh": { mesh: 2 } } },
  "[Comfy3D] Fitting Mesh With Multiview Images": { "0": { "[Comfy3D] Save 3D Mesh": { mesh: 2 } } },
  "[Comfy3D] FlexiCubes MVS": { "0": { "[Comfy3D] Save 3D Mesh": { mesh: 2 } } },
  "[Comfy3D] Gaussian Splatting Orbit Renderer": { "1": { MaskToImage: { mask: 2 } } },
  "[Comfy3D] Get Masks From Normal Maps": {
    "0": { MaskToImage: { mask: 2 }, "[Comfy3D] Rotate Normal Maps Horizontally": { normal_masks: 2 } }
  },
  "[Comfy3D] Instant NGP": { "0": { "[Comfy3D] Save 3D Mesh": { mesh: 2 } } },
  "[Comfy3D] InstantMesh Reconstruction Model": { "0": { "[Comfy3D] Switch Mesh Axis": { mesh: 2 } } },
  "[Comfy3D] Large Multiview Gaussian Model": { "0": { "[Comfy3D] Switch 3DGS Axis": { gs_ply: 2 } } },
  "[Comfy3D] Load 3D Mesh": { "0": { "[Comfy3D] Save 3D Mesh": { mesh: 2 } } },
  "[Comfy3D] Load CRM MVDiffusion Model": {
    "0": {
      "[Comfy3D] CRM CCMs MVDiffusion Model": { crm_mvdiffusion_sampler: 2 },
      "[Comfy3D] CRM Images MVDiffusion Model": { crm_mvdiffusion_sampler: 2 }
    }
  },
  "[Comfy3D] Load CharacterGen MVDiffusion Model": {
    "0": { "[Comfy3D] CharacterGen MVDiffusion Model": { character_mv_gen_pipe: 2 } }
  },
  "[Comfy3D] Load CharacterGen Reconstruction Model": {
    "0": { "[Comfy3D] CharacterGen Reconstruction Model": { character_lrm_pipe: 2 } }
  },
  "[Comfy3D] Load Convolutional Reconstruction Model": {
    "0": { "[Comfy3D] Convolutional Reconstruction Model": { crm_model: 2 } }
  },
  "[Comfy3D] Load Craftsman Shape Diffusion Model": {
    "0": { "[Comfy3D] Craftsman Shape Diffusion Model": { craftsman_model: 2 } }
  },
  "[Comfy3D] Load Diffusers Pipeline": {
    "0": {
      "[Comfy3D] Era3D MVDiffusion Model": { era3d_pipe: 2 },
      "[Comfy3D] Load Unique3D Custom UNet": { pipe: 2 },
      "[Comfy3D] MVDream Model": { mvdream_pipe: 2 },
      "[Comfy3D] Set Diffusers Pipeline Scheduler": { pipe: 2 },
      "[Comfy3D] Wonder3D MVDiffusion Model": { mvdiffusion_pipe: 2 }
    }
  },
  "[Comfy3D] Load InstantMesh Reconstruction Model": {
    "0": { "[Comfy3D] InstantMesh Reconstruction Model": { lrm_model: 2 } }
  },
  "[Comfy3D] Load Large Multiview Gaussian Model": {
    "0": { "[Comfy3D] Large Multiview Gaussian Model": { lgm_model: 2 } }
  },
  "[Comfy3D] Load Unique3D Custom UNet": { "0": { "[Comfy3D] Set Diffusers Pipeline Scheduler": { pipe: 2 } } },
  "[Comfy3D] Resize Image Foreground": { "0": { PreviewImage: { images: 2 } } },
  "[Comfy3D] Rotate Normal Maps Horizontally": { "0": { SaveImage: { images: 2 } } },
  "[Comfy3D] Save 3D Mesh": { "0": { "[Comfy3D] Preview 3DMesh": { mesh_file_path: 2 } } },
  "[Comfy3D] Save 3DGS": { "0": { "[Comfy3D] Preview 3DGS": { gs_file_path: 2 } } },
  "[Comfy3D] Set Diffusers Pipeline Scheduler": {
    "0": {
      "[Comfy3D] Set Diffusers Pipeline State Dict": { pipe: 2 },
      "[Comfy3D] Unique3D MVDiffusion Model": { unique3d_pipe: 2 }
    }
  },
  "[Comfy3D] Set Diffusers Pipeline State Dict": {
    "0": { "[Comfy3D] Zero123Plus Diffusion Model": { zero123plus_pipe: 2 } }
  },
  "[Comfy3D] Stack Orbit Camera Poses": {
    "2": { StableZero123_Conditioning: { elevation: 2 } },
    "3": { StableZero123_Conditioning: { azimuth: 2 } }
  },
  "[Comfy3D] Switch 3DGS Axis": { "0": { "[Comfy3D] Save 3DGS": { gs_ply: 2 } } },
  "[Comfy3D] Switch Mesh Axis": { "0": { "[Comfy3D] Save 3D Mesh": { mesh: 2 } } },
  "[Comfy3D] Unique3D MVDiffusion Model": { "0": { ImageUpscaleWithModel: { image: 2 }, SaveImage: { images: 2 } } },
  "easy batchAnything": { "0": { "easy forLoopEnd": { initial_value1: 3 } } },
  "easy forLoopStart": {
    "0": { "easy forLoopEnd": { flow: 8 } },
    "2": { ImageBatchExtendWithOverlap: { source_images: 2 }, "easy batchAnything": { any_1: 2 } }
  },
  "easy ifElse": { "0": { VHS_VideoCombine: { images: 2 } } },
  "easy int": { "0": { "MathExpression|pysssss": { b: 2 } } },
  "easy seed": {
    "0": { KSamplerAdvanced: { noise_seed: 4 }, RandomNoise: { noise_seed: 2 }, "easy mathInt": { a: 2 } }
  },
  "pi-Flow Scheduler": { "0": { SamplerCustomAdvanced: { sigmas: 2 } } },
  "ttN text": { "0": { CLIPTextEncode: { text: 2 } } }
}
