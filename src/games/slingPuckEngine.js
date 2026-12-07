const BOARD = {
  width: 420,
  height: 720,
  wall: 14,
  puckRadius: 19,
  centerY: 360,
  centerX: 210,
  dividerHalf: 9,
  gateWidth: 86,
  bandRestOffset: 94, // bottom band at y = 626, top band at y = 94
  frictionPerSecond: 1.85,
  wallRestitution: 0.84,
  puckRestitution: 0.9,
  minLaunchSpeed: 520,
  maxLaunchSpeed: 1420,
};

const GATE_LEFT = BOARD.centerX - BOARD.gateWidth / 2; // 167
const GATE_RIGHT = BOARD.centerX + BOARD.gateWidth / 2; // 253

const createInitialPucks = () => {
  const bottomCoords = [
    { x: 145, y: 455 },
    { x: 275, y: 455 },
    { x: 105, y: 525 },
    { x: 210, y: 525 },
    { x: 315, y: 525 },
  ];

  const topCoords = bottomCoords.map((p) => ({
    x: BOARD.width - p.x,
    y: BOARD.height - p.y,
  }));

  const pucks = [];
  bottomCoords.forEach((pos, idx) => {
    pucks.push({
      id: `b${idx}`,
      ownerSide: 'bottom',
      x: pos.x,
      y: pos.y,
      vx: 0,
      vy: 0,
      grabbedBy: null,
    });
  });
  topCoords.forEach((pos, idx) => {
    pucks.push({
      id: `t${idx}`,
      ownerSide: 'top',
      x: pos.x,
      y: pos.y,
      vx: 0,
      vy: 0,
      grabbedBy: null,
    });
  });

  return pucks;
};

const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

const clampPuckToSide = (side, x, y) => {
  const minX = BOARD.wall + BOARD.puckRadius;
  const maxX = BOARD.width - BOARD.wall - BOARD.puckRadius;
  const clampedX = clamp(x, minX, maxX);

  if (side === 'bottom') {
    const minY = BOARD.centerY + BOARD.dividerHalf + BOARD.puckRadius + 4;
    const maxY = BOARD.height - BOARD.wall - BOARD.puckRadius;
    return { x: clampedX, y: clamp(y, minY, maxY) };
  }

  const minY = BOARD.wall + BOARD.puckRadius;
  const maxY = BOARD.centerY - BOARD.dividerHalf - BOARD.puckRadius - 4;
  return { x: clampedX, y: clamp(y, minY, maxY) };
};

const isPuckOnSide = (puck, side) => {
  if (side === 'bottom') {
    return puck.y > BOARD.centerY;
  }
  return puck.y < BOARD.centerY;
};

const computeLaunchVelocity = (side, x, y) => {
  const bandY = side === 'bottom' ? BOARD.height - BOARD.bandRestOffset : BOARD.bandRestOffset;
  const maxPull = BOARD.bandRestOffset - BOARD.wall - BOARD.puckRadius; // ~61px

  if (side === 'bottom') {
    const pullBack = y - bandY;
    if (pullBack <= 4) return null;
    const ratio = clamp(pullBack / maxPull, 0, 1);
    const dx = BOARD.centerX - x;
    const dy = -Math.max(24, pullBack * 1.75);
    const len = Math.hypot(dx, dy) || 1;
    const speed =
      BOARD.minLaunchSpeed + ratio * (BOARD.maxLaunchSpeed - BOARD.minLaunchSpeed);
    return { vx: (dx / len) * speed, vy: (dy / len) * speed };
  }

  const pullBack = bandY - y;
  if (pullBack <= 4) return null;
  const ratio = clamp(pullBack / maxPull, 0, 1);
  const dx = BOARD.centerX - x;
  const dy = Math.max(24, pullBack * 1.75);
  const len = Math.hypot(dx, dy) || 1;
  const speed =
    BOARD.minLaunchSpeed + ratio * (BOARD.maxLaunchSpeed - BOARD.minLaunchSpeed);
  return { vx: (dx / len) * speed, vy: (dy / len) * speed };
};

const collideCircleWithPoint = (puck, cx, cy, postRadius, restitution) => {
  const dx = puck.x - cx;
  const dy = puck.y - cy;
  const minDist = BOARD.puckRadius + postRadius;
  const distSq = dx * dx + dy * dy;
  if (distSq >= minDist * minDist || distSq === 0) return false;

  const dist = Math.sqrt(distSq);
  const nx = dx / dist;
  const ny = dy / dist;
  const overlap = minDist - dist;

  puck.x += nx * overlap;
  puck.y += ny * overlap;

  const vn = puck.vx * nx + puck.vy * ny;
  if (vn < 0) {
    puck.vx -= (1 + restitution) * vn * nx;
    puck.vy -= (1 + restitution) * vn * ny;
    return true;
  }
  return false;
};

const stepPhysics = (pucks, dt) => {
  const events = { wallHits: 0, puckHits: 0 };
  const subSteps = 3;
  const subDt = dt / subSteps;
  const r = BOARD.puckRadius;
  const minX = BOARD.wall + r;
  const maxX = BOARD.width - BOARD.wall - r;
  const minY = BOARD.wall + r;
  const maxY = BOARD.height - BOARD.wall - r;

  for (let s = 0; s < subSteps; s += 1) {
    const damping = Math.exp(-BOARD.frictionPerSecond * subDt);

    for (let i = 0; i < pucks.length; i += 1) {
      const p = pucks[i];
      if (p.grabbedBy) {
        p.vx = 0;
        p.vy = 0;
        continue;
      }

      p.x += p.vx * subDt;
      p.y += p.vy * subDt;
      p.vx *= damping;
      p.vy *= damping;

      if (Math.hypot(p.vx, p.vy) < 4) {
        p.vx = 0;
        p.vy = 0;
      }

      // Outer walls
      if (p.x < minX) {
        p.x = minX;
        p.vx = Math.abs(p.vx) * BOARD.wallRestitution;
        events.wallHits += 1;
      } else if (p.x > maxX) {
        p.x = maxX;
        p.vx = -Math.abs(p.vx) * BOARD.wallRestitution;
        events.wallHits += 1;
      }

      if (p.y < minY) {
        p.y = minY;
        p.vy = Math.abs(p.vy) * BOARD.wallRestitution;
        events.wallHits += 1;
      } else if (p.y > maxY) {
        p.y = maxY;
        p.vy = -Math.abs(p.vy) * BOARD.wallRestitution;
        events.wallHits += 1;
      }

      // Center divider flat segments (outside the narrow gate)
      const inLeftWall = p.x <= GATE_LEFT;
      const inRightWall = p.x >= GATE_RIGHT;
      if (inLeftWall || inRightWall) {
        const topSurface = BOARD.centerY - BOARD.dividerHalf - r;
        const bottomSurface = BOARD.centerY + BOARD.dividerHalf + r;

        if (p.y > topSurface && p.y < bottomSurface) {
          if (p.y < BOARD.centerY) {
            p.y = topSurface;
            p.vy = -Math.abs(p.vy) * BOARD.wallRestitution;
          } else {
            p.y = bottomSurface;
            p.vy = Math.abs(p.vy) * BOARD.wallRestitution;
          }
          events.wallHits += 1;
        }
      }

      // Rounded gate posts at (GATE_LEFT, centerY) and (GATE_RIGHT, centerY)
      if (
        collideCircleWithPoint(
          p,
          GATE_LEFT,
          BOARD.centerY,
          BOARD.dividerHalf,
          BOARD.wallRestitution
        )
      ) {
        events.wallHits += 1;
      }
      if (
        collideCircleWithPoint(
          p,
          GATE_RIGHT,
          BOARD.centerY,
          BOARD.dividerHalf,
          BOARD.wallRestitution
        )
      ) {
        events.wallHits += 1;
      }
    }

    // Circle-circle elastic puck collisions
    for (let i = 0; i < pucks.length; i += 1) {
      for (let j = i + 1; j < pucks.length; j += 1) {
        const a = pucks[i];
        const b = pucks[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const minDist = r * 2;
        const distSq = dx * dx + dy * dy;

        if (distSq >= minDist * minDist || distSq === 0) continue;

        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = minDist - dist;

        if (a.grabbedBy && !b.grabbedBy) {
          b.x += nx * overlap;
          b.y += ny * overlap;
        } else if (!a.grabbedBy && b.grabbedBy) {
          a.x -= nx * overlap;
          a.y -= ny * overlap;
        } else {
          a.x -= nx * overlap * 0.5;
          a.y -= ny * overlap * 0.5;
          b.x += nx * overlap * 0.5;
          b.y += ny * overlap * 0.5;
        }

        const rvx = b.vx - a.vx;
        const rvy = b.vy - a.vy;
        const velAlongNormal = rvx * nx + rvy * ny;
        if (velAlongNormal > 0) continue;

        const impulse = -(1 + BOARD.puckRestitution) * velAlongNormal;
        if (a.grabbedBy && !b.grabbedBy) {
          b.vx += impulse * nx;
          b.vy += impulse * ny;
        } else if (!a.grabbedBy && b.grabbedBy) {
          a.vx -= impulse * nx;
          a.vy -= impulse * ny;
        } else {
          a.vx -= impulse * 0.5 * nx;
          a.vy -= impulse * 0.5 * ny;
          b.vx += impulse * 0.5 * nx;
          b.vy += impulse * 0.5 * ny;
        }

        if (Math.abs(velAlongNormal) > 35) {
          events.puckHits += 1;
        }
      }
    }
  }

  // Count remaining pucks per side (require clean crossing past center line to win)
  let bottomCount = 0;
  let topCount = 0;
  let bottomClearCount = 0;
  let topClearCount = 0;

  for (let i = 0; i < pucks.length; i += 1) {
    const p = pucks[i];
    if (p.y >= BOARD.centerY) bottomCount += 1;
    else topCount += 1;

    if (p.y > BOARD.centerY - BOARD.dividerHalf) bottomClearCount += 1;
    if (p.y < BOARD.centerY + BOARD.dividerHalf) topClearCount += 1;
  }

  let winnerSide = null;
  if (bottomClearCount === 0) winnerSide = 'bottom';
  else if (topClearCount === 0) winnerSide = 'top';

  return {
    events,
    counts: { bottom: bottomCount, top: topCount },
    winnerSide,
  };
};

module.exports = {
  BOARD,
  GATE_LEFT,
  GATE_RIGHT,
  createInitialPucks,
  clampPuckToSide,
  isPuckOnSide,
  computeLaunchVelocity,
  stepPhysics,
};
