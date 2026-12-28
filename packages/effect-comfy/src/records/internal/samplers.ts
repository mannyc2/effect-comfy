/**
 * How often a sampler asks the model for each step it does. That is what a step
 * takes its time for.
 */
import { Array, Option } from "effect"

// As ComfyUI 0.48 does it, with a guidance that needs one call. Those that are not in here take another
// number for each step, or two whatever the guidance is, as the CFG++ ones do.
const byCalls: ReadonlyArray<readonly [calls: number, names: ReadonlySet<string>]> = [
  [
    1,
    new Set([
      "ddim",
      "ddpm",
      "deis",
      "dpmpp_2m",
      "dpmpp_2m_sde",
      "dpmpp_2m_sde_gpu",
      "dpmpp_2m_sde_heun",
      "dpmpp_2m_sde_heun_gpu",
      "dpmpp_3m_sde",
      "dpmpp_3m_sde_gpu",
      "er_sde",
      "euler",
      "euler_ancestral",
      "gradient_estimation",
      "ipndm",
      "ipndm_v",
      "lcm",
      "lms",
      "res_multistep",
      "res_multistep_ancestral",
      "sa_solver",
      "uni_pc",
      "uni_pc_bh2"
    ])
  ],
  [
    2,
    new Set([
      "dpm_2",
      "dpm_2_ancestral",
      "dpmpp_2s_ancestral",
      "dpmpp_sde",
      "dpmpp_sde_gpu",
      "exp_heun_2_x0",
      "exp_heun_2_x0_sde",
      "heun",
      "sa_solver_pece",
      "seeds_2"
    ])
  ],
  [3, new Set(["heunpp2", "seeds_3"])]
]

/** The calls that a sampler takes for a step. None for one that is not known. */
export const callsPerStep = (sampler: string): Option.Option<number> =>
  Option.map(
    Array.findFirst(byCalls, ([, names]) => names.has(sampler)),
    ([calls]) => calls
  )
