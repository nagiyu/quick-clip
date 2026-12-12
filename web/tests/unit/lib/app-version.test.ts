import { DEFAULT_APP_VERSION, getAppVersion } from '@/lib/app-version';

describe('getAppVersion', () => {
  const original = process.env.APP_VERSION;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.APP_VERSION;
    } else {
      process.env.APP_VERSION = original;
    }
  });

  it('APP_VERSION があれば、それを返す', () => {
    process.env.APP_VERSION = '2.2.1';
    expect(getAppVersion()).toBe('2.2.1');
  });

  it('APP_VERSION が無ければ、既定値を返す', () => {
    delete process.env.APP_VERSION;
    expect(getAppVersion()).toBe(DEFAULT_APP_VERSION);
  });

  it('APP_VERSION が空文字なら、既定値を返す', () => {
    process.env.APP_VERSION = '';
    expect(getAppVersion()).toBe(DEFAULT_APP_VERSION);
  });
});
