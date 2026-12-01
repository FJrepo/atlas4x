import type { TerrainClass } from './terrain-art';
import { random, type Context } from './terrain-drawing';

function peak(context: Context, x: number, y: number, size: number, snow: boolean): void {
  const top = y - size;
  const left = x - size * 0.78;
  const right = x + size * 0.78;
  // lit west face, shaded east face
  context.fillStyle = 'rgba(255, 244, 228, 0.34)';
  context.beginPath();
  context.moveTo(left, y);
  context.lineTo(x, top);
  context.lineTo(x - size * 0.05, y);
  context.fill();
  context.fillStyle = 'rgba(40, 26, 18, 0.42)';
  context.beginPath();
  context.moveTo(x, top);
  context.lineTo(right, y);
  context.lineTo(x - size * 0.05, y);
  context.fill();
  if (snow) {
    context.fillStyle = 'rgba(255, 255, 255, 0.92)';
    context.beginPath();
    context.moveTo(x, top);
    context.lineTo(x + size * 0.27, top + size * 0.34);
    context.lineTo(x + size * 0.08, top + size * 0.28);
    context.lineTo(x - size * 0.06, top + size * 0.38);
    context.lineTo(x - size * 0.24, top + size * 0.3);
    context.closePath();
    context.fill();
  }
  context.strokeStyle = 'rgba(35, 22, 14, 0.55)';
  context.lineWidth = 0.012;
  context.beginPath();
  context.moveTo(left, y);
  context.lineTo(x, top);
  context.lineTo(right, y);
  context.stroke();
}

export function drawBase(
  context: Context,
  terrain: TerrainClass,
  variant: number,
  terrainIndex: number,
): void {
  const next = random(1 + terrainIndex * 97 + variant * 13);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  switch (terrain) {
    case 'water': {
      context.strokeStyle = 'rgba(225, 240, 255, 0.4)';
      context.lineWidth = 0.022;
      for (let row = 0; row < 4; row++) {
        const y = -0.33 + row * 0.22 + (next() - 0.5) * 0.05;
        const x0 = -0.32 + (row % 2) * 0.14 + (next() - 0.5) * 0.06;
        for (let wave = 0; wave < 2; wave++) {
          const x = x0 + wave * 0.32;
          context.beginPath();
          context.moveTo(x - 0.09, y);
          context.quadraticCurveTo(x - 0.045, y - 0.04, x, y);
          context.quadraticCurveTo(x + 0.045, y + 0.04, x + 0.09, y);
          context.stroke();
        }
      }
      break;
    }
    case 'glacier': {
      context.fillStyle = 'rgba(255, 255, 255, 0.42)';
      context.beginPath();
      context.ellipse(0, 0.08, 0.36, 0.22, 0, 0, Math.PI * 2);
      context.fill();
      context.strokeStyle = 'rgba(40, 110, 150, 0.45)';
      context.lineWidth = 0.014;
      for (let i = 0; i < 5; i++) {
        const x = -0.24 + i * 0.12 + (next() - 0.5) * 0.04;
        const y = 0.02 + (next() - 0.5) * 0.16;
        context.beginPath();
        context.moveTo(x - 0.04, y);
        context.lineTo(x + 0.01, y + 0.05);
        context.lineTo(x + 0.05, y - 0.01);
        context.stroke();
      }
      peak(context, -0.12 + variant * 0.04, -0.12, 0.2, true);
      peak(context, 0.17, -0.06, 0.15, true);
      break;
    }
    case 'mountains': {
      const layouts = [
        [
          [-0.17, 0.12, 0.26],
          [0.15, 0.17, 0.21],
          [0.0, 0.33, 0.15],
        ],
        [
          [0.02, 0.1, 0.3],
          [-0.24, 0.24, 0.17],
          [0.25, 0.28, 0.16],
        ],
        [
          [-0.1, 0.06, 0.22],
          [0.16, 0.1, 0.26],
          [-0.18, 0.32, 0.14],
        ],
      ] as const;
      for (const [x, y, size] of layouts[variant % layouts.length]) {
        peak(context, x, y, size * 1.15, size >= 0.2);
      }
      break;
    }
    case 'hills': {
      const humps = [
        [-0.17, 0.05, 0.2],
        [0.16, 0.14, 0.18],
        [-0.04, 0.32, 0.16],
      ];
      for (const [x, y, size] of humps) {
        const dx = (next() - 0.5) * 0.08 + (variant - 1) * 0.03;
        context.fillStyle = 'rgba(90, 60, 25, 0.26)';
        context.beginPath();
        context.ellipse(x + dx + size * 0.18, y, size, size * 0.55, 0, Math.PI, 0);
        context.fill();
        context.fillStyle = 'rgba(255, 238, 200, 0.3)';
        context.beginPath();
        context.ellipse(x + dx - size * 0.12, y, size * 0.72, size * 0.45, 0, Math.PI, 0);
        context.fill();
        context.strokeStyle = 'rgba(80, 52, 20, 0.45)';
        context.lineWidth = 0.013;
        context.beginPath();
        context.ellipse(x + dx, y, size, size * 0.55, 0, Math.PI, 0);
        context.stroke();
      }
      break;
    }
    case 'valley': {
      // green valley floor: a lighter meadow band with a stream
      context.fillStyle = 'rgba(210, 240, 170, 0.28)';
      context.beginPath();
      context.moveTo(-0.5, 0.1 + variant * 0.04);
      context.bezierCurveTo(-0.2, -0.12, 0.15, 0.3, 0.5, 0.02);
      context.lineTo(0.5, 0.24);
      context.bezierCurveTo(0.15, 0.48, -0.2, 0.08, -0.5, 0.32);
      context.closePath();
      context.fill();
      context.strokeStyle = 'rgba(150, 210, 255, 0.75)';
      context.lineWidth = 0.02;
      context.beginPath();
      context.moveTo(-0.5, 0.21 + variant * 0.02);
      context.bezierCurveTo(-0.2, 0.0, 0.15, 0.4, 0.5, 0.13);
      context.stroke();
      context.strokeStyle = 'rgba(20, 70, 25, 0.4)';
      context.lineWidth = 0.012;
      for (let i = 0; i < 7; i++) {
        const x = (next() - 0.5) * 0.7;
        const y = -0.32 + next() * 0.3;
        context.beginPath();
        context.moveTo(x - 0.02, y);
        context.lineTo(x, y - 0.035);
        context.lineTo(x + 0.02, y);
        context.stroke();
      }
      break;
    }
    case 'plains': {
      // patchwork fields in rows, alternating tones and furrows
      const angle = (variant - 1) * 0.35 - 0.25;
      context.save();
      context.rotate(angle);
      const tones = [
        'rgba(170, 140, 40, 0.18)',
        'rgba(255, 250, 210, 0.26)',
        'rgba(120, 150, 50, 0.18)',
        'rgba(200, 160, 70, 0.2)',
      ];
      for (let row = -3; row <= 3; row++) {
        let x = -0.75 + next() * 0.1;
        while (x < 0.75) {
          const width = 0.14 + next() * 0.16;
          context.fillStyle = tones[Math.floor(next() * tones.length)];
          context.fillRect(x, row * 0.13 - 0.06, width - 0.025, 0.11);
          context.strokeStyle = 'rgba(110, 90, 30, 0.15)';
          context.lineWidth = 0.006;
          for (let furrow = 0.02; furrow < width - 0.03; furrow += 0.045) {
            context.beginPath();
            context.moveTo(x + furrow, row * 0.13 - 0.05);
            context.lineTo(x + furrow, row * 0.13 + 0.04);
            context.stroke();
          }
          x += width;
        }
      }
      context.restore();
      break;
    }
    case 'grassland': {
      context.strokeStyle = 'rgba(40, 95, 30, 0.45)';
      context.lineWidth = 0.013;
      for (let i = 0; i < 14; i++) {
        const x = (next() - 0.5) * 0.78;
        const y = (next() - 0.5) * 0.8;
        context.beginPath();
        context.moveTo(x - 0.025, y - 0.03);
        context.lineTo(x, y + 0.01);
        context.lineTo(x + 0.003, y - 0.045);
        context.moveTo(x, y + 0.01);
        context.lineTo(x + 0.028, y - 0.028);
        context.stroke();
      }
      context.fillStyle = 'rgba(255, 252, 220, 0.5)';
      for (let i = 0; i < 6; i++) {
        context.beginPath();
        context.arc((next() - 0.5) * 0.7, (next() - 0.5) * 0.7, 0.012, 0, Math.PI * 2);
        context.fill();
      }
      break;
    }
  }
}

/** Positions of tree clusters, kept off the centre where labels and settlements sit. */
