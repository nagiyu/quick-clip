import fs from 'fs';
import path from 'path';
import type { NextConfig } from 'next';

/** 自前のワークスペースパッケージを判別する接頭辞 */
const WORKSPACE_SCOPE = '@nagiyu/';

const ERROR_MESSAGES = {
  PACKAGE_JSON_READ_FAILED: 'package.json の読み込みに失敗しました',
} as const;

/**
 * このサービスの package.json が依存する `@nagiyu/*` を列挙する。
 * 手書きの一覧は依存の増減に追従せず食い違うため、package.json から導く。
 */
function resolveWorkspaceDependencies(): string[] {
  const packageJsonPath = path.join(__dirname, 'package.json');
  let packageJson: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  try {
    packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${ERROR_MESSAGES.PACKAGE_JSON_READ_FAILED}: ${packageJsonPath} (${reason})`, {
      cause: error,
    });
  }

  const names = new Set([
    ...Object.keys(packageJson.dependencies ?? {}),
    ...Object.keys(packageJson.devDependencies ?? {}),
  ]);
  return [...names].filter((name) => name.startsWith(WORKSPACE_SCOPE));
}

const nextConfig: NextConfig = {
  output: 'standalone',
  // standalone にモノレポ内の共通 libs と node_modules を含めるため、トレースの起点をルートに固定する
  outputFileTracingRoot: path.resolve(__dirname, '..'),
  transpilePackages: resolveWorkspaceDependencies(),
  // AI エージェントから next dev を起動したときに、サービスのディレクトリへ AGENTS.md と CLAUDE.md を作らせない。エージェント向けの指示はリポジトリ直下に一本化している
  agentRules: false,
  experimental: {
    // agentRules とは別に、next dev が更新の案内を AGENTS.md へ書く。既定で有効なので止める
    agentUpgrade: false,
  },
};

export default nextConfig;
