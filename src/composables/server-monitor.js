const lineColorMap = {};
const lineColors = [];
const defaultColors = [
  '#4e90ff', '#27c975', '#ffbe56', '#ff687e',
  '#70f3ff', '#a78bfa', '#fb923c', '#38bdf8',
  '#f472b6', '#34d399', '#fbbf24', '#f87171',
  '#22d3ee', '#c084fc', '#fb923c', '#2dd4bf',
];

const DEFAULT_STEP_MS = 60000;
const MIN_STEP_MS = 1000;
const GAP_FACTOR = 1.5;

export function getThreshold(data) {
  const filteredData = data.filter((value) => Number.isFinite(value) && value > 0);

  if (filteredData.length === 0) {
    return {
      median: 0,
      tolerancePercent: 0.2,
      min: 0,
      max: 0,
    };
  }

  const sortedData = [...filteredData].sort((a, b) => a - b);
  const len = sortedData.length;
  const trimCount = Math.floor(len * 0.1);

  let dataForMedian;
  if (trimCount >= 1) {
    dataForMedian = sortedData.slice(trimCount, len - trimCount);
  } else {
    dataForMedian = sortedData;
  }

  const medianLen = dataForMedian.length;
  const median = medianLen % 2 === 0
    ? (dataForMedian[medianLen / 2 - 1] + dataForMedian[medianLen / 2]) / 2
    : dataForMedian[Math.floor(medianLen / 2)];

  let tolerancePercent;
  if (median <= 10) {
    tolerancePercent = 0.50;
  } else if (median <= 30) {
    tolerancePercent = 0.35;
  } else if (median <= 50) {
    tolerancePercent = 0.25;
  } else if (median <= 100) {
    tolerancePercent = 0.20;
  } else {
    tolerancePercent = 0.15;
  }

  return {
    median,
    tolerancePercent,
    min: sortedData[0],
    max: sortedData[len - 1],
  };
}

/**
 * 估算监控序列的实际采样步长（毫秒）
 * 兼容整分对齐（Nezha v0/v1）、秒级漂移（santaizi ~61s）及长周期降采样（TSDB 7d/30d）
 * @param {Array<{ time: number }>} points 已按时间升序排列的点集
 * @returns {number}
 */
export function estimateMonitorStepMs(points) {
  const deltas = [];
  for (let idx = 1; idx < points.length; idx += 1) {
    const dt = points[idx].time - points[idx - 1].time;
    if (dt > 0) {
      deltas.push(dt);
    }
  }
  if (!deltas.length) {
    return DEFAULT_STEP_MS;
  }
  deltas.sort((a, b) => a - b);
  const mid = Math.floor(deltas.length / 2);
  const medianDt = deltas.length % 2 === 0
    ? Math.round((deltas[mid - 1] + deltas[mid]) / 2)
    : deltas[mid];
  return Math.max(medianDt, MIN_STEP_MS);
}

/**
 * 基于真实采样时间戳构建监控时间轴，仅在超过采样步长阈值时补齐断档空点
 * @param {object} params
 * @param {number[]} params.createdAt 时间戳数组（毫秒）
 * @param {number[]} params.avgDelayList 延迟数组（毫秒，<= 0 视为探测失败）
 * @param {number} params.acceptShowTime 展示窗口起点（毫秒）
 * @param {number} params.nowTime 当前参考时间（毫秒）
 * @param {boolean} params.isPeriodRange 是否为 7d/30d 长周期（直接按接口返回范围展示）
 * @returns {Array<{ time: number, delay: number | null }>}
 */
export function buildMonitorTimeline({
  createdAt,
  avgDelayList,
  acceptShowTime,
  nowTime,
  isPeriodRange,
}) {
  if (!Array.isArray(createdAt) || !createdAt.length) {
    return [];
  }

  const delays = Array.isArray(avgDelayList) ? avgDelayList : [];
  const pointMap = new Map();
  createdAt.forEach((rawTime, index) => {
    const time = Number(rawTime);
    if (!Number.isFinite(time)) {
      return;
    }
    const rawDelay = Number(delays[index]);
    const validDelay = Number.isFinite(rawDelay) && rawDelay > 0 ? rawDelay : null;
    const prev = pointMap.get(time);
    if (prev === undefined || validDelay !== null) {
      pointMap.set(time, validDelay);
    }
  });

  const allPoints = Array.from(pointMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([time, delay]) => ({ time, delay }));

  if (!allPoints.length) {
    return [];
  }

  const stepMs = estimateMonitorStepMs(allPoints);
  const gapThreshold = stepMs * GAP_FACTOR;
  const earliestTimestamp = allPoints[0].time;
  const latestTimestamp = allPoints[allPoints.length - 1].time;
  const endTime = Math.max(nowTime, latestTimestamp);
  const actualStartTime = isPeriodRange
    ? earliestTimestamp
    : Math.max(acceptShowTime, earliestTimestamp);

  const inRangePoints = isPeriodRange
    ? allPoints
    : allPoints.filter((point) => point.time >= acceptShowTime);

  const timeline = [];
  if (!inRangePoints.length) {
    const emptySlots = Math.max(1, Math.floor((endTime - actualStartTime) / stepMs));
    for (let k = 0; k < emptySlots; k += 1) {
      timeline.push({
        time: actualStartTime + k * stepMs,
        delay: null,
      });
    }
    return timeline;
  }

  const leadingGap = inRangePoints[0].time - actualStartTime;
  if (leadingGap > gapThreshold) {
    const leadingMissing = Math.floor(leadingGap / stepMs);
    for (let k = 0; k < leadingMissing; k += 1) {
      timeline.push({
        time: actualStartTime + Math.round((leadingGap * k) / leadingMissing),
        delay: null,
      });
    }
  }

  inRangePoints.forEach((point, index) => {
    if (index > 0) {
      const prevTime = inRangePoints[index - 1].time;
      const gap = point.time - prevTime;
      if (gap > gapThreshold) {
        const missingCount = Math.max(1, Math.round(gap / stepMs) - 1);
        for (let k = 1; k <= missingCount; k += 1) {
          timeline.push({
            time: prevTime + Math.round((gap * k) / (missingCount + 1)),
            delay: null,
          });
        }
      }
    }
    timeline.push(point);
  });

  const lastTime = inRangePoints[inRangePoints.length - 1].time;
  const trailingGap = endTime - lastTime;
  if (trailingGap > gapThreshold) {
    const trailingMissing = Math.floor(trailingGap / stepMs);
    for (let k = 1; k <= trailingMissing; k += 1) {
      timeline.push({
        time: lastTime + Math.round((trailingGap * k) / trailingMissing),
        delay: null,
      });
    }
  }

  return timeline;
}

export function getLineColor(name) {
  if (lineColorMap[name]) {
    return lineColorMap[name];
  }
  const color = defaultColors[lineColors.length % defaultColors.length];
  lineColorMap[name] = color;
  lineColors.push(color);
  return color;
}
