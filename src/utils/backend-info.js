export const BACKEND_TYPE = {
  SANTAIZI: 'santaizi',
  NEZHA_V1: 'v1',
  NEZHA_V0: 'v0',
};

export const NEZHA_SITE_URL = 'https://nezha.wiki';
export const SANTAIZI_REPO_URL = 'https://github.com/hi2shark/santaizi-dashboard';

/**
 * 规范化后端版本配置值
 * 支持 'v0' / 'v1' / 'santaizi'（兼容别名 'stz'，忽略大小写与前后空白）
 * 其他值（如 ''、'auto'、null）返回 null，交由运行时自动探测
 */
export function normalizeBackendType(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'v0') {
    return BACKEND_TYPE.NEZHA_V0;
  }
  if (normalized === 'v1') {
    return BACKEND_TYPE.NEZHA_V1;
  }
  if (normalized === 'santaizi' || normalized === 'stz') {
    return BACKEND_TYPE.SANTAIZI;
  }
  return null;
}

export function isSantaiziBackend(backendType) {
  return normalizeBackendType(backendType) === BACKEND_TYPE.SANTAIZI;
}

export function isNezhaBackend(backendType) {
  const normalized = normalizeBackendType(backendType);
  return normalized === BACKEND_TYPE.NEZHA_V0 || normalized === BACKEND_TYPE.NEZHA_V1;
}

/**
 * 获取后端品牌名称（未探测完成时返回空字符串，避免闪现错误品牌）
 */
export function getBackendBrandName(backendType) {
  const normalized = normalizeBackendType(backendType);
  if (normalized === BACKEND_TYPE.SANTAIZI) {
    return '三太子监控';
  }
  if (normalized === BACKEND_TYPE.NEZHA_V0 || normalized === BACKEND_TYPE.NEZHA_V1) {
    return '哪吒监控';
  }
  return '';
}

/**
 * 获取后端官网/项目链接（未探测完成时返回空字符串）
 */
export function getBackendUrl(backendType) {
  const normalized = normalizeBackendType(backendType);
  if (normalized === BACKEND_TYPE.SANTAIZI) {
    return SANTAIZI_REPO_URL;
  }
  if (normalized === BACKEND_TYPE.NEZHA_V0 || normalized === BACKEND_TYPE.NEZHA_V1) {
    return NEZHA_SITE_URL;
  }
  return '';
}

/**
 * 获取首页初始化连接提示文案
 */
export function getBackendLoadingText(backendType) {
  const normalized = normalizeBackendType(backendType);
  if (normalized === BACKEND_TYPE.SANTAIZI) {
    return '正在连接三太子探针...';
  }
  if (normalized === BACKEND_TYPE.NEZHA_V0 || normalized === BACKEND_TYPE.NEZHA_V1) {
    return '正在连接哪吒探针...';
  }
  return '正在连接探针服务...';
}

/**
 * 规范化版本号展示文本（如 "2.1.0" -> "v2.1.0"、"v1.12.0" -> "v1.12.0"、"dev" -> "dev"）
 */
export function formatVersionTag(rawVersion) {
  if (typeof rawVersion !== 'string') {
    return '';
  }
  const trimmed = rawVersion.trim();
  if (!trimmed) {
    return '';
  }
  if (/^[vV]\d/.test(trimmed)) {
    return `v${trimmed.slice(1)}`;
  }
  if (/^\d/.test(trimmed)) {
    return `v${trimmed}`;
  }
  return trimmed;
}

/**
 * 从哪吒 v1 setting 响应提取后端版本
 */
export function extractNezhaV1Version(setting) {
  if (!setting || typeof setting !== 'object') {
    return '';
  }
  const raw = setting.version || setting.config?.version;
  return formatVersionTag(raw);
}

/**
 * 解析用于页脚展示的后端版本文本
 * - santaizi：优先展示 bootstrap 返回的真实版本号（如 v2.1.0），无则返回空字符串
 * - v1：优先展示 setting 返回的真实版本号（如 v1.12.2），无则回退 'v1'
 * - v0：优先展示显式版本号，无则回退 'v0'
 * - 未识别完成：返回空字符串
 */
export function resolveBackendVersionLabel(backendType, rawVersion = '') {
  const normalized = normalizeBackendType(backendType);
  if (!normalized) {
    return '';
  }
  const formatted = formatVersionTag(rawVersion);
  if (formatted) {
    return formatted;
  }
  if (normalized === BACKEND_TYPE.NEZHA_V1) {
    return 'v1';
  }
  if (normalized === BACKEND_TYPE.NEZHA_V0) {
    return 'v0';
  }
  return '';
}
