import config from '@/config';
import request from '@/utils/request';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isJsonResponse(res) {
  const contentType = res?.headers?.['content-type'] || res?.headers?.['Content-Type'] || '';
  if (typeof contentType === 'string' && contentType && !contentType.toLowerCase().includes('json')) {
    return false;
  }
  return isPlainObject(res?.data);
}

function isNezhaV1Envelope(payload) {
  return isPlainObject(payload) && typeof payload.success === 'boolean';
}

export const loadServerGroup = async () => request({
  url: config.aobobo.v1GroupPath || config.aobobo.v1ApiGroupPath,
  method: 'GET',
}).then((res) => {
  if (res.status === 200 && isJsonResponse(res) && res.data.success === true) {
    const list = res.data?.data || [];
    return list.map((i) => ({
      ...i,
      name: i?.group?.name,
      count: i?.servers?.length,
    }));
  }
  return null;
}).catch((error) => {
  console.error('Failed to load server group:', error);
  return null;
});

export const loadSetting = async (check) => request({
  url: config.aobobo.v1ApiSettingPath,
  method: 'GET',
}).then((res) => {
  if (res.status === 200 && isJsonResponse(res) && res.data.success === true) {
    if (check) {
      return isPlainObject(res.data.data) ? res.data.data : null;
    }
    return res.data.data || {};
  }
  return null;
}).catch((error) => {
  if (!check) {
    console.error('Failed to load setting:', error);
  }
  return null;
});

export const loadProfile = async (check) => request({
  url: config.aobobo.v1ApiProfilePath,
  method: 'GET',
  ...(check ? { validateStatus: (status) => status === 200 || status === 401 } : {}),
}).then((res) => {
  if (check) {
    return (res.status === 200 || res.status === 401)
      && isJsonResponse(res)
      && isNezhaV1Envelope(res.data);
  }
  if (res.status === 200 && isJsonResponse(res) && res.data.success === true) {
    return res.data.data || {};
  }
  return null;
}).catch((error) => {
  if (!check) {
    console.error('Failed to load profile:', error);
  }
  return null;
});
