import { config } from 'dotenv';
import { resolve } from 'path';
import { createPlaywrightConfig } from '@nagiyu/playwright-config';

config({ path: resolve(__dirname, '.env.test') });

export default createPlaywrightConfig({});
