import { createHealthRoute } from '@nagiyu/nextjs';
import { getAppVersion } from '@/lib/app-version';

export const GET = createHealthRoute({
  service: 'quick-clip',
  version: getAppVersion(),
});
