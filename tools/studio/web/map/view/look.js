/**
 * How the game looks, in numbers: the same as `src/look.rs`, `src/camera.rs` and `src/world_curve.rs`. When a value changes there,
 * change it here too, or maps won't look in Studio as they do in the game.
 */

const RAD = Math.PI / 180;

/** An sRGB colour (0..1) as light. */
export const linear = (rgb) => rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));

export const GAME = {
  // The camera.
  fov: 12,
  pitch: 40,
  viewHeight: 17.9,
  minViewHeight: 5.4,
  maxViewHeight: 35,
  /** It looks this high above the player's feet. */
  focusHeight: 1,
  /** How much the world bends away. */
  curve: 0.006,
  // Light. Bevy multiplies all light with the camera's exposure (EV100 9.7).
  exposure: 2 ** -9.7 / 1.2,
  sunIlluminance: 7000,
  sunColor: [1, 0.94, 0.83],
  sunAzimuth: -35,
  sunElevation: 52,
  ambientColor: [0.8, 0.84, 1],
  ambientBrightness: 1000,
  // Air.
  fogColor: [0.62, 0.72, 0.84],
  fogStart: 4,
  fogEnd: 104,
  clearColor: [0.55, 0.68, 0.82],
  // The finished picture.
  saturation: 1.05,
  contrast: 1.05,
  temperature: 0.03,
  bloom: 0.12,
  vignette: 0.4,
  vignetteRadius: 0.85,
  sharpZone: 5,
  maxBlur: 12,
  fStops: 0.08,
};

/** What's around the map while building: calmer than the game's sky, so the map stands out. */
export const BACKDROP = [0.4, 0.52, 0.66];

/** Where the sun is, as seen from the ground. */
export const TO_SUN = (() => {
  const [az, el] = [GAME.sunAzimuth * RAD, GAME.sunElevation * RAD];
  // The sun looks along -z, turned down by its elevation and then round by its azimuth.
  return [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
})();

/** The colour of the empty sky on water, as `water.rs` has it. */
export const WATER_SKY = linear(GAME.fogColor).map((v, i) => v * [0.62, 0.82, 1][i]);

/** Bevy's white balance: a 3 x 3 matrix, column by column. */
export function whiteBalance(temperature) {
  const RGB_TO_LMS = [[0.311692, 0.0905138, 0.00764433], [0.652085, 0.901341, 0.0486554], [0.0362225, 0.00814478, 0.9437]];
  const LMS_TO_RGB = [[4.06305, -0.40791, -0.0118812], [-2.93241, 1.40437, -0.0486532], [-0.130646, 0.0035363, 1.0605344]];
  const D65 = [0.975538, 1.01648, 1.08475];
  const [x, y] = [0.31272 - temperature, 0.32903];
  const white = [0, 1, 2].map((i) => [0.701634, 1.15856, -0.904175][i] + ([-0.051461, 0.045854, 0.953127][i] + [0.452749, -0.296122, -0.955206][i] * x) / y);
  const out = [];
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += LMS_TO_RGB[k][row] * (D65[k] / white[k]) * RGB_TO_LMS[column][k];
      out.push(sum);
    }
  }
  return out;
}

/** How far away the camera is when it shows `height` units through a lens of `fov` degrees. */
export const distanceFor = (height, fov) => height / (2 * Math.tan((fov * RAD) / 2));
