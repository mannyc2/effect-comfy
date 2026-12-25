/** How the land is inked: rock, soil and snow, each in a few flat tones that dissolve into each other. */
import { air, common, lamplight, wood } from "./common.ts"

export const land = /* glsl */ `${common}
${air}
${wood}
${lamplight}
uniform sampler2D heights;
uniform sampler2D relief;
in vec3 world;
in vec2 map;
out vec4 color;

/** Rock that stands in blocks, each with a side in the light and a crack around it. From about -.5 to .5. */
float blockAt(vec2 p) {
  vec2 cell = floor(p), f = p - cell;
  float best = 9., next = 9., tone = 0.;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(x, y), r = rand2(cell + o + 611.);
      vec2 way = f - o - .5 - .8 * (r - .5);
      float d = abs(way.x) + .55 * abs(way.y) + .25 * way.y;
      if (d < best) { next = best; best = d; tone = .75 * way.x * sign(light.x) + .55 * (rand(cell + o + 97.) - .5) + .18 * way.y; }
      else next = min(next, d);
    }
  }
  return tone - .38 * (1. - smoothstep(.0, .10, next - best));
}

void main() {
  if (mirrored > .5 && world.y < -.01) discard;
  vec2 page = gl_FragCoord.xy * pixel - vec2(pageHalf, 0);
  float grain = speckle(gl_FragCoord.xy);
  vec4 r = texture(relief, map);
  vec4 t = texture(heights, map);
  vec3 n = normalize(vec3(-r.x, 1., -r.y));
  float face = dot(n, normalize(light.xyz));
  float lit = smoothstep(.0, .9, face) * r.z;
  float open = .5 + .5 * n.y;
  float steep = length(r.xy);
  float tone = lit * .8 + open * .28 - sat(r.w * 1.6) * .22;
  float under = smoothstep(-.12, .3, woodAt(world.xz, t.z, t.w, steep)) * step(-5., trees.x);
  // The eye goes in from a darker foot of the page.
  float foot = (1. - smoothstep(0., .22, page.y)) * .20;

  // Broken stone: small breaks that follow the fall of the slope.
  float breaks = noise(vec2(dot(world.xz, vec2(-r.y, r.x)) / max(steep, .1), world.y * .55) * 26. / world.z + salt.zw) * .6
    + noise(world.xy * 58. / world.z) * .4;
  float tone_ = tone + breaks * .10 * t.w;
  // Sandstone lies in beds, some harder and lighter than others.
  if (dunes.x > 0.) {
    float bed = world.y * 24. / world.z + .35 * noise(world.xy * 5. / world.z);
    tone_ += .15 * noise(vec2(bed, 3.)) + .07 * noise(vec2(bed * 3.1, 8.));
  }
  // A cliff's own face says more than the few rows of the map that it has.
  float cliff = smoothstep(1.3, 2.8, steep) * t.w;
  if (cliff > 0.) {
    vec2 even = vec2(0);
    for (float i = -2.; i < 3.; i++) even += texture(relief, map + vec2(i * .004, 0)).xy * .2;
    float side = dot(normalize(vec3(-even.x, .6, -even.y)).xz, normalize(light.xz));
    vec2 c = world.xy / world.z * vec2(26., 11.) + salt.zw;
    c += .30 * vec2(noise(c * .8), noise(c * .8 + 9.));
    float blocks = .68 * blockAt(c) + .32 * blockAt(c * vec2(2.1, 1.7) + 5.);
    tone_ = mix(tone_, .40 + side * .26 + blocks + .10 * breaks, cliff);
  }
  // In the shade there is only the sky's light, from the front and the far side.
  float faint = dot(n, normalize(vec3(-light.x * .8, .55, -.5))) + breaks * .16 - sat(r.w * 1.6) * .3;
  vec3 rock = mix(rockShade.rgb * .84, rockShade.rgb, edge(.56, .10, faint, grain));
  rock = mix(rock, mix(rockShade.rgb, rockMid.rgb, .28), edge(.80, .08, faint, grain));
  rock = mix(rock, rockMid.rgb, edge(.30, .07, tone_, grain));
  rock = mix(rock, rockLight.rgb, edge(.58, .08, tone_, grain));
  // Strokes of grass or of wind in the sand, finer with distance.
  float stroke = noise(vec2(world.x * 2.2 + noise(world.xz * .9) * .6, world.z * 5.) * 4. / sqrt(world.z)) * (1. - smoothstep(10., 40., world.z));
  // Level ground is in the light, however low that comes in.
  float level = .62 - (smoothstep(.0, .9, light.y / length(light.xyz)) * .8 + .28);
  float flat_ = tone + level + stroke * .10 - under * .42 - foot;
  vec3 soil = mix(soilShade.rgb, soilMid.rgb, edge(.42, .20, flat_, grain));
  soil = mix(soil, soilLight.rgb, edge(.82, .20, flat_, grain));
  // Flowers too far away to stand there one by one: drifts of their color, thicker to the eye the farther they are.
  if (petal.w > 0.) {
    float drift = noise(vec2(world.x * 1.6, world.z * 2.4) * 3. / sqrt(world.z) + salt.zx) * .5 + noise(world.xz * .22 + salt.yw) * .4;
    float bloom = (.46 + .34 * smoothstep(5., 22., world.z) + drift) * smoothstep(2.2, 5., world.z) * petal.w - under * .35;
    soil = mix(soil, mix(mix(petal.rgb, soilShade.rgb, .55), petal.rgb, edge(.52, .26, flat_, grain)), edge(.56, .42, bloom, grain) * .92);
  }
  float cold = tone - under * .20 - foot * .8 + stroke * .05;
  vec3 snow = mix(snowShade.rgb, mix(snowShade.rgb, snowLight.rgb, .55), edge(.46, .16, cold, grain));
  snow = mix(snow, snowLight.rgb, edge(.74, .14, cold, grain));

  float wild = fbm(world.xz / world.z * 9. + salt.xy, 3);
  float cover = smoothstep(-.02, .02, t.z - snowShade.w + wild * .30 - max(steep - 1.1, 0.) * .34) * smoothstep(.3, .6, t.w);
  vec3 ink = mix(soil, rock, smoothstep(.25, .6, t.w));
  ink = mix(ink, snow, max(cover, snowLight.w * (1. - smoothstep(1.1, 1.7, steep + wild * .5))));
  ink = lampOn(ink, world, n, grain);
  color = vec4(inHaze(ink, world.z, world.y, page), 1);
}
`
