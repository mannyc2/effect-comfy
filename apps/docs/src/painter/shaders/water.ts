/** Water: what stands behind it upside down, broken by ripples, over its own depth. In a storm it heaves. */
import { air, common } from "./common.ts"
import { places } from "./ground.ts"

const swell = /* glsl */ `
/** How rough the sea is: 0 but in a storm, up to 1. */
float roughness() { return smoothstep(1., 1.6, waves.x); }
/** The height of the swell at a place: long waves from a few directions, with narrow crests. */
float swellAt(vec2 w) {
  vec2 q = w + .7 * vec2(noise(w * .23 + salt.xy), noise(w * .21 + salt.zw));
  float sum = 0., size = .23;
  for (float i = 0.; i < 4.; i++) {
    vec2 way = turn(weather.y * 2. + (i - 1.5) * .62) * vec2(0, 1);
    float phase = dot(q, way) * (1.15 + .62 * i) + salt.x + i * 2.4;
    float crest = 1. - abs(sin(phase));
    sum += size * (crest * crest - .32);
    size *= .62;
  }
  float group = .75 + .5 * noise(w * .19 + salt.zx);
  return sum * group * roughness() * (1. - smoothstep(14., 60., w.y));
}
`

/** Strips from near to far, as the land's. */
export const waterVertex = /* glsl */ `${common}
${swell}
uniform vec2 grid;
uniform float first;
out vec3 world;
void main() {
  float z = depths.x * exp(((first + float(gl_InstanceID + (gl_VertexID & 1))) / grid.y) * (depths.z - .01));
  float x = (float(gl_VertexID >> 1) / grid.x * 2. - 1.) * depths.w * 1.2 * z / focal;
  world = vec3(x, roughness() > 0. ? swellAt(vec2(x, z)) : 0., z);
  float depth = depths.y / (depths.y - depths.x) * (1. - depths.x / z);
  gl_Position = vec4(focal * x / z / pageHalf, (horizon + focal * (world.y - eye) / z) / pageTop * 2. - 1., depth * 2. - 1., 1) * z;
}
`

export const water = /* glsl */ `${common}
${air}
${places}
${swell}
uniform sampler2D heights;
uniform sampler2D reflection;
in vec3 world;
out vec4 color;

void main() {
  vec2 page = gl_FragCoord.xy * pixel - vec2(pageHalf, 0);
  float grain = speckle(gl_FragCoord.xy);
  float z = world.z;
  vec2 w = world.xz;
  // Ripples are long across the view, and fade where they are finer than a pixel.
  vec2 p = w * waves.y;
  p += .4 * vec2(noise(p * .37 + salt.xy), noise(p * .31 + salt.zw));
  float fine = 1. - smoothstep(.2, 1.2, z * z * pixel * waves.y / focal);
  float finer = 1. - smoothstep(.2, 1.2, z * z * pixel * waves.y * 2.7 / focal);
  float a = noise(p) * fine, b = noise(p * vec2(2.3, 2.7) + 40.) * finer;
  float ripple = (a + .5 * b) + noise(p * .23 + salt.zw) * .5;

  vec2 look = vec2((page.x + pageHalf) / (2. * pageHalf), page.y / pageTop);
  look += vec2(.012, .05) * ripple * waves.x * vec2(1. / (2. * pageHalf), 1. / pageTop) * (1. + .3 * z);
  look.y = min(look.y, (horizon - .002) / pageTop);
  vec3 mirror = texture(reflection, look).rgb;

  float graze = 1. - sat(eye / z * 1.6);
  float shine = mix(waves.z, .96, graze * graze);
  vec3 deep = mix(waterDeep.rgb, waterLight.rgb, edge(.5, .5, .32 + ripple * .45 * min(waves.x, 1.), grain));

  float rough = roughness(), foam = 0.;
  if (rough > 0.) {
    // The side of a wave toward you is dark at its foot and lets light through near its crest; its back shows the sky.
    float step_ = .04 + .010 * z;
    float slope = (swellAt(w + vec2(0, step_)) - swellAt(w - vec2(0, step_))) / (2. * step_);
    float aside = (swellAt(w + vec2(step_, 0)) - swellAt(w - vec2(step_, 0))) / (2. * step_);
    float chop = noise(w * vec2(3.1, 6.3) + salt.xy) * fine + .6 * noise(w * vec2(6.7, 14.) + salt.zw) * finer;
    float tone = .60 - .30 * smoothstep(-.25, .8, slope) + 2.3 * world.y - .40 * aside * sign(light.x) + .13 * chop;
    deep = mix(waterDeep.rgb * .56, waterDeep.rgb, edge(.26, .10, tone, grain));
    deep = mix(deep, mix(waterDeep.rgb, waterLight.rgb, .48), edge(.44, .10, tone, grain));
    deep = mix(deep, waterLight.rgb * 1.08, edge(.68, .12, tone, grain));
    mirror = mix(mirror, mix(skyLow.rgb, skyHigh.rgb, .35), .8 * rough);
    shine = mix(shine, .10 + .55 * graze * graze, rough);
    // Foam breaks along the crests and trails down from them in threads.
    float torn = fbm(w * vec2(2.3, 3.6) + salt.zy, 3);
    float threads = 1. - abs(noise(vec2(w.x * 7. + 2.2 * torn, w.y * 1.9) + salt.yz)) * 3.2;
    foam = edge(.150, .030, world.y + .13 * torn, grain * .5);
    foam = max(foam, .60 * edge(.50, .30, threads * smoothstep(-.02, .14, world.y + .10 * torn), grain) * fine);
    foam *= 1. - smoothstep(22., 50., z);
  }
  vec3 ink = mix(deep, mirror, shine);

  // Where it meets the land it is shallow, and a line of foam comes and goes.
  vec4 bed = texture(heights, mapAt(w));
  float shallow = -(bed.x + bed.y);
  float lap = .035 + .025 * noise(w * 1.7 + salt.xy) + .03 * rough;
  ink = mix(ink, mix(waterLight.rgb, soilLight.rgb, .45), .55 * smoothstep(.30, .0, shallow));
  foam = max(foam, (1. - smoothstep(lap * .6, lap, abs(shallow - .05 - lap * .4))) * smoothstep(.1, .4, waves.x) * .8);
  ink = mix(ink, mix(waterLight.rgb, vec3(1), .62) * mix(vec3(1), skyLow.rgb * 1.25, .5), sat(foam));

  // The light's road over the water.
  float road = exp(-pow((page.x - sun.x) / (.05 + .22 * (horizon - page.y)), 2.));
  float glint = edge(.40, .16, (a * .7 + b * .6) * .8 + .42 * road, grain) * road;
  ink = mix(ink, sunInk.rgb, glint * waves.w * step(.001, sun.z));

  color = vec4(inHaze(ink, z, 0., page), 1);
}
`
