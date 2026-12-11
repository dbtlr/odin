import { configLoader, configPath } from '@odin/core';

// The configuration is read once, by the boot-time store open or the first request that needs it, and kept until restart.
export const loadConfig = configLoader(configPath({ env: process.env, cwd: process.cwd() }));
