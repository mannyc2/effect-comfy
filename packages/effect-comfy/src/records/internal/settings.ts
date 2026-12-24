/**
 * The settings of ComfyUI's own nodes that are chosen from a list: by input
 * name, the choices ComfyUI ships, such as the samplers. A record shows a text
 * only when it is one of them for its input, since a text from any other list,
 * a custom node's or one a person typed, may be something they wrote.
 *
 * `test/recorded/RecordSettings.test.ts` checks the table against each
 * recorded ComfyUI, and says what to add for a new version. Left out are the
 * lists of files, which hold what a person has, the names that are also a free
 * text in another of ComfyUI's nodes (`style`, `system_prompt`), and
 * `class_name`, the things to look for in a picture.
 */
import { Option, Record, String } from "effect"

const choices: Record.ReadonlyRecord<string, string> = {
  add_noise: "disable|enable",
  algorithm: "LoHa|LoKr|LoRA|OFT|basic|lottes|surface net",
  align: "center|left|right",
  aspect_ratio:
    "16:9 (Widescreen)|1:1 (Square)|21:9 (Ultrawide)|2:3 (Portrait Photo)|3:2 (Photo)|3:4 (Portrait Standard)|4:3 (Standard)|9:16 (Portrait Widescreen)",
  attention: "pytorch attention",
  axis: "diagonal|horizontal|vertical",
  backend: "cudagraphs|inductor",
  bit_depth: "auto",
  blend: "average|median|window",
  blend_mode:
    "color|color-burn|color-dodge|darken|difference|divide|exclusion|grain-extract|grain-merge|hard-light|hard-mix|hue|lighten|linear-burn|linear-dodge|linear-light|luminosity|multiply|normal|overlay|pin-light|saturation|screen|soft-light|soft_light|subtract|vivid-light",
  camera_pose: "Anti Clockwise (ACW)|ClockWise (CW)|Pan Down|Pan Left|Pan Right|Pan Up|Static|Zoom In|Zoom Out",
  camera_translation: "absolute|centered|off",
  camera_type: "orthographic|perspective",
  channel: "alpha|blue|green|red",
  chroma_subsampling: "420|422|444|auto|none",
  chunking_mode: "auto|manual",
  codec: "auto|av1|h264|none|prores|vp9",
  "codec.encoding": "auto|re-encode",
  color_correction_method: "adain|lab|none|wavelet",
  color_space: "HDR|HDR PQ|sRGB",
  connections: "all|custom|fill",
  context_schedule: "batched|looped_uniform|standard_static|standard_uniform",
  crop: "center|disabled|none",
  destination: "HDR|HDR ACEScct|HDR LogC3|HDR PQ|linear|linear ACEScg|sRGB",
  detector_variant: "both|full|short",
  device: "auto|cpu|default|gpu|off",
  dim: "-t|-x|-y|t|x|y",
  direction: "after|before|bidirectional|down|forward|left|right|up",
  dither: "bayer-16|bayer-2|bayer-4|bayer-8|floyd-steinberg|none",
  downscale_method: "area|bicubic|bilinear|bislerp|nearest-exact",
  dtype: "bf16|default|fp16|fp32|int4|int8",
  edit_format: "Moss-Image-Edit|ai-toolkit|ai-toolkit (kv_cache off)",
  empty_padding: "empty_prompt|none",
  existing_lora: "[None]",
  extra_views: "off|on",
  flip_method: "x-axis: vertically|y-axis: horizontally",
  folder: "3d",
  format: "auto|avif|bvh|csv|exr|flac|glb|json|ksplat|md|mkv|mov|mp3|mp4|opus|ply|png|spz|txt|webm",
  "format.bit_depth": "10-bit YUV420|16-bit|16-bit float|32-bit float|8-bit|8-bit YUV420|auto",
  "format.channels": "RGB (3 channels)|RGBA (4 channels)|auto|grayscale (1 channel)",
  "format.codec": "auto|av1|h264|prores",
  "format.codec.encoding": "auto|re-encode",
  "format.input_color_space": "HDR|HDR PQ|linear|linear ACEScg|sRGB",
  "format.mesh_style": "body_mesh|bones_only|openpose|scail",
  "format.mesh_style.bone_vis": "octahedrons|off",
  "format.mesh_style.bone_vis.bone_vis_color": "rainbow_y|white",
  "format.mesh_style.face_style": "disabled|eyes_mouth|full",
  "format.mesh_style.shader": "default|rainbow|rainbow_face_normal|rainbow_face_semantic",
  "format.quality": "128k|192k|320k|64k|96k|V0",
  "format.save_mode": "animated|still images",
  "format.units": "cm|m",
  fuse_method: "flat|overlap-linear|pyramid|relative",
  guidance_type: "custom|v1 (concat)|v2 (replace)",
  interpolation: "area|bicubic|bilinear|constant|ease_in|ease_in_out|ease_out|lanczos|linear|nearest-exact",
  keep_aspect: "pad|stretch",
  keyscale:
    "A major|A minor|A# major|A# minor|Ab major|Ab minor|B major|B minor|Bb major|Bb minor|C major|C minor|C# major|C# minor|D major|D minor|D# major|D# minor|Db major|Db minor|E major|E minor|Eb major|Eb minor|F major|F minor|F# major|F# minor|G major|G minor|G# major|G# minor|Gb major|Gb minor",
  language:
    "ar|az|bg|bn|ca|cs|da|de|el|en|es|fa|fi|fr|he|hi|hr|ht|hu|id|is|it|ja|ko|la|lt|ms|ne|nl|no|pa|pl|pt|ro|ru|sa|sk|sr|sv|sw|ta|te|th|tl|tr|uk|unknown|ur|vi|yue|zh",
  latent_format: "flux|qwenimage|sd3|sdxl",
  lora_dtype: "bf16|fp32",
  lora_type: "full_diff|standard",
  loss_function: "Huber|L1|MSE|SmoothL1",
  merge_method: "add|mean|multiply|subtract",
  method: "default|fastest|gaussian|histogram|mkl_lab|reinhard_lab|savgol|slowest|wavelet",
  missing_frame_fallback: "empty|interpolate|previous",
  mode: "ADD|All Groups|All Matches|Both|CLEAR|Capitalize|DARKEN|DST|DST_ATOP|DST_IN|DST_OUT|DST_OVER|Ends With|Equal|First Group|First Match|For|LIGHTEN|Left|List|MULTIPLY|OVERLAY|Right|SCREEN|SRC|SRC_ATOP|SRC_IN|SRC_OUT|SRC_OVER|Starts With|Title Case|UPPERCASE|XOR|auto|create state|depth|euler_xyz|full|increment|load state|look_at|lowercase|melody|mono|multiview|normal|orbit|overwrite|quaternion|simple|single_speaker|solid|texture|two_speakers|vertex colors|world normal",
  "mode.pose_method": "cam_dec|ray_pose",
  "mode.ref_view_strategy": "first|middle|saddle_balanced|saddle_sim_range",
  model_type: "Chroma|FLUX|SD1|SDXL|SVD|Wan",
  mtp: "2|3|4|5|auto|off|tree2s1|tree2s2|tree3s1|tree4s1m8",
  noise_device: "cpu|gpu",
  operation: "add|and|bottom_hat|close|dilate|erode|gradient|multiply|open|or|subtract|top_hat|xor",
  optimizer: "Adam|AdamW|RMSprop|SGD",
  output: "confidence|depth|depth_colored|mask|normal_directx|normal_opengl|sky_mask",
  "output.normalization": "min_max|raw|v2_style",
  padding_color: "black|white",
  padding_style: "color|mirror image",
  padding_type: "pad by multiplier|pad dimensions|pad to multiple",
  passes: "2|4|ramp_2_4|ramp_2_4_8",
  pattern: "single_shift|symmetric",
  placement_mode: "midpoint|qem",
  poles: "bottom|none|top|top and bottom",
  position: "bottom|top",
  prediction: "albedo|depth|normals",
  quality: "128k|192k|320k|64k|96k|V0",
  ref_image_size: "match|max",
  reference_latents_method:
    "index|index_timestep_zero|index_timestep_zero_isolated|index_timestep_zero_text_start|offset|uxo/uno",
  regions: "all|custom",
  render_style: "clay|color|depth|mesh|normal|openpose_2d|openpose_3d|scail|silhouette",
  "render_style.face_style": "disabled|eyes_mouth|full",
  "render_style.hand_style": "disabled|dwpose|openpose",
  "render_style.region": "full_body|hands_only",
  "render_style.shader": "default|depth|normals|rainbow|rainbow_face_normal|rainbow_face_semantic",
  resize_method: "lower_bound_resize|upper_bound_resize",
  resize_type:
    "match size|scale by multiplier|scale dimensions|scale height|scale longer dimension|scale shorter dimension|scale to multiple|scale total pixels|scale width|stretch to multiple",
  "resize_type.crop": "center|disabled",
  resolution: "1024|1536|32|512|64|keep resolution|resize",
  return_with_leftover_noise: "disable|enable",
  rotation: "180 degrees|270 degrees|90 degrees|none",
  sampler_name:
    "cfgpp_ud10_ab|ddim|ddpm|deis|dpm_2|dpm_2_ancestral|dpm_adaptive|dpm_fast|dpmpp_2m|dpmpp_2m_cfg_pp|dpmpp_2m_sde|dpmpp_2m_sde_gpu|dpmpp_2m_sde_heun|dpmpp_2m_sde_heun_gpu|dpmpp_2s_ancestral|dpmpp_2s_ancestral_cfg_pp|dpmpp_3m_sde|dpmpp_3m_sde_gpu|dpmpp_sde|dpmpp_sde_gpu|er_sde|euler|euler_ancestral|euler_ancestral_cfg_pp|euler_cfg_pp|exp_heun_2_x0|exp_heun_2_x0_sde|gradient_estimation|gradient_estimation_cfg_pp|heun|heunpp2|ipndm|ipndm_v|lcm|lms|res_multistep|res_multistep_ancestral|res_multistep_ancestral_cfg_pp|res_multistep_cfg_pp|sa_solver|sa_solver_pece|seeds_2|seeds_3|uni_pc|uni_pc_bh2",
  sampling:
    "cosmos_rflow|edm|edm_playground_v2.5|eps|flow|img_to_img|img_to_img_flow|img_to_img_velocity|lcm|v_prediction|x0",
  sampling_mode: "off|on",
  scale_method: "area|bicubic|bilinear|lanczos|nearest-exact",
  scheduler: "beta|ddim_uniform|exponential|karras|kl_optimal|linear_quadratic|normal|sgm_uniform|simple",
  seed_behavior: "fixed|random",
  segmenter: "adaptive|pec",
  selection: "sla|sol-attn|spark-attn|vsa",
  set_cond_area: "default|mask bounds",
  sign_mode: "sdf|solid|udf",
  sink_conditioning: "exact_kv|exact_kv_and_rows|off|text_and_audio",
  size_mode: "custom|from_input",
  solver_type: "ER-SDE|ODE|Reverse-time SDE|heun|midpoint|phi_1|phi_2",
  sort_by: "area|left_to_right|none",
  source: "HDR|HDR ACEScct|HDR LogC3|HDR PQ|linear|linear ACEScg|sRGB",
  source_stats: "per_frame|target_frame|uniform",
  spacing: "cosine|linear|sine",
  spacing_color: "black|blue|green|red|white",
  strategy: "head|random|tail|uniform",
  strength_type: "attn_bias|multiply",
  task: "count_box|count_point|detection|freeform|image|image thinking|interleave|ocr|ocr_grounding|point|referring|segmentation|self-correction|visual_prompt",
  timesignature: "2|3|4|6",
  training_dtype: "bf16|fp32|none",
  type: "ace|auto|boogu|canny/lineart/anime_lineart/mlsd|chroma|cogvideox|cosmos|depth|fibo2|flux|flux2|flux3|hed/pidi/scribble/ted|hidream|hunyuan_image|hunyuan_video|hunyuan_video_15|ideogram4|joyimage|kandinsky5|kandinsky5_image|krea2|lens|longcat_image|ltxv|lumina2|mage|minimax|mochi|moss_image|newbie|normal|omnigen2|openpose|ovis|pan2|pixart|pixeldit|qwen_image|repaint|sd3|sdxl|segment|stable_audio|stable_cascade|stable_diffusion|tile|wan|yue2",
  unit: "degrees|radians",
  upscale_method: "area|bicubic|bilinear|bislerp|lanczos|nearest-exact",
  vae_name: "pixel_space",
  version: "alternative|regular",
  weight_dtype: "bf16|default|fp16|fp32|fp8_e4m3fn|fp8_e4m3fn_fast|fp8_e5m2"
}

const known: Record.ReadonlyRecord<string, ReadonlySet<string>> = Record.map(
  choices,
  (joined) => new Set(String.split(joined, "|"))
)

/** Whether `value` is one of ComfyUI's own choices for the input. */
export const isSetting = (input: string, value: string): boolean =>
  Option.exists(Record.get(known, input), (values) => values.has(value))
