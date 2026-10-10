<template>
  <div class="server-detail-header">
    <div class="server-identity">
      <div class="server-flag-box">
        <server-flag :info="info" />
      </div>
      <div class="server-name-and-meta">
        <div class="server-name-row">
          <h2 class="server-name">{{ info.Name }}</h2>
          <span class="server-status-badge">
            <span :class="['status-dot', info.online === 1 ? 'online' : 'offline']" />
            <span>{{ info.online === 1 ? '在线' : '离线' }}</span>
          </span>
          <span
            v-if="availabilityText && store.state.showAvailability"
            :class="['server-status-badge', 'server-status-badge--availability', availabilityClass]"
          >
            <i class="ri-shield-check-line" />
            <span>可用 {{ availabilityText }}%</span>
          </span>
        </div>

        <div
          v-if="slogan"
          class="slogan-content"
        >
          <span>“{{ slogan }}”</span>
        </div>
        <div
          v-else-if="cpuInfo?.model"
          class="cpu-model-info"
        >
          <span
            v-if="cpuInfo.company"
            class="cpu-company"
            :class="'cpu-company--' + cpuInfo.company.toLowerCase()"
          >
            {{ cpuInfo.company }}
          </span>
          <span
            v-if="cpuInfo.model"
            class="cpu-model"
          >
            {{ cpuInfo.model }}
          </span>
          <span
            v-if="cpuInfo.modelNum"
            class="cpu-model-num"
          >
            {{ cpuInfo.modelNum }}
          </span>
        </div>

        <div
          v-if="regionLabel || systemOSLabel || cpuAndMemAndDisk"
          class="meta-tag-row"
        >
          <span
            v-if="regionLabel"
            class="meta-tag meta-tag--region"
          >
            <i class="ri-map-pin-line" />
            {{ regionLabel }}
          </span>
          <span
            v-if="systemOSLabel"
            class="meta-tag meta-tag--os"
          >
            <i :class="systemOSIcon" />
            {{ systemOSLabel }}
          </span>
          <span
            v-if="cpuAndMemAndDisk"
            class="meta-tag meta-tag--spec"
          >
            <i class="ri-cpu-line" />
            {{ cpuAndMemAndDisk }}
          </span>
        </div>
      </div>
    </div>

    <button
      v-if="showDetailGlobe"
      type="button"
      class="globe-focus-btn globe-focus-btn--visual"
      :aria-label="`在地球上查看 ${info?.Name || '服务器'}`"
      @click="viewOnGlobe"
    >
      <server-detail-globe :location="detailGlobeLocation" />
    </button>

    <button
      v-else-if="showFallbackFocusButton"
      type="button"
      class="globe-focus-btn globe-focus-btn--text"
      @click="viewOnGlobe"
    >
      <i class="ri-earth-line" />
      <span>在地球上查看</span>
    </button>
  </div>
</template>

<script setup>
import {
  computed,
  defineAsyncComponent,
  h,
} from 'vue';
import { useRouter } from 'vue-router';
import { useStore } from 'vuex';
import * as hostUtils from '@/utils/host';
import { resolveServerLocation } from '@/utils/world-map';
import truncateDecimal from '@/utils/number';
import useServerInfo from '@/composables/server-info';
import ServerFlag from '@/components/server-flag.vue';
import config from '@/config';

const ServerDetailGlobePlaceholder = {
  render: () => h('div', { class: 'server-detail-globe-placeholder' }),
};

const ServerDetailGlobe = defineAsyncComponent({
  loader: () => import('@/components/server-detail/server-detail-globe.vue'),
  loadingComponent: ServerDetailGlobePlaceholder,
  delay: 0,
});

const props = defineProps({
  info: {
    type: Object,
    default: () => ({}),
  },
});

const router = useRouter();
const store = useStore();

const { cpuAndMemAndDisk } = useServerInfo({ props });

const slogan = computed(() => props.info?.PublicNote?.customData?.slogan);
const cpuInfo = computed(() => hostUtils.getCPUInfo(props.info?.Host?.CPU?.[0]));
const systemOSLabel = computed(() => {
  if (props.info?.Host?.Platform) {
    return hostUtils.getSystemOSLabel(props.info.Host.Platform);
  }
  return '';
});

const systemOSIcon = computed(() => {
  if (props.info?.Host?.Platform) {
    return hostUtils.getPlatformLogoIconClassName(props.info.Host.Platform);
  }
  return 'ri-server-line';
});

const resolvedLocation = computed(() => resolveServerLocation(props.info));

const availabilityValue = computed(() => {
  const value = props.info?.availability;
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return null;
  }
  return Number(value);
});

const availabilityText = computed(() => {
  if (availabilityValue.value === null) return '';
  return truncateDecimal(availabilityValue.value, 2);
});

const availabilityClass = computed(() => {
  if (availabilityValue.value === null) return '';
  if (availabilityValue.value >= 99) return 'availability-status--success';
  if (availabilityValue.value >= 95) return 'availability-status--warning';
  return 'availability-status--danger';
});

function normalizeCountryCode(code) {
  if (typeof code !== 'string') {
    return '';
  }
  const normalized = code.trim().toUpperCase();
  if (normalized === 'UK') {
    return 'GB';
  }
  return /^[A-Z]{2}$/.test(normalized) ? normalized : '';
}

const locationCode = computed(() => resolvedLocation.value?.code || '');
const countryCode = computed(() => normalizeCountryCode(props.info?.Host?.CountryCode)
  || normalizeCountryCode(resolvedLocation.value?.aliasCode));

const detailGlobeLocation = computed(() => {
  const loc = resolvedLocation.value;
  if (!loc) {
    return {};
  }

  return {
    ...loc,
    countryCode: countryCode.value,
  };
});

const hideDetailGlobe = computed(() => config.aobobo?.hideDetailServerGlobe === true);
const showDetailGlobe = computed(() => !!locationCode.value && !hideDetailGlobe.value);
const showFallbackFocusButton = computed(() => !!locationCode.value && hideDetailGlobe.value);

const regionLabel = computed(() => {
  const loc = resolvedLocation.value;
  if (!loc) {
    return '';
  }
  if (loc.source === 'manual') {
    return loc.name || '自定义位置';
  }
  return loc.name || loc.code;
});

function viewOnGlobe() {
  if (!locationCode.value) {
    return;
  }
  store.dispatch('focusGlobeOnServer', {
    code: locationCode.value,
    name: props.info?.Name || '',
  });
  router.push({
    name: 'Home',
  });
}
</script>

<style lang="scss" scoped>
.server-detail-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  transition: 0.3s;

  .server-identity {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 1 1 auto;
    min-width: 0;
  }

  .server-flag-box {
    --flag-size: 48px;
    position: relative;
    flex: 0 0 auto;
    width: calc(var(--flag-size) * 1.33333333);
    height: var(--flag-size);
    border-radius: 12px;
    overflow: hidden;
    border: 1px solid var(--border-color);
    box-shadow: var(--shadow-sm);

    .server-flag {
      position: absolute;
      top: 50%;
      left: 50%;
      width: calc(var(--flag-size) * 1.33333333);
      height: var(--flag-size);
      line-height: var(--flag-size);
      font-size: var(--flag-size);
      transform: translate(-50%, -50%);
    }
  }

  .server-name-and-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .server-name-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .server-name {
    min-width: 0;
    line-height: 1.2;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }

  .server-status-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--panel-chip-border);
    background: var(--panel-chip-bg);
    font-size: 11px;
    font-family: var(--font-mono);
    font-weight: 600;
    color: var(--panel-chip-text);
    white-space: nowrap;

    .status-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;

      &.online {
        background: var(--accent-success);
        box-shadow: var(--status-online-glow);
      }

      &.offline {
        background: var(--accent-danger);
        box-shadow: var(--status-offline-glow);
      }
    }

    &--availability {
      gap: 3px;

      &.availability-status--success {
        color: var(--accent-success);
        border-color: rgba(var(--accent-success-rgb), 0.3);
        background: rgba(var(--accent-success-rgb), 0.1);
      }

      &.availability-status--warning {
        color: var(--accent-warning);
        border-color: rgba(229, 160, 38, 0.35);
        background: rgba(229, 160, 38, 0.12);
      }

      &.availability-status--danger {
        color: var(--accent-danger);
        border-color: rgba(var(--accent-danger-rgb), 0.35);
        background: rgba(var(--accent-danger-rgb), 0.12);
      }

      i {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        line-height: 1;
      }
    }
  }

  .globe-focus-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    border: 1px solid var(--button-subtle-border);
    background: var(--button-subtle-bg);
    color: var(--text-secondary);
    cursor: pointer;
    transition:
      color var(--transition-fast),
      background var(--transition-fast),
      border-color var(--transition-fast),
      box-shadow var(--transition-fast),
      transform var(--transition-fast);

    &:hover,
    &:focus-visible {
      color: var(--text-on-accent);
      background: var(--button-active-bg);
      border-color: var(--button-active-border);
      box-shadow: var(--button-active-shadow);
      transform: translateY(-1px);
    }

    &:focus-visible {
      outline: 2px solid rgba(var(--accent-primary-rgb), 0.42);
      outline-offset: 3px;
    }
  }

  .globe-focus-btn--visual {
    --detail-globe-size: 144px;
    position: relative;
    width: var(--detail-globe-size);
    height: var(--detail-globe-size);
    padding: 0;
    border-color: transparent;
    border-radius: 0;
    overflow: visible;
    background: transparent;
    box-shadow: none;

    &:hover,
    &:focus-visible {
      background: transparent;
      border-color: transparent;
      box-shadow: none;
      transform: none;
    }
  }

  .server-detail-globe-placeholder {
    width: 100%;
    height: 100%;
    background: transparent;
  }

  .globe-focus-btn--text {
    gap: 5px;
    height: 32px;
    padding: 0 12px;
    border-radius: 999px;
    border: 1px solid var(--button-subtle-border);
    background: var(--button-subtle-bg);
    color: var(--text-secondary);
    font-size: 13px;
    font-weight: 600;
    line-height: 1;

    i {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      line-height: 1;
    }

    span {
      line-height: 1;
    }
  }

  .slogan-content {
    color: var(--text-secondary);
    line-height: 1.35;
    font-size: 12px;
  }

  .cpu-model-info {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    line-height: 1.35;
    color: var(--text-secondary);
    font-size: 12px;

    .cpu-company {
      height: 20px;
      line-height: 20px;
      padding: 0 5px;
      border-radius: 4px;
      color: #111;
      background: #e0fcff;
      font-size: 10px;
      font-weight: 700;

      &--intel {
        text-transform: lowercase;
        color: #fff;
        background: #0068b5;
      }

      &--amd {
        font-weight: bold;
      }

      &--apple {
        font-weight: 600;
        border-radius: 4px;
      }
    }

    .cpu-model {
      color: var(--text-primary);
      font-weight: 500;
    }

    .cpu-model-num {
      color: var(--text-muted);
    }
  }

  .meta-tag-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .meta-tag {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 22px;
    padding: 0 7px;
    border-radius: 5px;
    font-size: 11px;
    font-weight: 500;
    line-height: 1;
    color: var(--text-secondary);
    background: var(--panel-stat-bg);
    border: 1px solid var(--panel-stat-border);

    i {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      line-height: 1;
      color: var(--accent-primary);
    }
  }
}

@media screen and (max-width: 768px) {
  .server-detail-header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: 8px;
    padding: 8px 12px;

    .server-identity {
      gap: 10px;
      min-width: 0;
    }

    .server-flag-box {
      --flag-size: 30px;
      border-radius: 6px;
    }

    .server-name-and-meta {
      gap: 3px;
    }

    .server-name {
      font-size: 15px;
    }

    .globe-focus-btn--visual {
      --detail-globe-size: 112px;
    }

    &:has(.globe-focus-btn--visual) {
      .server-identity {
        display: contents;
      }

      .server-name-and-meta {
        grid-column: 1;
        grid-row: 1 / span 2;
        align-self: start;
      }

      .globe-focus-btn--visual {
        grid-column: 2;
        grid-row: 1;
      }

      .server-flag-box {
        grid-column: 2;
        grid-row: 2;
        justify-self: center;
        align-self: start;
      }
    }

    .globe-focus-btn--text {
      grid-column: 1 / -1;
      width: 100%;
      justify-content: center;
      height: 28px;
      font-size: 12px;
    }
  }
}

@media screen and (max-width: 480px) {
  .server-detail-header {
    gap: 8px;
    padding: 8px 10px;

    .server-identity {
      gap: 8px;
    }

    .server-flag-box {
      --flag-size: 26px;
    }

    .server-name-row {
      gap: 6px;
    }

    .server-name {
      font-size: 14px;
    }

    .server-status-badge,
    .meta-tag {
      height: 20px;
      padding: 0 6px;
      font-size: 10px;
    }

    .globe-focus-btn--visual {
      --detail-globe-size: 150px;
    }

    &:has(.globe-focus-btn--visual) {
      grid-template-columns: minmax(0, 1fr) 150px;
      column-gap: 8px;
      row-gap: 4px;

      .server-name-and-meta {
        display: contents;
      }

      .server-name-row {
        grid-column: 1;
        grid-row: 1;
        align-self: end;
        min-width: 0;
      }

      .cpu-model-info,
      .slogan-content {
        grid-column: 1;
        grid-row: 2;
        align-self: start;
        min-width: 0;
      }

      .globe-focus-btn--visual {
        grid-column: 2;
        grid-row: 1 / span 2;
        align-self: center;
      }

      .server-flag-box {
        grid-column: 2;
        grid-row: 3;
        justify-self: center;
        align-self: start;
      }

      .meta-tag-row {
        grid-column: 1 / -1;
        grid-row: 4;
        align-self: start;
      }
    }
  }
}
</style>
