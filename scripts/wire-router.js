/**
 * @fileoverview Fast Hardware 代价感知正交分轨连线路由器与电气语义配色模块。
 * - 支持多元件严格避障（不穿越元件本体）、10px 网格平行分轨（消除多线重合叠粗）、
 *   拐弯惩罚（减少锯齿）、短线优先同心包络排布，以及精确引脚坐标回锚（无微小错位折角）。
 * - 配色方案严格对齐元件绘制页的 5 类引脚类型（电源正红、接地黑、数字/I2C 绿、模拟黄、特殊紫），相邻允许同色。
 * - 同时兼容浏览器 `<script>` 全局挂载（`window.FastHardwareWireRouter`）与 Node CommonJS 导入。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FastHardwareWireRouter = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** 电气语义连线色板（与元件绘制页 5 类引脚类型一一对应） */
  const WIRE_SEMANTIC_COLORS = Object.freeze({
    power: '#e53935',       // 电源正极：正红
    ground: '#212529',      // 接地：深炭黑
    digital_io: '#2e9e45',  // 数字 I/O（含 I2C SDA/SCL 等）：Wokwi 翠绿
    analog_io: '#d99b00',   // 模拟 I/O：清晰琥珀黄（白底可读）
    special: '#7c3aed',     // 特殊引脚：紫色
    default: '#2e9e45'      // 默认回退：翠绿
  });

  const GROUND_NAME_RE = /^(GND|AGND|DGND|PGND|V-|B-|BAT-|VSS|COM)$/i;
  const POWER_NAME_RE = /^(VCC|VDD|VIN|VBUS|5V|3V3|3\.3V|12V|V\+|B\+|BAT\+|PWR|POWER|\+5V|\+3V3)$/i;

  /** 四个正交移动方向：0=右(+x), 1=左(-x), 2=下(+y), 3=上(-y) */
  const DIRS = [
    { dx: 1, dy: 0, opp: 1, horiz: true },
    { dx: -1, dy: 0, opp: 0, horiz: true },
    { dx: 0, dy: 1, opp: 3, horiz: false },
    { dx: 0, dy: -1, opp: 2, horiz: false }
  ];

  /** 默认路由代价与几何参数 */
  const DEFAULT_OPTIONS = Object.freeze({
    gridSize: 10,
    canvasPadding: 180,
    hardMargin: 8,
    softMarginInner: 22,
    softMarginOuter: 34,
    softCostInner: 5,
    softCostOuter: 2,
    exitMinDistance: 12,
    stepCost: 1,
    turnCost: 11,
    overlapCost: 58,
    crossCost: 7,
    nodeTouchCost: 4,
    heuristicWeight: 1.45,
    maxExpansions: 120000
  });

  /**
   * 轻量二叉最小堆（基于平行数组，避免 A* 热点循环产生大量 GC 对象）。
   */
  class MinHeap {
    constructor() {
      /** @type {number[]} */
      this.states = [];
      /** @type {number[]} */
      this.priorities = [];
      this.size = 0;
    }

    /**
     * 入堆。
     * @param {number} state
     * @param {number} priority
     */
    push(state, priority) {
      let i = this.size++;
      this.states[i] = state;
      this.priorities[i] = priority;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (this.priorities[parent] <= priority) break;
        this.states[i] = this.states[parent];
        this.priorities[i] = this.priorities[parent];
        i = parent;
      }
      this.states[i] = state;
      this.priorities[i] = priority;
    }

    /**
     * 弹出最小代价状态。
     * @returns {number}
     */
    pop() {
      const top = this.states[0];
      const n = --this.size;
      if (n > 0) {
        const lastState = this.states[n];
        const lastPrio = this.priorities[n];
        let i = 0;
        const half = n >> 1;
        while (i < half) {
          let child = (i << 1) + 1;
          const right = child + 1;
          if (right < n && this.priorities[right] < this.priorities[child]) {
            child = right;
          }
          if (lastPrio <= this.priorities[child]) break;
          this.states[i] = this.states[child];
          this.priorities[i] = this.priorities[child];
          i = child;
        }
        this.states[i] = lastState;
        this.priorities[i] = lastPrio;
      }
      return top;
    }
  }

  /**
   * 根据两端引脚的类型与名称，推断连线的电气语义颜色（对齐元件绘制页 5 类引脚）。
   * 优先级：用户显式 customColor > 接地(黑) > 电源(红) > 模拟(黄) > 特殊(紫) > 数字I/O与I2C(绿)。
   * @param {{ type?: string, pinName?: string } | null | undefined} sourcePin
   * @param {{ type?: string, pinName?: string } | null | undefined} targetPin
   * @param {{ customColor?: string } | null | undefined} [style]
   * @returns {string}
   */
  function resolveWireSemanticColor(sourcePin, targetPin, style) {
    if (style && typeof style.customColor === 'string' && style.customColor.trim()) {
      return style.customColor.trim();
    }

    const pins = [sourcePin, targetPin].filter(Boolean);
    const types = pins.map((p) => String(p.type || '').trim().toLowerCase());
    const names = pins.map((p) => String(p.pinName || '').trim());

    if (types.includes('ground') || names.some((n) => GROUND_NAME_RE.test(n))) {
      return WIRE_SEMANTIC_COLORS.ground;
    }
    if (types.includes('power') || names.some((n) => POWER_NAME_RE.test(n))) {
      return WIRE_SEMANTIC_COLORS.power;
    }
    if (types.includes('analog_io')) {
      return WIRE_SEMANTIC_COLORS.analog_io;
    }
    if (types.includes('special')) {
      return WIRE_SEMANTIC_COLORS.special;
    }
    if (types.includes('digital_io')) {
      return WIRE_SEMANTIC_COLORS.digital_io;
    }
    return WIRE_SEMANTIC_COLORS.default;
  }

  /**
   * 计算元件旋转后的世界坐标轴对齐包围盒（AABB）。
   * @param {{ id: string, position: { x: number, y: number }, rotation?: number, width?: number, height?: number, data?: { dimensions?: { width?: number, height?: number } } }} comp
   * @returns {{ id: string, minX: number, maxX: number, minY: number, maxY: number }}
   */
  function getComponentBoundingBox(comp) {
    const cx = Number(comp?.position?.x) || 0;
    const cy = Number(comp?.position?.y) || 0;
    const rawW = Number(comp?.width ?? comp?.data?.dimensions?.width) || 80;
    const rawH = Number(comp?.height ?? comp?.data?.dimensions?.height) || 60;
    const rot = ((((Number(comp?.rotation) || 0) % 360) + 360) % 360);
    const swapped = rot === 90 || rot === 270;
    const w = swapped ? rawH : rawW;
    const h = swapped ? rawW : rawH;
    return {
      id: String(comp?.id || ''),
      minX: cx - w / 2,
      maxX: cx + w / 2,
      minY: cy - h / 2,
      maxY: cy + h / 2
    };
  }

  /**
   * 将引脚方向向量映射到四方向索引。
   * @param {{ dx: number, dy: number } | null | undefined} dir
   * @returns {number} 0=右, 1=左, 2=下, 3=上
   */
  function vectorToDirIndex(dir) {
    const dx = Number(dir?.dx) || 0;
    const dy = Number(dir?.dy) || 0;
    if (Math.abs(dx) >= Math.abs(dy)) {
      return dx >= 0 ? 0 : 1;
    }
    return dy >= 0 ? 2 : 3;
  }

  /**
   * 合并共线点并去除零长度冗余点。
   * @param {Array<{ x: number, y: number }>} points
   * @returns {Array<{ x: number, y: number }>}
   */
  function simplifyOrthogonalPath(points) {
    if (!Array.isArray(points) || points.length <= 2) {
      return Array.isArray(points) ? points.map((p) => ({ x: p.x, y: p.y })) : [];
    }
    const dedup = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (!dedup.length) {
        dedup.push({ x: p.x, y: p.y });
      } else {
        const prev = dedup[dedup.length - 1];
        if (Math.hypot(p.x - prev.x, p.y - prev.y) > 0.25) {
          dedup.push({ x: p.x, y: p.y });
        }
      }
    }
    if (dedup.length <= 2) return dedup;

    const out = [dedup[0]];
    for (let i = 1; i < dedup.length - 1; i++) {
      const a = out[out.length - 1];
      const b = dedup[i];
      const c = dedup[i + 1];
      const sameX = Math.abs(a.x - b.x) < 0.25 && Math.abs(b.x - c.x) < 0.25;
      const sameY = Math.abs(a.y - b.y) < 0.25 && Math.abs(b.y - c.y) < 0.25;
      if (sameX || sameY) {
        continue;
      }
      out.push(b);
    }
    out.push(dedup[dedup.length - 1]);
    return out;
  }

  /**
   * 检查轴对齐线段是否与指定矩形集合中任意一个（非排除 ID）发生内部相交。
   * @param {{ x: number, y: number }} p1
   * @param {{ x: number, y: number }} p2
   * @param {Array<{ id: string, minX: number, maxX: number, minY: number, maxY: number }>} boxes
   * @param {Set<string>} excludeIds
   * @param {number} [pad=2]
   * @returns {boolean}
   */
  function segmentHitsAnyBox(p1, p2, boxes, excludeIds, pad = 2) {
    const minX = Math.min(p1.x, p2.x);
    const maxX = Math.max(p1.x, p2.x);
    const minY = Math.min(p1.y, p2.y);
    const maxY = Math.max(p1.y, p2.y);
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (excludeIds && excludeIds.has(b.id)) continue;
      if (
        maxX > b.minX - pad &&
        minX < b.maxX + pad &&
        maxY > b.minY - pad &&
        minY < b.maxY + pad
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * 构造路由网格与基础障碍地图。
   * @param {Array<Object>} components
   * @param {Array<Object>} requests
   * @param {typeof DEFAULT_OPTIONS} cfg
   */
  function buildRoutingGrid(components, requests, cfg) {
    const boxes = (Array.isArray(components) ? components : []).map(getComponentBoundingBox);
    const gridSize = cfg.gridSize;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.minX < minX) minX = b.minX;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i];
      if (r.source?.pos) {
        minX = Math.min(minX, r.source.pos.x);
        maxX = Math.max(maxX, r.source.pos.x);
        minY = Math.min(minY, r.source.pos.y);
        maxY = Math.max(maxY, r.source.pos.y);
      }
      if (r.target?.pos) {
        minX = Math.min(minX, r.target.pos.x);
        maxX = Math.max(maxX, r.target.pos.x);
        minY = Math.min(minY, r.target.pos.y);
        maxY = Math.max(maxY, r.target.pos.y);
      }
    }

    if (!Number.isFinite(minX)) {
      minX = -200;
      maxX = 200;
      minY = -200;
      maxY = 200;
    }

    const pad = cfg.canvasPadding;
    const originX = Math.floor((minX - pad) / gridSize) * gridSize;
    const originY = Math.floor((minY - pad) / gridSize) * gridSize;
    const endX = Math.ceil((maxX + pad) / gridSize) * gridSize;
    const endY = Math.ceil((maxY + pad) / gridSize) * gridSize;

    // 防止极端分散坐标导致网格过大：若超过 280x280，自适应放大网格步长
    let step = gridSize;
    let cols = Math.round((endX - originX) / step) + 1;
    let rows = Math.round((endY - originY) / step) + 1;
    while (cols * rows > 70000 && step < 40) {
      step += 5;
      cols = Math.ceil((endX - originX) / step) + 1;
      rows = Math.ceil((endY - originY) / step) + 1;
    }

    const totalCells = cols * rows;
    const blocked = new Uint8Array(totalCells);
    const softCost = new Uint8Array(totalCells);

    // 标记元件硬障碍与软呼吸缓冲区
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];

      // 外圈软缓冲
      const oMinGx = Math.max(0, Math.floor((b.minX - cfg.softMarginOuter - originX) / step));
      const oMaxGx = Math.min(cols - 1, Math.ceil((b.maxX + cfg.softMarginOuter - originX) / step));
      const oMinGy = Math.max(0, Math.floor((b.minY - cfg.softMarginOuter - originY) / step));
      const oMaxGy = Math.min(rows - 1, Math.ceil((b.maxY + cfg.softMarginOuter - originY) / step));

      for (let gy = oMinGy; gy <= oMaxGy; gy++) {
        const wy = originY + gy * step;
        const rowOff = gy * cols;
        for (let gx = oMinGx; gx <= oMaxGx; gx++) {
          const wx = originX + gx * step;
          const idx = rowOff + gx;
          if (
            wx >= b.minX - cfg.hardMargin &&
            wx <= b.maxX + cfg.hardMargin &&
            wy >= b.minY - cfg.hardMargin &&
            wy <= b.maxY + cfg.hardMargin
          ) {
            blocked[idx] = 1;
          } else if (
            wx >= b.minX - cfg.softMarginInner &&
            wx <= b.maxX + cfg.softMarginInner &&
            wy >= b.minY - cfg.softMarginInner &&
            wy <= b.maxY + cfg.softMarginInner
          ) {
            if (softCost[idx] < cfg.softCostInner) softCost[idx] = cfg.softCostInner;
          } else {
            if (softCost[idx] < cfg.softCostOuter) softCost[idx] = cfg.softCostOuter;
          }
        }
      }
    }

    return {
      boxes,
      originX,
      originY,
      step,
      cols,
      rows,
      totalCells,
      blocked,
      softCost,
      /** 水平边占用计数：索引 = gy * cols + gx，表示 (gx,gy) <-> (gx+1,gy) */
      hOcc: new Uint16Array(totalCells),
      /** 垂直边占用计数：索引 = gy * cols + gx，表示 (gx,gy) <-> (gx,gy+1) */
      vOcc: new Uint16Array(totalCells),
      /** 格点被占用计数（用于交叉与避让） */
      nodeOcc: new Uint16Array(totalCells)
    };
  }

  /**
   * 为指定引脚定位落在元件安全区外的网格入口格点。
   * @param {{ pos: { x: number, y: number }, dir: { dx: number, dy: number } }} endpoint
   * @param {ReturnType<typeof buildRoutingGrid>} grid
   * @param {typeof DEFAULT_OPTIONS} cfg
   * @returns {{ gx: number, gy: number, dirIdx: number }}
   */
  function findEndpointGridCell(endpoint, grid, cfg) {
    const dirIdx = vectorToDirIndex(endpoint.dir);
    const d = DIRS[dirIdx];
    const minDist = Math.max(cfg.exitMinDistance, grid.step);

    const clampGx = (gx) => Math.max(0, Math.min(grid.cols - 1, gx));
    const clampGy = (gy) => Math.max(0, Math.min(grid.rows - 1, gy));

    // 从引脚沿法线方向推出到第一个落在硬障碍之外的网格点
    for (let k = 0; k <= 5; k++) {
      const dist = minDist + k * grid.step;
      const wx = endpoint.pos.x + d.dx * dist;
      const wy = endpoint.pos.y + d.dy * dist;
      const gx = clampGx(
        d.dx > 0
          ? Math.ceil((wx - grid.originX) / grid.step)
          : d.dx < 0
            ? Math.floor((wx - grid.originX) / grid.step)
            : Math.round((wx - grid.originX) / grid.step)
      );
      const gy = clampGy(
        d.dy > 0
          ? Math.ceil((wy - grid.originY) / grid.step)
          : d.dy < 0
            ? Math.floor((wy - grid.originY) / grid.step)
            : Math.round((wy - grid.originY) / grid.step)
      );
      if (!grid.blocked[gy * grid.cols + gx]) {
        return { gx, gy, dirIdx };
      }
    }

    // 若引脚紧邻另一元件导致前向全阻塞，则退回到紧挨引脚的第一个网格点（A* 中会对起终点临时放行）
    const wx = endpoint.pos.x + d.dx * minDist;
    const wy = endpoint.pos.y + d.dy * minDist;
    return {
      gx: clampGx(Math.round((wx - grid.originX) / grid.step)),
      gy: clampGy(Math.round((wy - grid.originY) / grid.step)),
      dirIdx
    };
  }

  /**
   * 构造无避障兜底正交路径（极端被完全围死时保证绝不崩溃或返回斜线）。
   * @param {{ pos: { x: number, y: number }, dir: { dx: number, dy: number } }} src
   * @param {{ pos: { x: number, y: number }, dir: { dx: number, dy: number } }} tgt
   * @param {number} stubLen
   * @returns {Array<{ x: number, y: number }>}
   */
  function buildFallbackPath(src, tgt, stubLen = 16) {
    const sOut = {
      x: src.pos.x + (src.dir?.dx || 0) * stubLen,
      y: src.pos.y + (src.dir?.dy || 0) * stubLen
    };
    const tOut = {
      x: tgt.pos.x + (tgt.dir?.dx || 0) * stubLen,
      y: tgt.pos.y + (tgt.dir?.dy || 0) * stubLen
    };
    const midX = (sOut.x + tOut.x) / 2;
    const midY = (sOut.y + tOut.y) / 2;
    const pts = [src.pos, sOut];
    if (Math.abs(tOut.x - sOut.x) >= Math.abs(tOut.y - sOut.y)) {
      pts.push({ x: midX, y: sOut.y }, { x: midX, y: tOut.y });
    } else {
      pts.push({ x: sOut.x, y: midY }, { x: tOut.x, y: midY });
    }
    pts.push(tOut, tgt.pos);
    return simplifyOrthogonalPath(pts);
  }

  /**
   * 对路由得到的网格折点进行首尾精确引脚回锚，消除引脚口 1~5px 的微小错位台阶。
   * @param {Array<{ x: number, y: number }>} gridPoints
   * @param {{ pos: { x: number, y: number }, dir: { dx: number, dy: number }, componentId?: string }} src
   * @param {{ pos: { x: number, y: number }, dir: { dx: number, dy: number }, componentId?: string }} tgt
   * @param {Array<{ id: string, minX: number, maxX: number, minY: number, maxY: number }>} boxes
   * @returns {Array<{ x: number, y: number }>}
   */
  function anchorEndpointsToPins(gridPoints, src, tgt, boxes) {
    const pts = simplifyOrthogonalPath(gridPoints);
    if (pts.length === 0) {
      return buildFallbackPath(src, tgt);
    }

    const srcDir = vectorToDirIndex(src.dir);
    const tgtDir = vectorToDirIndex(tgt.dir);
    const srcHoriz = DIRS[srcDir].horiz;
    const tgtHoriz = DIRS[tgtDir].horiz;

    const excludeSrc = new Set(src.componentId ? [String(src.componentId)] : []);
    const excludeTgt = new Set(tgt.componentId ? [String(tgt.componentId)] : []);

    // 复制一份用于微调
    const out = pts.map((p) => ({ x: p.x, y: p.y }));

    // 1. 起点回锚（仅当第二点仍位于引脚外侧法线正方向时才允许平齐滑动，避免倒穿源元件本体）
    if (out.length === 1) {
      const p0 = out[0];
      const elbow = srcHoriz ? { x: p0.x, y: src.pos.y } : { x: src.pos.x, y: p0.y };
      out.unshift({ x: src.pos.x, y: src.pos.y }, elbow);
    } else {
      const p0 = out[0];
      const p1 = out[1];
      const seg0Horiz = Math.abs(p0.y - p1.y) < 0.25;
      const p1InFrontOfSrc =
        (p1.x - src.pos.x) * DIRS[srcDir].dx + (p1.y - src.pos.y) * DIRS[srcDir].dy > 2;

      if (srcHoriz && seg0Horiz) {
        const candA = { x: src.pos.x, y: src.pos.y };
        const candB = { x: p1.x, y: src.pos.y };
        const isLastSeg = out.length === 2;
        if (!isLastSeg && p1InFrontOfSrc && !segmentHitsAnyBox(candA, candB, boxes, excludeSrc, 2)) {
          out[0] = candA;
          out[1] = candB;
        } else {
          out.unshift(candA, { x: p0.x, y: src.pos.y });
        }
      } else if (!srcHoriz && !seg0Horiz) {
        const candA = { x: src.pos.x, y: src.pos.y };
        const candB = { x: src.pos.x, y: p1.y };
        const isLastSeg = out.length === 2;
        if (!isLastSeg && p1InFrontOfSrc && !segmentHitsAnyBox(candA, candB, boxes, excludeSrc, 2)) {
          out[0] = candA;
          out[1] = candB;
        } else {
          out.unshift(candA, { x: src.pos.x, y: p0.y });
        }
      } else if (srcHoriz) {
        // 起点水平出线，而网格第一段垂直：仅当 p0 在引脚外侧正方向时合并
        const p0InFront = (p0.x - src.pos.x) * DIRS[srcDir].dx > 2;
        if (p0InFront) {
          out[0] = { x: p0.x, y: src.pos.y };
          out.unshift({ x: src.pos.x, y: src.pos.y });
        } else {
          out.unshift({ x: src.pos.x, y: src.pos.y }, { x: p0.x, y: src.pos.y });
        }
      } else {
        const p0InFront = (p0.y - src.pos.y) * DIRS[srcDir].dy > 2;
        if (p0InFront) {
          out[0] = { x: src.pos.x, y: p0.y };
          out.unshift({ x: src.pos.x, y: src.pos.y });
        } else {
          out.unshift({ x: src.pos.x, y: src.pos.y }, { x: src.pos.x, y: p0.y });
        }
      }
    }

    // 2. 终点回锚（同样校验倒数第二点位于目标引脚外侧法线正方向）
    const n = out.length;
    const pLast = out[n - 1];
    const pPrev = out[n - 2];
    const lastSegHoriz = Math.abs(pLast.y - pPrev.y) < 0.25;
    const canSlidePrev = n >= 3;
    const pPrevInFrontOfTgt =
      (pPrev.x - tgt.pos.x) * DIRS[tgtDir].dx + (pPrev.y - tgt.pos.y) * DIRS[tgtDir].dy > 2;

    if (tgtHoriz && lastSegHoriz) {
      const candPrev = { x: pPrev.x, y: tgt.pos.y };
      const candEnd = { x: tgt.pos.x, y: tgt.pos.y };
      if (canSlidePrev && pPrevInFrontOfTgt && !segmentHitsAnyBox(candPrev, candEnd, boxes, excludeTgt, 2)) {
        out[n - 2] = candPrev;
        out[n - 1] = candEnd;
      } else {
        out.push({ x: pLast.x, y: tgt.pos.y }, candEnd);
      }
    } else if (!tgtHoriz && !lastSegHoriz) {
      const candPrev = { x: tgt.pos.x, y: pPrev.y };
      const candEnd = { x: tgt.pos.x, y: tgt.pos.y };
      if (canSlidePrev && pPrevInFrontOfTgt && !segmentHitsAnyBox(candPrev, candEnd, boxes, excludeTgt, 2)) {
        out[n - 2] = candPrev;
        out[n - 1] = candEnd;
      } else {
        out.push({ x: tgt.pos.x, y: pLast.y }, candEnd);
      }
    } else if (tgtHoriz) {
      const pLastInFront = (pLast.x - tgt.pos.x) * DIRS[tgtDir].dx > 2;
      if (pLastInFront) {
        out[n - 1] = { x: pLast.x, y: tgt.pos.y };
        out.push({ x: tgt.pos.x, y: tgt.pos.y });
      } else {
        out.push({ x: pLast.x, y: tgt.pos.y }, { x: tgt.pos.x, y: tgt.pos.y });
      }
    } else {
      const pLastInFront = (pLast.y - tgt.pos.y) * DIRS[tgtDir].dy > 2;
      if (pLastInFront) {
        out[n - 1] = { x: tgt.pos.x, y: pLast.y };
        out.push({ x: tgt.pos.x, y: tgt.pos.y });
      } else {
        out.push({ x: tgt.pos.x, y: pLast.y }, { x: tgt.pos.x, y: tgt.pos.y });
      }
    }

    return simplifyOrthogonalPath(out);
  }

  /**
   * 批量为整张画布的所有连线计算代价感知正交分轨路径。
   * @param {Array<Object>} components - 元件数组
   * @param {Array<{
   *   id: string,
   *   source: { componentId?: string, pos: { x: number, y: number }, dir: { dx: number, dy: number } },
   *   target: { componentId?: string, pos: { x: number, y: number }, dir: { dx: number, dy: number } }
   * }>} wireRequests - 待布线请求数组
   * @param {Partial<typeof DEFAULT_OPTIONS>} [userOptions]
   * @returns {Map<string, Array<{ x: number, y: number }>>} connectionId -> 正交路径点数组
   */
  function routeAllWires(components, wireRequests, userOptions) {
    /** @type {Map<string, Array<{ x: number, y: number }>>} */
    const result = new Map();
    if (!Array.isArray(wireRequests) || wireRequests.length === 0) {
      return result;
    }

    const cfg = { ...DEFAULT_OPTIONS, ...(userOptions || {}) };
    const grid = buildRoutingGrid(components, wireRequests, cfg);
    const { cols, rows, totalCells, originX, originY, step, blocked, softCost, hOcc, vOcc, nodeOcc, boxes } = grid;

    // 短线优先 + ID 稳定排序：短线贴内圈、长线走外圈，天然形成整齐同心走线
    const ordered = wireRequests
      .map((req) => {
        const dist =
          Math.abs((req.target?.pos?.x || 0) - (req.source?.pos?.x || 0)) +
          Math.abs((req.target?.pos?.y || 0) - (req.source?.pos?.y || 0));
        return { req, dist };
      })
      .sort((a, b) => {
        if (Math.abs(a.dist - b.dist) > 1) return a.dist - b.dist;
        return String(a.req.id).localeCompare(String(b.req.id));
      });

    // 复用类型化数组，避免每条连线重复分配大内存
    const totalStates = totalCells * 4;
    const gScore = new Float32Array(totalStates);
    const cameFrom = new Int32Array(totalStates);
    const closedStamp = new Int32Array(totalStates);
    const openStamp = new Int32Array(totalStates);
    let stamp = 0;

    for (let wIdx = 0; wIdx < ordered.length; wIdx++) {
      const req = ordered[wIdx].req;
      if (!req?.source?.pos || !req?.target?.pos) continue;

      const startInfo = findEndpointGridCell(req.source, grid, cfg);
      const endInfo = findEndpointGridCell(req.target, grid, cfg);
      const startCell = startInfo.gy * cols + startInfo.gx;
      const endCell = endInfo.gy * cols + endInfo.gx;

      // 极端情况：起止出口重合在同一个格点
      if (startCell === endCell) {
        const pt = { x: originX + startInfo.gx * step, y: originY + startInfo.gy * step };
        result.set(req.id, anchorEndpointsToPins([pt], req.source, req.target, boxes));
        continue;
      }

      stamp += 1;
      const heap = new MinHeap();
      const startState = (startCell << 2) | startInfo.dirIdx;
      const targetIncomingDir = DIRS[endInfo.dirIdx].opp;

      gScore[startState] = 0;
      cameFrom[startState] = -1;
      openStamp[startState] = stamp;

      const h0 = (Math.abs(endInfo.gx - startInfo.gx) + Math.abs(endInfo.gy - startInfo.gy)) * cfg.heuristicWeight;
      heap.push(startState, h0);

      let foundState = -1;
      let expansions = 0;
      const expansionLimit = Math.max(cfg.maxExpansions, totalStates);

      while (heap.size > 0 && expansions < expansionLimit) {
        const curState = heap.pop();
        if (closedStamp[curState] === stamp) continue;
        closedStamp[curState] = stamp;
        expansions++;

        const curCell = curState >> 2;
        const curDir = curState & 3;
        const curG = gScore[curState];

        if (curCell === endCell) {
          foundState = curState;
          break;
        }

        const cx = curCell % cols;
        const cy = (curCell - cx) / cols;
        const oppDir = DIRS[curDir].opp;

        for (let ndir = 0; ndir < 4; ndir++) {
          if (ndir === oppDir) continue;
          const d = DIRS[ndir];
          const nx = cx + d.dx;
          const ny = cy + d.dy;
          if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;

          const nCell = ny * cols + nx;
          const isEnd = nCell === endCell;
          if (blocked[nCell] && !isEnd) continue;

          let moveCost = cfg.stepCost;

          // 1. 拐弯惩罚（压制锯齿，鼓励大段平滑正交直走）
          if (ndir !== curDir) {
            moveCost += cfg.turnCost;
          }

          // 2. 边重合惩罚 & 垂直交叉轻惩罚
          if (d.horiz) {
            const edgeIdx = cy * cols + (d.dx > 0 ? cx : nx);
            const sameOcc = hOcc[edgeIdx];
            if (sameOcc > 0) {
              moveCost += cfg.overlapCost * sameOcc;
            }
            // 检查目标格点是否有垂直走线穿过（交叉）
            if (!isEnd && (vOcc[nCell] > 0 || (ny > 0 && vOcc[nCell - cols] > 0))) {
              moveCost += cfg.crossCost;
            }
          } else {
            const edgeIdx = (d.dy > 0 ? cy : ny) * cols + cx;
            const sameOcc = vOcc[edgeIdx];
            if (sameOcc > 0) {
              moveCost += cfg.overlapCost * sameOcc;
            }
            if (!isEnd && (hOcc[nCell] > 0 || (nx > 0 && hOcc[nCell - 1] > 0))) {
              moveCost += cfg.crossCost;
            }
          }

          // 3. 节点轻微贴靠惩罚（促使拐角错开）
          if (!isEnd && nodeOcc[nCell] > 0) {
            moveCost += cfg.nodeTouchCost;
          }

          // 4. 元件边缘软呼吸区惩罚
          if (!isEnd && softCost[nCell] > 0) {
            moveCost += softCost[nCell];
          }

          // 5. 终点若不是正对引脚方向进入，加一次隐含入线拐弯代价，引导走线优雅对准引脚
          if (isEnd && ndir !== targetIncomingDir) {
            moveCost += cfg.turnCost * 0.7;
          }

          const nState = (nCell << 2) | ndir;
          if (closedStamp[nState] === stamp) continue;

          const tentativeG = curG + moveCost;
          if (openStamp[nState] !== stamp || tentativeG < gScore[nState]) {
            openStamp[nState] = stamp;
            gScore[nState] = tentativeG;
            cameFrom[nState] = curState;
            const h = (Math.abs(endInfo.gx - nx) + Math.abs(endInfo.gy - ny)) * cfg.heuristicWeight;
            heap.push(nState, tentativeG + h);
          }
        }
      }

      if (foundState === -1) {
        result.set(req.id, buildFallbackPath(req.source, req.target, Math.max(14, step)));
        continue;
      }

      // 回溯网格路径并写入边占用图，供后续连线自动分轨避让
      /** @type {number[]} */
      const cellPath = [];
      let trace = foundState;
      while (trace !== -1) {
        cellPath.push(trace >> 2);
        trace = cameFrom[trace];
      }
      cellPath.reverse();

      const worldGridPts = [];
      for (let i = 0; i < cellPath.length; i++) {
        const cell = cellPath[i];
        const gx = cell % cols;
        const gy = (cell - gx) / cols;
        nodeOcc[cell] += 1;
        worldGridPts.push({
          x: originX + gx * step,
          y: originY + gy * step
        });

        if (i > 0) {
          const prevCell = cellPath[i - 1];
          const px = prevCell % cols;
          const py = (prevCell - px) / cols;
          if (py === gy) {
            const edgeIdx = gy * cols + Math.min(px, gx);
            hOcc[edgeIdx] += 1;
          } else if (px === gx) {
            const edgeIdx = Math.min(py, gy) * cols + gx;
            vOcc[edgeIdx] += 1;
          }
        }
      }

      const anchored = anchorEndpointsToPins(worldGridPts, req.source, req.target, boxes);
      result.set(req.id, anchored);
    }

    return result;
  }

  return {
    WIRE_SEMANTIC_COLORS,
    DEFAULT_OPTIONS,
    resolveWireSemanticColor,
    getComponentBoundingBox,
    simplifyOrthogonalPath,
    routeAllWires
  };
});
