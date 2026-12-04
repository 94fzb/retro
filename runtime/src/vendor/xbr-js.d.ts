declare module 'xbr-js/src/index.js' {
  type Scaler = (pixels: Uint32Array, width: number, height: number,
    options: {blendColors: boolean; scaleAlpha: boolean}) => Uint32Array<ArrayBuffer>;
  export const xbr2x: Scaler, xbr3x: Scaler, xbr4x: Scaler;
}
