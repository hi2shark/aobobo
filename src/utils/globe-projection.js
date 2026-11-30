function multiplyMat4(a, b, out) {
  for (let col = 0; col < 4; col += 1) {
    const c = col * 4;
    const b0 = b[c];
    const b1 = b[c + 1];
    const b2 = b[c + 2];
    const b3 = b[c + 3];

    out[c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

const coordInputScratch = [0, 0, 0];

/**
 * Snapshot globe camera/matrices once per frame. Pre-multiplies view and
 * projection matrices once so projecting hundreds of markers/particles stays
 * allocation-free in the hot loop.
 * @param {object} chart
 * @param {{ width: number, height: number }} containerRect
 * @returns {object | null}
 */
export function createGlobeProjectionFrame(chart, containerRect) {
  if (!chart || !containerRect) {
    return null;
  }

  const globeModel = chart.getModel?.().getComponent?.('globe');
  const coordSys = globeModel?.coordinateSystem;
  if (!coordSys || !coordSys.viewGL) {
    return null;
  }

  const { camera } = coordSys.viewGL;
  camera.update();

  const cameraWorld = camera.worldTransform.array;
  const camX = cameraWorld[12];
  const camY = cameraWorld[13];
  const camZ = cameraWorld[14];
  const cameraDistance = Math.hypot(camX, camY, camZ);
  if (cameraDistance <= 0) {
    return null;
  }

  const viewProjectionMatrix = multiplyMat4(
    camera.projectionMatrix.array,
    camera.viewMatrix.array,
    new Float64Array(16),
  );

  return {
    coordSys,
    viewProjectionMatrix,
    camX,
    camY,
    camZ,
    cameraDistance,
    width: containerRect.width,
    height: containerRect.height,
  };
}

/**
 * Project a geographic point into screen coordinates using a frame snapshot.
 * Optionally reuses `out` to avoid object allocations and supports early
 * backface culling (`cullBackface`) for particle rendering.
 * @param {object} frame
 * @param {number} lng
 * @param {number} lat
 * @param {number} [altitude]
 * @param {{ x: number, y: number, visible: boolean } | null} [out]
 * @param {{ cullBackface?: boolean }} [options]
 * @returns {{ x: number, y: number, visible: boolean } | null}
 */
export function projectLatLngWithFrame(
  frame,
  lng,
  lat,
  altitude = 0,
  out = null,
  options = null,
) {
  if (!frame) {
    return null;
  }

  coordInputScratch[0] = lng;
  coordInputScratch[1] = lat;
  coordInputScratch[2] = altitude;
  const world = frame.coordSys.dataToPoint(coordInputScratch);
  const wx = world[0];
  const wy = world[1];
  const wz = world[2];

  const surfaceRadius = Math.hypot(wx, wy, wz);
  if (surfaceRadius <= 0) {
    return null;
  }

  const facing = (wx * frame.camX + wy * frame.camY + wz * frame.camZ)
    / (surfaceRadius * frame.cameraDistance);
  const horizonThreshold = surfaceRadius / frame.cameraDistance;
  const visible = facing > Math.min(1, horizonThreshold + 0.005);

  if (options?.cullBackface && !visible) {
    return null;
  }

  const m = frame.viewProjectionMatrix;
  const clipW = m[3] * wx + m[7] * wy + m[11] * wz + m[15];
  if (clipW <= 0) {
    return null;
  }

  const invW = 1 / clipW;
  const ndcZ = (m[2] * wx + m[6] * wy + m[10] * wz + m[14]) * invW;
  if (ndcZ < -1 || ndcZ > 1) {
    return null;
  }

  const ndcX = (m[0] * wx + m[4] * wy + m[8] * wz + m[12]) * invW;
  const ndcY = (m[1] * wx + m[5] * wy + m[9] * wz + m[13]) * invW;

  const x = (ndcX * 0.5 + 0.5) * frame.width;
  const y = (1 - (ndcY * 0.5 + 0.5)) * frame.height;

  if (out) {
    out.x = x;
    out.y = y;
    out.visible = visible;
    return out;
  }

  return { x, y, visible };
}

export function projectLatLngToScreen(chart, containerRect, lng, lat, altitude = 0) {
  const frame = createGlobeProjectionFrame(chart, containerRect);
  if (!frame) {
    return null;
  }
  return projectLatLngWithFrame(frame, lng, lat, altitude);
}

export default projectLatLngToScreen;
