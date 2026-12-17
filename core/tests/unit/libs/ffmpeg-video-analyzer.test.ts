import { FfmpegVideoAnalyzer } from '../../../src/libs/ffmpeg-video-analyzer.js';
import { EventEmitter } from 'node:events';

const spawnMock = jest.fn();

jest.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

type MockFfmpegProcess = EventEmitter & { stderr: EventEmitter };

const createFfmpegProcessMock = (stderrOutput: string, code = 0): MockFfmpegProcess => {
  const ffmpegProcess = new EventEmitter() as MockFfmpegProcess;
  ffmpegProcess.stderr = new EventEmitter();
  setImmediate(() => {
    ffmpegProcess.stderr.emit('data', Buffer.from(stderrOutput));
    ffmpegProcess.emit('close', code);
  });
  return ffmpegProcess;
};

describe('FfmpegVideoAnalyzer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('analyzeMotion: metadata が改行される形式でも scene_score を抽出できる', async () => {
    spawnMock.mockReturnValue(
      createFfmpegProcessMock(
        [
          'frame:1 pts:100 pts_time:10.5',
          'lavfi.scene_score=0.44',
          'frame:2 pts:200 pts_time:20.2',
          'lavfi.scene_score=0.30',
        ].join('\n')
      )
    );

    const analyzer = new FfmpegVideoAnalyzer();
    const result = await analyzer.analyzeMotion('/tmp/input.mp4');

    expect(result).toEqual([
      { second: 10.5, score: 0.44 },
      { second: 20.2, score: 0.3 },
    ]);
  });

  it('analyzeMotion: 不正な scene_score は除外される', async () => {
    spawnMock.mockReturnValue(
      createFfmpegProcessMock(
        [
          'frame:1 pts:100 pts_time:10.5',
          'lavfi.scene_score=abc',
          'frame:2 pts:200 pts_time:20.2',
          'lavfi.scene_score=0.30',
        ].join('\n')
      )
    );

    const analyzer = new FfmpegVideoAnalyzer();
    const result = await analyzer.analyzeMotion('/tmp/input.mp4');

    expect(result).toEqual([{ second: 20.2, score: 0.3 }]);
  });

  it('analyzeVolume: metadata が改行される形式でも RMS_level を抽出できる', async () => {
    spawnMock.mockReturnValue(
      createFfmpegProcessMock(
        [
          '30 fps',
          'frame:300 pts:0 pts_time:10.0',
          'lavfi.astats.Overall.RMS_level=-20.0',
          'frame:630 pts:0 pts_time:21.0',
          'lavfi.astats.Overall.RMS_level=-30.0',
        ].join('\n')
      )
    );

    const analyzer = new FfmpegVideoAnalyzer();
    const result = await analyzer.analyzeVolume('/tmp/input.mp4');
    const expectedScoreFromMinus20dB = Math.pow(10, -20 / 20);
    const expectedScoreFromMinus30dB = Math.pow(10, -30 / 20);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ second: 10 });
    expect(result[1]).toMatchObject({ second: 21 });
    expect(result[0]!.score).toBeCloseTo(expectedScoreFromMinus20dB, 6);
    expect(result[1]!.score).toBeCloseTo(expectedScoreFromMinus30dB, 6);
  });

  it('analyzeVolume: 不正な RMS_level は除外される', async () => {
    spawnMock.mockReturnValue(
      createFfmpegProcessMock(
        [
          '30 fps',
          'frame:300 pts:0 pts_time:10.0',
          'lavfi.astats.Overall.RMS_level=abc',
          'frame:630 pts:0 pts_time:21.0',
          'lavfi.astats.Overall.RMS_level=-30.0',
        ].join('\n')
      )
    );

    const analyzer = new FfmpegVideoAnalyzer();
    const result = await analyzer.analyzeVolume('/tmp/input.mp4');
    const expectedScoreFromMinus30dB = Math.pow(10, -30 / 20);

    expect(result).toEqual([
      {
        second: 21,
        score: expectedScoreFromMinus30dB,
      },
    ]);
  });

  it('analyzeMotion: startSec が指定された場合、-ss が -i の前に挿入される', async () => {
    spawnMock.mockReturnValue(createFfmpegProcessMock(''));

    const analyzer = new FfmpegVideoAnalyzer();
    await analyzer.analyzeMotion('/tmp/input.mp4', 600);

    const args: string[] = spawnMock.mock.calls[0][1] as string[];
    const ssIndex = args.indexOf('-ss');
    const iIndex = args.indexOf('-i');
    expect(ssIndex).toBeGreaterThanOrEqual(0);
    expect(iIndex).toBeGreaterThan(ssIndex);
    expect(args[ssIndex + 1]).toBe('600');
  });

  it('analyzeMotion: durationSec が指定された場合、-t が -i の後に挿入される', async () => {
    spawnMock.mockReturnValue(createFfmpegProcessMock(''));

    const analyzer = new FfmpegVideoAnalyzer();
    await analyzer.analyzeMotion('/tmp/input.mp4', 600, 600);

    const args: string[] = spawnMock.mock.calls[0][1] as string[];
    const tIndex = args.indexOf('-t');
    const iIndex = args.indexOf('-i');
    expect(tIndex).toBeGreaterThan(iIndex);
    expect(args[tIndex + 1]).toBe('600');
  });

  it('analyzeMotion: startSec/durationSec 未指定時は -ss/-t が含まれない', async () => {
    spawnMock.mockReturnValue(
      createFfmpegProcessMock('frame:1 pts:100 pts_time:10.5\nlavfi.scene_score=0.44')
    );

    const analyzer = new FfmpegVideoAnalyzer();
    await analyzer.analyzeMotion('/tmp/input.mp4');

    const args: string[] = spawnMock.mock.calls[0][1] as string[];
    expect(args).not.toContain('-ss');
    expect(args).not.toContain('-t');
  });

  it('analyzeVolume: startSec が指定された場合、-ss が -i の前に挿入される', async () => {
    spawnMock.mockReturnValue(createFfmpegProcessMock('30 fps'));

    const analyzer = new FfmpegVideoAnalyzer();
    await analyzer.analyzeVolume('/tmp/input.mp4', 600);

    const args: string[] = spawnMock.mock.calls[0][1] as string[];
    const ssIndex = args.indexOf('-ss');
    const iIndex = args.indexOf('-i');
    expect(ssIndex).toBeGreaterThanOrEqual(0);
    expect(iIndex).toBeGreaterThan(ssIndex);
    expect(args[ssIndex + 1]).toBe('600');
  });

  it('analyzeVolume: durationSec が指定された場合、-t が -i の後に挿入される', async () => {
    spawnMock.mockReturnValue(createFfmpegProcessMock('30 fps'));

    const analyzer = new FfmpegVideoAnalyzer();
    await analyzer.analyzeVolume('/tmp/input.mp4', 600, 600);

    const args: string[] = spawnMock.mock.calls[0][1] as string[];
    const tIndex = args.indexOf('-t');
    const iIndex = args.indexOf('-i');
    expect(tIndex).toBeGreaterThan(iIndex);
    expect(args[tIndex + 1]).toBe('600');
  });

  it('analyzeVolume: startSec/durationSec 未指定時は -ss/-t が含まれない', async () => {
    spawnMock.mockReturnValue(
      createFfmpegProcessMock(
        '30 fps\nframe:300 pts:0 pts_time:10.0\nlavfi.astats.Overall.RMS_level=-20.0'
      )
    );

    const analyzer = new FfmpegVideoAnalyzer();
    await analyzer.analyzeVolume('/tmp/input.mp4');

    const args: string[] = spawnMock.mock.calls[0][1] as string[];
    expect(args).not.toContain('-ss');
    expect(args).not.toContain('-t');
  });

  it('analyzeMotion: ffmpeg が異常終了した場合はエラーを投げる', async () => {
    spawnMock.mockReturnValue(createFfmpegProcessMock('ffmpeg error', 2));

    const analyzer = new FfmpegVideoAnalyzer();
    await expect(analyzer.analyzeMotion('/tmp/input.mp4')).rejects.toThrow(
      'FFmpeg の解析に失敗しました: exit code 2, stderr: ffmpeg error'
    );
  });

  it('detectUniformIntervals: black_start/black_end から区間を抽出できる', async () => {
    spawnMock
      .mockReturnValueOnce(
        createFfmpegProcessMock(
          [
            '[blackdetect @ 0x...] black_start:5 black_end:6.5 black_duration:1.5',
            '[blackdetect @ 0x...] black_start:30.2 black_end:31.0 black_duration:0.8',
          ].join('\n')
        )
      )
      .mockReturnValueOnce(createFfmpegProcessMock(''));

    const analyzer = new FfmpegVideoAnalyzer();
    const result = await analyzer.detectUniformIntervals('/tmp/input.mp4');

    expect(result).toEqual([
      { start: 5, end: 6.5 },
      { start: 30.2, end: 31 },
    ]);
  });

  it('detectUniformIntervals: black_start のみの行は無視される', async () => {
    spawnMock
      .mockReturnValueOnce(
        createFfmpegProcessMock('[blackdetect @ 0x...] black_start:5 black_duration:1.5')
      )
      .mockReturnValueOnce(createFfmpegProcessMock(''));

    const analyzer = new FfmpegVideoAnalyzer();
    const result = await analyzer.detectUniformIntervals('/tmp/input.mp4');

    expect(result).toEqual([]);
  });

  it('detectUniformIntervals: 均一フレームが存在しない動画では空配列を返す', async () => {
    spawnMock
      .mockReturnValueOnce(createFfmpegProcessMock(''))
      .mockReturnValueOnce(createFfmpegProcessMock(''));

    const analyzer = new FfmpegVideoAnalyzer();
    const result = await analyzer.detectUniformIntervals('/tmp/input.mp4');

    expect(result).toEqual([]);
  });

  it('detectUniformIntervals: 暗転・白転の両方の区間を返す', async () => {
    spawnMock
      .mockReturnValueOnce(
        createFfmpegProcessMock(
          '[blackdetect @ 0x...] black_start:5 black_end:6.5 black_duration:1.5'
        )
      )
      .mockReturnValueOnce(
        createFfmpegProcessMock(
          '[blackdetect @ 0x...] black_start:20 black_end:21.0 black_duration:1.0'
        )
      );

    const analyzer = new FfmpegVideoAnalyzer();
    const result = await analyzer.detectUniformIntervals('/tmp/input.mp4');

    expect(result).toEqual([
      { start: 5, end: 6.5 },
      { start: 20, end: 21 },
    ]);
  });

  it('probeVideoCodec: 最初の映像の形式を返し、-i だけで呼ぶ', async () => {
    spawnMock.mockReturnValue(
      createFfmpegProcessMock(
        [
          "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'input.mp4':",
          '  Duration: 00:00:20.00, start: 0.000000, bitrate: 3300 kb/s',
          '  Stream #0:0[0x1](und): Video: hevc (Main) (hev1 / 0x31766568), yuv420p(tv), 1920x1080, 60 fps',
          '  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, mono, fltp',
          'At least one output file must be specified',
        ].join('\n'),
        1
      )
    );

    const analyzer = new FfmpegVideoAnalyzer();

    await expect(analyzer.probeVideoCodec('https://example.com/input.mp4')).resolves.toBe('hevc');
    expect(spawnMock).toHaveBeenCalledWith('ffmpeg', [
      '-hide_banner',
      '-i',
      'https://example.com/input.mp4',
    ]);
  });

  it('probeVideoCodec: 映像が無いときは null を返す', async () => {
    spawnMock.mockReturnValue(
      createFfmpegProcessMock('  Stream #0:0(und): Audio: aac (LC), 44100 Hz, mono, fltp', 1)
    );

    const analyzer = new FfmpegVideoAnalyzer();

    await expect(analyzer.probeVideoCodec('/tmp/input.mp4')).resolves.toBeNull();
  });

  it('measureDuration: Duration 行から実際の長さを読む', async () => {
    spawnMock.mockReturnValue(
      createFfmpegProcessMock('  Duration: 01:02:03.50, start: 0.000000, bitrate: 1000 kb/s', 1)
    );

    const analyzer = new FfmpegVideoAnalyzer();

    await expect(analyzer.measureDuration('/tmp/input.mp4')).resolves.toEqual({
      durationSec: 3723.5,
      measured: true,
    });
  });

  it('measureDuration: 長さを読めないときは仮の 10 秒を、読めていない印つきで返す', async () => {
    spawnMock.mockReturnValue(createFfmpegProcessMock('Duration: N/A', 1));

    const analyzer = new FfmpegVideoAnalyzer();

    await expect(analyzer.measureDuration('/tmp/input.mp4')).resolves.toEqual({
      durationSec: 10,
      measured: false,
    });
  });

  it('getDurationSec: 読めたときは実際の長さ、読めないときは仮の 10 秒を返す', async () => {
    const analyzer = new FfmpegVideoAnalyzer();

    spawnMock.mockReturnValueOnce(createFfmpegProcessMock('Duration: 00:02:05.00, start: 0', 1));
    await expect(analyzer.getDurationSec('/tmp/input.mp4')).resolves.toBe(125);

    spawnMock.mockReturnValueOnce(createFfmpegProcessMock('', 1));
    await expect(analyzer.getDurationSec('/tmp/input.mp4')).resolves.toBe(10);
  });
});
