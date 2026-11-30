<template>
  <footer class="app-footer">
    <p class="app-footer__text">
      <template v-if="resolvedPoweredName">
        <span class="app-footer__prefix">{{ poweredText }}</span>
        <a
          v-if="resolvedPoweredUrl"
          :href="resolvedPoweredUrl"
          class="app-footer__link"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ resolvedPoweredName }}
        </a>
        <span v-else class="app-footer__link">{{ resolvedPoweredName }}</span>
        <span
          v-if="resolvedBackendVersion"
          class="app-footer__version"
        >{{ resolvedBackendVersion }}</span>
        <span class="app-footer__sep" aria-hidden="true">·</span>
      </template>
      <span class="app-footer__prefix">{{ themeText }}</span>
      <a
        :href="resolvedAoboboUrl"
        class="app-footer__link"
        target="_blank"
        rel="noopener noreferrer"
      >
        AoBoBo
      </a>
      <span v-if="resolvedVersion" class="app-footer__version">{{ resolvedVersion }}</span>
    </p>
  </footer>
</template>

<script setup>
import { computed } from 'vue';
import { useStore } from 'vuex';
import { version as pkgVersion } from '../../package.json';
import config from '@/config';
import {
  BACKEND_TYPE,
  extractNezhaV1Version,
  formatVersionTag,
  getBackendBrandName,
  getBackendUrl,
  normalizeBackendType,
  resolveBackendVersionLabel,
} from '@/utils/backend-info';

const AOBOBO_REPO_URL = 'https://github.com/hi2shark/aobobo';

const props = defineProps({
  nezhaUrl: {
    type: String,
    default: null,
  },
  poweredName: {
    type: String,
    default: null,
  },
  backendVersion: {
    type: String,
    default: null,
  },
  showBackendVersion: {
    type: Boolean,
    default: true,
  },
  aoboboUrl: {
    type: String,
    default: null,
  },
  poweredText: {
    type: String,
    default: 'Powered by',
  },
  themeText: {
    type: String,
    default: 'Theme By',
  },
  version: {
    type: String,
    default: null,
  },
  showVersion: {
    type: Boolean,
    default: true,
  },
});

const store = useStore();

const backendType = computed(() => (
  config.init ? normalizeBackendType(config.aobobo.nezhaVersion) : null
));

const hasCustomPoweredName = computed(() => Boolean(
  props.poweredName || config.aobobo.poweredByName,
));

const resolvedPoweredName = computed(() => (
  props.poweredName
  || config.aobobo.poweredByName
  || getBackendBrandName(backendType.value)
));

const resolvedPoweredUrl = computed(() => (
  props.nezhaUrl
  || config.aobobo.poweredByUrl
  || getBackendUrl(backendType.value)
));

const rawDetectedBackendVersion = computed(() => {
  if (backendType.value === BACKEND_TYPE.SANTAIZI) {
    return store.state.stzBootstrap?.version || config.aobobo.backendVersion || '';
  }
  if (backendType.value === BACKEND_TYPE.NEZHA_V1) {
    return extractNezhaV1Version(store.state.setting) || config.aobobo.backendVersion || '';
  }
  if (backendType.value === BACKEND_TYPE.NEZHA_V0) {
    return config.aobobo.backendVersion || '';
  }
  return '';
});

const resolvedBackendVersion = computed(() => {
  if (!props.showVersion || !props.showBackendVersion) {
    return '';
  }
  const explicitVersion = props.backendVersion || config.aobobo.poweredByVersion;
  if (explicitVersion) {
    return formatVersionTag(explicitVersion);
  }
  if (hasCustomPoweredName.value) {
    return '';
  }
  return resolveBackendVersionLabel(backendType.value, rawDetectedBackendVersion.value);
});

const resolvedAoboboUrl = computed(() => props.aoboboUrl
  || config.aobobo.aoboboUrl
  || AOBOBO_REPO_URL);

const resolvedVersion = computed(() => {
  if (!props.showVersion) return null;
  return props.version
    || config.aobobo.aoboboVersion
    || pkgVersion
    || null;
});
</script>

<style lang="scss" scoped>
.app-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  font-size: 11px;
  font-family: var(--font-mono);
  color: var(--text-muted);
  background: transparent;
  border: none;
  border-radius: 0;
  backdrop-filter: none;
  box-shadow: none;
}

.app-footer__text {
  margin: 0;
  padding: 0;
  line-height: 1.4;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 0.35em;
}

.app-footer__prefix {
  opacity: 0.8;
}

.app-footer__link {
  color: var(--text-secondary);
  text-decoration: none;
  transition: color var(--transition-fast), opacity var(--transition-fast);

  &:hover,
  &:focus-visible {
    color: var(--primary-color);
    text-decoration: underline;
  }
}

.app-footer__sep {
  margin: 0 0.15em;
  opacity: 0.5;
}

.app-footer__version {
  opacity: 0.8;
}

.app-footer--absolute {
  min-height: 18px;
  margin: 0 0 6px;
  padding: 0 18px;
}

@media screen and (max-width: 768px) {
  .app-footer--absolute {
    position: absolute;
    bottom: 10px;
    left: 0;
    right: 0;
    z-index: 20;
    margin: 0;
    min-height: auto;
    padding: 8px;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
  }
}
</style>
