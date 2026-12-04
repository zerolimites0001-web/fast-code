import os from 'node:os';
import path from 'node:path';

export const APP_DIR = path.join(os.homedir(), '.fast-code');
export const CONFIG_PATH = path.join(APP_DIR, 'config.json');
export const CACHE_PATH = path.join(APP_DIR, 'models-cache.json');
export const SESSIONS_DIR = path.join(APP_DIR, 'sessions');
export const SESSIONS_INDEX_PATH = path.join(APP_DIR, 'sessions-index.json');
export const DAEMON_SOCK_PATH = path.join(APP_DIR, 'daemon.sock');
export const DAEMON_PID_PATH = path.join(APP_DIR, 'daemon.pid');
