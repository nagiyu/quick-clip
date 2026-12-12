/**
 * 画面とヘルスチェックに出す版。
 *
 * デプロイでは APP_VERSION が必ず渡る。無いのはローカルで起動したときだけで、
 * そのときの既定値は Dockerfile のビルド引数と CDK の既定値にそろえる。
 */
export const DEFAULT_APP_VERSION = '0.1.0';

export function getAppVersion(): string {
  return process.env.APP_VERSION || DEFAULT_APP_VERSION;
}
