/** 切り出しで映像を再エンコードせずに済む、元の動画の映像の形式 */
const PASSTHROUGH_VIDEO_CODEC = 'h264';

/**
 * クリップの切り出しで、映像と音声をどう出力するかの ffmpeg の引数を返す。
 *
 * クリップはブラウザの video 要素で再生する。H.264 はどの環境でも再生できるので、そのまま写す。
 * HEVC などは、ブラウザ・OS・ハードウェアによって再生できない (音声だけ流れ、映像が映らない) ため、
 * H.264 に再エンコードする。形式を読めなかったときも、再生できることを優先して再エンコードする。
 * yuv420p にそろえるのは、10 bit の映像を H.264 にすると、ブラウザが再生できない High 10 になるため。
 *
 * @param videoCodec 元の動画の映像の形式 (ffmpeg の表記。例: h264, hevc)。読めなかったときは null
 */
export const buildClipCodecArgs = (videoCodec: string | null): string[] =>
  videoCodec === PASSTHROUGH_VIDEO_CODEC
    ? ['-c', 'copy']
    : [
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
