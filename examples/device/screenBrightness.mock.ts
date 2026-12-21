import type {NativeMock} from 'embedded-react';
import type {ScreenBrightness} from './index';

const FULL = 100;

const screenBrightness: NativeMock<ScreenBrightness> = () => {
  let level = FULL;
  return {
    getBrightness: () => level,
    setBrightness: brightness => {
      if (brightness < 0 || brightness > FULL) return false;
      level = brightness;
      return true;
    },
  };
};

export default screenBrightness;
