/**
 * A corked bottle with a picture of its own inside. Glass is round about its
 * axis, so its shape is one radius for every height, and that gives the way it
 * faces anywhere: what it bends, and what it mirrors.
 */
import { kit } from "./figures.ts"

export const bottle = /* glsl */ `${kit}
uniform sampler2D backdrop;
uniform sampler2D within;
uniform vec4 window;

const float lipLow = .868, lipHigh = .900;

float smoothMax(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.) / k;
  return max(a, b) + h * h * k * .25;
}
/** The glass's radius at a height, for one of its three shapes. */
float radiusAt(float v) {
  float foot = 1. - .15 * pow(1. - sat(v / .06), 2.4);
  float r, neck = manner.x < 1. ? .088 : manner.x < 2. ? .078 : .070;
  if (manner.x < 1.) {
    float t = sat((v - .52) / .235);
    r = .290 * pow(max(1. - pow(t, 2.3), 0.), .46);
  } else if (manner.x < 2.) {
    float t = (v - .325) / .335;
    r = .335 * sqrt(max(1. - t * t, 0.));
    foot = 1.;
  } else {
    float t = sat((v - .60) / .20);
    r = .225 * pow(max(1. - pow(t, 2.), 0.), .5);
  }
  return smoothMax(r * foot, neck, .05);
}

/** A mirrored light: a patch between two angles round the glass and two heights, with soft corners. */
float patch_(float turn_, float v, vec2 angles, vec2 heights, float soft) {
  float a = min(turn_ - angles.x, angles.y - turn_), b = min(v - heights.x, heights.y - v);
  float corner = .035;
  float d = length(max(vec2(corner - a * .28, corner - b), 0.)) - corner;
  return 1. - smoothstep(-soft, soft, d);
}

void main() {
  grain = speckle(gl_FragCoord.xy);
  vec2 p = at;
  float v = p.y;
  float r = radiusAt(v);
  float lean = clamp((radiusAt(v + .004) - radiusAt(v - .004)) / .008, -2.4, 2.4);
  float n = clamp(p.x / r, -1., 1.);
  float round_ = sqrt(max(1. - n * n, 0.));
  float d = (abs(p.x) - r) / sqrt(1. + lean * lean);
  // The foot of a round thing below the eye bows down, its lip above bows up.
  float bow = .030 * sqrt(max(1. - pow(p.x / .26, 2.), 0.));
  d = max(d, max(-v - bow, v - lipHigh));
  vec3 normal = normalize(vec3(n, -lean, round_ + .02));
  float angle = asin(n);
  float side = sign(light.x);

  vec2 screen = gl_FragCoord.xy / vec2(textureSize(backdrop, 0));
  vec3 behind = texture(backdrop, screen).rgb;
  // Thick glass at its edges turns what is behind around.
  float thick = pow(abs(n), 5.);
  vec2 bent = screen - normal.xy * vec2(.16, .10) * (.25 + thick) * vec2(1. / (2. * pageHalf), 1. / pageTop);
  vec3 through = textureLod(backdrop, clamp(bent, .002, .998), 1.5).rgb;
  vec3 glowing = textureLod(within, vec2(.5, .55), 6.).rgb;
  vec3 tint = mix(vec3(.93, .98, 1.), sat(glowing * 1.7), .45);

  // The picture within, larger in the middle, as a round glass of water shows things.
  float wall = .030;
  float inner = r - wall;
  float m = clamp(p.x / inner, -1., 1.);
  vec2 look = vec2(p.x * (1. - .20 * (1. - m * m)), v - .012 * (1. - m * m));
  look = (look - window.xy) / (window.zw - window.xy);
  vec3 world = texture(within, look).rgb;
  float holds = (1. - smoothstep(-.012, .006, (abs(p.x) - inner) / sqrt(1. + lean * lean))) * smoothstep(-.018, .012, v + bow * .72 - .034) * (1. - smoothstep(.70, .90, v));
  vec3 glass = through * tint * .92;
  glass = mix(glass, glowing * .8, .35 * (1. - smoothstep(.6, .95, v)));
  glass = mix(glass, world, holds);
  // It dims toward its edges, and shows a bright line where the wall begins.
  glass *= 1. - .42 * smoothstep(.62, .97, abs(m)) * holds;
  float wallLine = exp(-pow((abs(p.x) - inner) / .0055, 2.)) * smoothstep(.03, .10, v) * (1. - smoothstep(.72, .84, v));
  vec3 skyLight = mix(skyHigh.rgb, vec3(1), .55);
  glass = mix(glass, mix(skyLight, glowing * 1.6, .4), wallLine * .42);

  // The rim: dark just inside its outline, then a thin bright edge.
  float in_ = -d;
  glass = mix(glass, glass * .42, exp(-pow((in_ - .010) / .0065, 2.)) * .75);
  float rimLit = .45 + .55 * smoothstep(-.4, .9, n * side);
  glass = mix(glass, mix(skyLight, vec3(1), rimLit * .5), (1. - smoothstep(.0010, .0062, in_)) * (.55 + .40 * rimLit));

  // What the glass mirrors: tall lights at its sides, and the sky along its shoulder.
  float soft = max(line * 1.2, .0016);
  float s = angle * side;
  float tall = manner.x < 2. ? .50 : .58;
  float shine_ = patch_(s, v, vec2(.70, .98), vec2(.10, tall), soft) * (.40 + .20 * smoothstep(.1, .55, v));
  shine_ += patch_(s, v, vec2(.585, .635), vec2(.12, tall - .03), soft) * .40;
  shine_ += patch_(s, v, vec2(-1.16, -1.02), vec2(.07, tall + .02), soft) * .34;
  shine_ += patch_(s, v, vec2(.35, .95), vec2(.735, .86), soft) * .45;
  shine_ *= .82 + .18 * smoothstep(.1, .5, v) + grain * .25;
  // On the shoulder, a window of sky: what lies in one part of the sky after the glass mirrors it.
  vec3 mirror_ = vec3(2. * normal.z * normal.xy, 2. * normal.z * normal.z - 1.);
  float around = atan(mirror_.x * side, mirror_.z), over_ = asin(clamp(mirror_.y, -1., 1.));
  float blur = .02 + soft * 4.;
  float pane = smoothstep(.62 - blur, .62 + blur, over_) * (1. - smoothstep(1.16 - blur, 1.16 + blur, over_))
    * smoothstep(-.30 - blur, -.30 + blur, around) * (1. - smoothstep(1.75 - blur, 1.75 + blur, around));
  // Where the shoulder turns into the neck, all of the sky would be in one row of pixels.
  float neck = manner.x < 1. ? .755 : manner.x < 2. ? .650 : .790;
  pane *= 1. - smoothstep(neck - .045, neck - .012, v);
  float bar = smoothstep(.02, .02 + blur, abs(around - .52) - .03);
  shine_ += pane * bar * (.20 + .26 * smoothstep(.5, 1.1, over_));
  glass = 1. - (1. - glass) * (1. - skyLight * sat(shine_));

  // The heavy foot gathers the light from within.
  float floor_ = v + bow * .72 - .034;
  float base = exp(-pow(floor_ / .009, 2.)) * round_;
  float puddle = smoothstep(.012, -.012, floor_) * round_;
  glass = mix(glass, glass * .55 + glowing * .35, puddle * .8);
  glass = mix(glass, sat(glowing * 2.1 + .16), base * .72);
  float caustic = exp(-pow((floor_ + .030) / .010, 2.)) * smoothstep(.75, .1, abs(n + side * .1)) * (.7 + .5 * noise(vec2(p.x * 34., 3.)));
  glass = 1. - (1. - glass) * (1. - sat(glowing * 1.8 + .1) * sat(caustic) * .75);
  lay(d, glass);

  // The lip.
  float lip = max(abs(p.x) - radiusAt(.86) - .021, abs(v - .884 + .004 * (1. - round_)) - .0165) ;
  lip = length(max(vec2(abs(p.x) - radiusAt(.86) - .012, abs(v - .884) - .006), 0.)) - .0105;
  float l = p.x / (radiusAt(.86) + .022);
  vec3 ring = mix(through * tint * .7, skyLight, .28 + .3 * smoothstep(.2, .0, abs(v - .889) * 40.));
  ring = mix(ring, vec3(1), .75 * (1. - smoothstep(.05, .09, abs(l * side - .52))) + .3 * (1. - smoothstep(.02, .05, abs(l * side + .72))));
  lay(lip, ring);

  // The cork, a little wider at its top.
  float wide = mix(.067, .080, sat((v - .895) / .085));
  float cork = max(abs(p.x) - wide, max(.893 - v, v - .972 - .006 * sqrt(max(1. - pow(p.x / wide, 2.), 0.))));
  float c = p.x / wide;
  float pores = noise(p * vec2(120., 90.)) * .5 + noise(p * vec2(260., 190.)) * .5;
  float corkTone = .60 + c * side * .42 - .12 * smoothstep(.3, .6, pores) + .1 * pores;
  lay(cork - .002, toned(darkLight, darkShade, corkTone));
  lay(max(cork, abs(v - .974) - .0045), darkLight, .8);
  deliver();
}
`
