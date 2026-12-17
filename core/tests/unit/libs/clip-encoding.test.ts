import { buildClipCodecArgs } from '../../../src/libs/clip-encoding.js';

const REENCODE_ARGS = [
  '-c:v',
  'libx264',
  '-preset',
  'veryfast',
  '-crf',
  '20',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'copy',
];

describe('buildClipCodecArgs', () => {
  it('映像が H.264 なら、再エンコードせずに写す', () => {
    expect(buildClipCodecArgs('h264')).toEqual(['-c', 'copy']);
  });

  it.each(['hevc', 'vp9', 'av1'])(
    '映像が %s なら、映像を H.264 に再エンコードし、音声は写す',
    (codec) => {
      expect(buildClipCodecArgs(codec)).toEqual(REENCODE_ARGS);
    }
  );

  it('映像の形式を読めなかったときも、H.264 に再エンコードする', () => {
    expect(buildClipCodecArgs(null)).toEqual(REENCODE_ARGS);
  });
});
