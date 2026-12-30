import path from 'node:path';
import { readJson } from './atomic-json.mjs';
import { DEFAULT_THRESHOLDS } from './account-state.mjs';

export const DEFAULT_SETTINGS = {
  port: 18320,
  // 프록시를 거친 요청에 허용할 Host. 루프백은 항상 허용된다. 예: 'my-pc.example.ts.net:9443'
  allowedHosts: [],
  thresholds: DEFAULT_THRESHOLDS,
  labels: {},
};

export function loadSettings(dataDir) {
  let user = {};
  try { user = readJson(path.join(dataDir, 'settings.json')); } catch (e) { if (e.code !== 'ENOENT') throw new Error('settings.json을 읽을 수 없습니다'); }
  return { ...DEFAULT_SETTINGS, ...user, collectorPath: path.join(dataDir, '..', 'collector', 'quota.json'),
    usagePath: path.join(dataDir, '..', 'collector', 'usage.json'),
    activityPath: path.join(dataDir, '..', 'collector', 'activity.json'),
    thresholds: { ...DEFAULT_THRESHOLDS, ...user.thresholds } };
}
