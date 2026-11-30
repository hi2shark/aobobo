import { reactive } from 'vue';
import {
  BACKEND_TYPE,
  extractNezhaV1Version,
  formatVersionTag,
  getBackendBrandName,
  normalizeBackendType,
} from '@/utils/backend-info';
import {
  loadProfile as loadNezhaV1Profile,
  loadSetting as loadNezhaV1Setting,
} from '@/utils/load-nezha-v1-config';
import { probeStzBootstrap } from '@/utils/load-stz-config';

const defaultNezhaVersion = import.meta.env.VITE_NEZHA_VERSION;

// 优先读取 $$aoboboConfig，同时兼容 nazhua-front 的 $$nazhuaConfig
const runtimeConfig = window.$$aoboboConfig || window.$$nazhuaConfig || {};

const hasRuntimeNezhaVersion = Object.prototype.hasOwnProperty.call(
  runtimeConfig,
  'nezhaVersion',
);
const initialNezhaVersion = hasRuntimeNezhaVersion
  ? normalizeBackendType(runtimeConfig.nezhaVersion)
  : normalizeBackendType(defaultNezhaVersion);

let runtimeTitleConfigured = typeof runtimeConfig.title === 'string' && runtimeConfig.title.trim() !== '';
let prefetchedStzBootstrap = null;
let prefetchedV1Setting = null;
let initPromise = null;

const config = reactive({
  init: false,
  aobobo: {
    backendVersion: '',
    apiMonitorPath: '/api/v1/monitor/{id}',
    showAvailability: false,
    apiAvailabilityPath: '/api/v1/server/availability',
    availabilityRefreshTime: 60,
    wsPath: '/ws',
    nezhaPath: '/nezha/',
    v0ServicePath: null,
    nezhaV0ConfigType: 'servers',
    v1ApiMetricsPath: '/api/v1/server/{id}/metrics',
    v1ApiMonitorPath: '/api/v1/server/{id}/service',
    v1ApiMonitorPathFallback: '/api/v1/service/{id}',
    v1ApiServicePath: '/api/v1/service',
    v1WsPath: '/api/v1/ws/server',
    v1GroupPath: '/api/v1/server-group',
    v1ApiSettingPath: '/api/v1/setting',
    v1ApiProfilePath: '/api/v1/profile',
    v1DashboardUrl: '/dashboard',
    v1HideNezhaDashboardBtn: false,
    stzBootstrapPath: '/api/v2/public/bootstrap',
    stzWsPath: '/ws/v2/public/runtime',
    stzApiServersPath: '/api/v2/public/servers',
    stzApiNetworkPath: '/api/v2/public/network/{id}',
    stzApiMetricsPath: '/api/v2/public/metrics/{id}',
    stzApiCycleTransferPath: '/api/v2/public/cycle-transfer',
    stzApiAvailabilityPath: '/api/v2/public/servers/{id}/availability',
    stzViewPasswordPath: '/api/v2/public/view-password/session',
    detailCycleTransferRefreshTime: 60,
    hideDetailCycleTransfer: false,
    hideDetailServerGlobe: false,
    globeActivityEffects: true,
    globeConnParticleDirection: 'in',
    monitorRefreshTime: 30,
    monitorChartType: 'multi',
    monitorChartTypeToggle: true,
    statsCostCurrency: 'CNY',
    defaultCostCurrency: 'CNY',
    exchangeRateEnabled: true,
    exchangeRateApiBase: 'https://api.frankfurter.dev/v2',
    exchangeRateCacheHours: 24,
    filterGPUKeywords: ['Virtual Display'],
    ...runtimeConfig,
    nezhaVersion: initialNezhaVersion,
    title: runtimeTitleConfigured
      ? runtimeConfig.title
      : getBackendBrandName(initialNezhaVersion),
  },
});

if (config.aobobo.nezhaVersion) {
  config.init = true;
}

export function hasCustomTitle() {
  return runtimeTitleConfigured;
}

export function consumePrefetchedStzBootstrap() {
  const data = prefetchedStzBootstrap;
  prefetchedStzBootstrap = null;
  return data;
}

export function consumePrefetchedV1Setting() {
  const data = prefetchedV1Setting;
  prefetchedV1Setting = null;
  return data;
}

function applyDetectedBackend(backendType, meta = {}) {
  config.aobobo.nezhaVersion = backendType;
  if (meta.backendVersion) {
    config.aobobo.backendVersion = formatVersionTag(meta.backendVersion);
  }
  if (!runtimeTitleConfigured) {
    const nextTitle = (typeof meta.siteName === 'string' && meta.siteName.trim())
      || getBackendBrandName(backendType);
    if (nextTitle) {
      config.aobobo.title = nextTitle;
    }
  }
  config.init = true;
}

export function mergeAoboboConfig(customConfig) {
  if (!customConfig || typeof customConfig !== 'object') {
    return;
  }
  Object.keys(customConfig).forEach((key) => {
    if (key === 'nezhaVersion') {
      const normalized = normalizeBackendType(customConfig[key]);
      config.aobobo.nezhaVersion = normalized;
      if (normalized) {
        config.init = true;
        if (!runtimeTitleConfigured && !config.aobobo.title) {
          config.aobobo.title = getBackendBrandName(normalized);
        }
      } else {
        config.init = false;
      }
      return;
    }
    if (key === 'title' && typeof customConfig[key] === 'string' && customConfig[key].trim() !== '') {
      runtimeTitleConfigured = true;
    }
    config.aobobo[key] = customConfig[key];
  });
}

// 保留 nazhua 的命名作为兼容别名
export const mergeNazhuaConfig = mergeAoboboConfig;
window.$mergeAoboboConfig = mergeAoboboConfig;
window.$mergeNazhuaConfig = mergeAoboboConfig;

export const hasRuntimeShowAvailability = Object.prototype.hasOwnProperty.call(
  runtimeConfig,
  'showAvailability',
);

export default config;

export const init = async () => {
  if (config.init && normalizeBackendType(config.aobobo.nezhaVersion)) {
    return;
  }
  if (initPromise) {
    await initPromise;
    return;
  }
  initPromise = (async () => {
    // 依次探测：santaizi 公开 bootstrap → v1 setting → v1 profile → 回退 v0
    const stzBootstrap = await probeStzBootstrap();
    if (stzBootstrap) {
      prefetchedStzBootstrap = stzBootstrap;
      applyDetectedBackend(BACKEND_TYPE.SANTAIZI, {
        siteName: stzBootstrap.brand,
        backendVersion: stzBootstrap.version,
      });
      return;
    }

    const v1Setting = await loadNezhaV1Setting(true);
    if (v1Setting) {
      prefetchedV1Setting = v1Setting;
      applyDetectedBackend(BACKEND_TYPE.NEZHA_V1, {
        siteName: v1Setting.config?.site_name || v1Setting.site_name,
        backendVersion: extractNezhaV1Version(v1Setting),
      });
      return;
    }

    const isV1Profile = await loadNezhaV1Profile(true);
    if (isV1Profile) {
      applyDetectedBackend(BACKEND_TYPE.NEZHA_V1);
      return;
    }

    applyDetectedBackend(BACKEND_TYPE.NEZHA_V0);
  })().finally(() => {
    initPromise = null;
  });

  await initPromise;
};
