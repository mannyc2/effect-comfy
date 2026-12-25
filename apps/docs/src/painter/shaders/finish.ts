/** The last pass: how far the sampler has come, how hard it was guided, and the print. */
import { common } from "./common.ts"

export const finish = /* glsl */ `${common}
uniform sampler2D scene;
/** How settled the shapes are, how much noise is left, how much of the picture has come through the noise, and chance. */
uniform vec4 run;
/** Contrast, strength of color, how burnt, and how far from the prompt. */
uniform vec4 guide;
/** How many cells of 8 pixels the full picture has across and up. */
uniform vec2 latent;
in vec2 at;
out vec4 color;

/** The picture without what is finer than a mip level, smooth between its texels. */
vec3 coarse(vec2 uv, float level) {
  if (level < .02) return texture(scene, uv).rgb;
  float whole = floor(level);
  vec3 sum[2];
  for (int i = 0; i < 2; i++) {
    float l = whole + float(i);
    vec2 size = vec2(textureSize(scene, int(l)));
    vec2 p = uv * size - .5, f = fract(p);
    p -= f;
    // Four fetches between texels make a cubic B-spline of sixteen.
    vec2 w0 = (1. - f) * (1. - f) * (1. - f), w1 = 4. - 6. * f * f + 3. * f * f * f;
    vec2 w3 = f * f * f, w2 = 6. - w0 - w1 - w3;
    vec2 g0 = w0 + w1, g1 = w2 + w3;
    vec2 a = (p + .5 - 1. + w1 / g0) / size, b = (p + .5 + 1. + w3 / g1) / size;
    sum[i] = (textureLod(scene, a, l).rgb * g0.x * g0.y + textureLod(scene, vec2(b.x, a.y), l).rgb * g1.x * g0.y
      + textureLod(scene, vec2(a.x, b.y), l).rgb * g0.x * g1.y + textureLod(scene, b, l).rgb * g1.x * g1.y) / 36.;
  }
  return mix(sum[0], sum[1], level - whole);
}

/** What the decoder makes of noise: soft blots in a few cells' size, each channel its own. */
vec3 blots(vec2 cells) {
  vec3 sum = vec3(0);
  float size = 1.;
  for (int i = 0; i < 3; i++) {
    vec2 p = cells / size + run.w + float(i) * 31.;
    sum += vec3(noise(p), noise(p + 77.), noise(p + 151.)) * (i == 0 ? .62 : .5);
    size *= 2.3;
  }
  float light_ = sum.x;
  return vec3(light_ * .20 + sum.y * .17, light_ * .20 - sum.y * .07 - sum.z * .05, light_ * .20 + sum.z * .19);
}

void main() {
  float settled = run.x;
  float open = 1. - settled;
  vec2 page = at * vec2(2. * pageHalf, pageTop);
  vec2 perPage = 1. / vec2(2. * pageHalf, pageTop);

  // Shapes wander until they settle, the large ones first.
  vec2 drift = vec2(noise(page * 2.6 + run.w), noise(page * 2.6 + run.w + 40.)) * .075 * pow(open, 2.2)
    + vec2(noise(page * 8. + run.w), noise(page * 8. + run.w + 40.)) * .030 * pow(open, 1.7)
    + vec2(noise(page * 21. + run.w), noise(page * 21. + run.w + 40.)) * .009 * open;
  drift += vec2(noise(page * 3.4 - run.w), noise(page * 3.4 - run.w - 40.)) * .022 * guide.w * guide.w;
  vec2 uv = clamp(at + drift * perPage, 0., 1.);

  // What is finer than this has not come through yet.
  float level = open * max(log2(.20 / pixel), 0.);
  vec3 ink = coarse(uv, level);
  if (level > .3) {
    // Even unfinished, a shape has an edge.
    vec3 wide = coarse(uv, level + 1.6);
    ink += (ink - wide) * .75 * smoothstep(.3, 1.5, level);
  }
  vec3 mean = textureLod(scene, vec2(.5), 20.).rgb;

  float light_ = dot(ink, vec3(.30, .59, .11));
  float grey = dot(mean, vec3(.30, .59, .11));
  // Guidance pushes away from the picture that nobody asked for: too little leaves it, too much burns.
  ink = mix(vec3(light_), ink, guide.y);
  ink = mix(mix(mean, vec3(grey), .5), ink, guide.x);
  ink = mix(ink, vec3(.70, .69, .67), guide.w * .16);
  if (guide.z > 0.) {
    vec3 around = coarse(uv, max(log2(.035 / pixel), 0.));
    ink += (ink - around) * .85 * guide.z;
    vec3 hard = sat((ink - .5) * (1. + 1.15 * guide.z) + .5 - .035 * guide.z);
    ink = mix(ink, hard * hard * (3. - 2. * hard), sat(guide.z * .8));
  }

  vec3 noise_ = blots(at * latent);
  float faint = mix(.62, 1., smoothstep(0., .6, run.z));
  ink = mix(mean, ink, faint);
  vec3 latentInk = vec3(.47, .45, .44) + noise_ * 1.55;
  ink = mix(latentInk, ink + noise_ * run.y, smoothstep(.0, .30, run.z));

  // The print: its grain, the unevenness of ink on paper, and a little less of it at the edges.
  float grain = speckle(gl_FragCoord.xy + 91.);
  float tooth = noise(gl_FragCoord.xy * .23) * .5 + noise(gl_FragCoord.xy * .061 + 9.) * .5;
  float mid = 1. - abs(dot(ink, vec3(.3333)) * 2. - 1.) * .6;
  ink += (grain * .045 + tooth * .010) * mid * (.3 + .7 * settled);
  vec2 corner = at - .5;
  ink *= 1. - dot(corner, corner) * .16;
  color = vec4(ink, 1);
}
`
