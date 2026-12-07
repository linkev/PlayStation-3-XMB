'use strict';
// Central parameter source for the background gradient and 1:1 silk wave simulation/shading controls.
// Read by `spline.js` and the settings UI in `settings-panels.js`; this file is intentionally declarative (no runtime logic).

window.SPLINE_SETTINGS = {
  gradientPreset: 'default',

  colorR: 37,
  colorG: 89,
  colorB: 179,

  gradientTopMul: 0.09,
  gradientBotMul: 0.62,

  flowSpeed: 0.18,
  tension: 0.25,
  damping: 0.0002,
  length: 0.306,
  perturbation: 0.10,
  waveHeightScale: 1.0,

  fresnelPower: 1.0,
  fresnelScale: 1.0,
  opacity: 1.0,
  brightness: 1.0,
};

window.SPLINE_SETTINGS_META = {
  gradientPreset: {
    type: 'select',
    options: window.BG_GRADIENT_PRESET_OPTIONS || [{ value: 'default', label: 'Original (RGB Sliders)' }],
  },
  colorR: { min: 0, max: 255, step: 1, decimals: 0 },
  colorG: { min: 0, max: 255, step: 1, decimals: 0 },
  colorB: { min: 0, max: 255, step: 1, decimals: 0 },
  gradientTopMul: { min: 0, max: 0.3, step: 0.005 },
  gradientBotMul: { min: 0.2, max: 1.2, step: 0.005 },

  flowSpeed: { min: 0, max: 1.0, step: 0.005 },
  tension: { min: 0.1, max: 0.35, step: 0.005 },
  damping: { min: 0, max: 0.002, step: 0.00001 },
  length: { min: 0.22, max: 0.38, step: 0.001 },
  perturbation: { min: 0, max: 0.3, step: 0.005 },
  waveHeightScale: { min: 0, max: 2.5, step: 0.02 },

  fresnelPower: { min: 0.25, max: 2.5, step: 0.02 },
  fresnelScale: { min: 0, max: 3.0, step: 0.02 },
  opacity: { min: 0, max: 2.0, step: 0.01 },
  brightness: { min: 0, max: 2.5, step: 0.01 },
};
