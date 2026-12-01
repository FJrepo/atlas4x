import { random, type Context } from './terrain-drawing';

const TREE_SPOTS = [
  [-0.26, -0.18],
  [0.22, 0.24],
  [0.27, -0.14],
  [-0.22, 0.27],
  [0.0, -0.36],
  [-0.36, 0.04],
  [0.38, 0.06],
  [0.02, 0.4],
  [-0.1, -0.2],
  [0.12, 0.3],
] as const;

function conifer(context: Context, x: number, y: number, size: number): void {
  context.fillStyle = 'rgba(8, 40, 22, 0.35)';
  context.beginPath();
  context.ellipse(x + size * 0.15, y + size * 0.05, size * 0.4, size * 0.12, 0, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#1d5a34';
  context.strokeStyle = 'rgba(5, 25, 12, 0.7)';
  context.lineWidth = 0.008;
  for (let tier = 0; tier < 3; tier++) {
    const top = y - size * (1.05 - tier * 0.26);
    const base = y - size * (0.45 - tier * 0.22);
    const half = size * (0.22 + tier * 0.09);
    context.beginPath();
    context.moveTo(x, top);
    context.lineTo(x + half, base);
    context.lineTo(x - half, base);
    context.closePath();
    context.fill();
    context.stroke();
  }
  context.fillStyle = 'rgba(160, 220, 150, 0.35)';
  context.beginPath();
  context.moveTo(x, y - size * 1.05);
  context.lineTo(x - size * 0.3, y - size * 0.1);
  context.lineTo(x - size * 0.05, y - size * 0.1);
  context.closePath();
  context.fill();
}

function broadleaf(context: Context, x: number, y: number, size: number): void {
  context.fillStyle = 'rgba(8, 40, 22, 0.3)';
  context.beginPath();
  context.ellipse(x + size * 0.15, y + size * 0.05, size * 0.42, size * 0.12, 0, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#5b3b22';
  context.fillRect(x - size * 0.05, y - size * 0.35, size * 0.1, size * 0.36);
  context.fillStyle = '#2f7a3a';
  context.strokeStyle = 'rgba(10, 40, 15, 0.65)';
  context.lineWidth = 0.008;
  context.beginPath();
  context.arc(x, y - size * 0.62, size * 0.36, 0, Math.PI * 2);
  context.fill();
  context.stroke();
  context.fillStyle = 'rgba(190, 235, 150, 0.4)';
  context.beginPath();
  context.arc(x - size * 0.12, y - size * 0.74, size * 0.15, 0, Math.PI * 2);
  context.fill();
}

export function drawTrees(context: Context, kind: 'conifer' | 'broadleaf', amount: number): void {
  const next = random(amount * 31 + (kind === 'conifer' ? 7 : 11));
  const count = [0, 3, 6, 10][amount];
  // back to front so lower trees overlap the ones behind them
  const spots = [...TREE_SPOTS.slice(0, count)].sort((a, b) => a[1] - b[1]);
  for (const [x, y] of spots) {
    const size = 0.12 + next() * 0.035;
    const jitter = (next() - 0.5) * 0.04;
    if (kind === 'conifer') conifer(context, x + jitter, y + size * 0.5, size);
    else broadleaf(context, x + jitter, y + size * 0.5, size);
  }
}

function house(
  context: Context,
  x: number,
  y: number,
  width: number,
  height: number,
  roof: string,
) {
  context.fillStyle = 'rgba(0, 0, 0, 0.3)';
  context.fillRect(x - width / 2 + 0.012, y - height + 0.012, width, height);
  context.fillStyle = '#ece4d4';
  context.strokeStyle = 'rgba(40, 30, 25, 0.8)';
  context.lineWidth = 0.008;
  context.fillRect(x - width / 2, y - height, width, height);
  context.strokeRect(x - width / 2, y - height, width, height);
  context.fillStyle = roof;
  context.beginPath();
  context.moveTo(x - width / 2 - 0.01, y - height);
  context.lineTo(x, y - height - width * 0.45);
  context.lineTo(x + width / 2 + 0.01, y - height);
  context.closePath();
  context.fill();
  context.stroke();
  context.fillStyle = 'rgba(255, 214, 120, 0.85)';
  context.fillRect(x - width * 0.18, y - height * 0.62, width * 0.16, height * 0.22);
}

function tower(context: Context, x: number, y: number, width: number, height: number) {
  context.fillStyle = 'rgba(0, 0, 0, 0.3)';
  context.fillRect(x - width / 2 + 0.014, y - height + 0.014, width, height);
  context.fillStyle = '#b9c3cf';
  context.strokeStyle = 'rgba(25, 30, 40, 0.85)';
  context.lineWidth = 0.008;
  context.fillRect(x - width / 2, y - height, width, height);
  context.strokeRect(x - width / 2, y - height, width, height);
  context.fillStyle = 'rgba(255, 220, 130, 0.9)';
  for (let row = y - height + 0.025; row < y - 0.02; row += 0.035) {
    for (let column = x - width / 2 + 0.016; column < x + width / 2 - 0.012; column += 0.03) {
      context.fillRect(column, row, 0.012, 0.014);
    }
  }
}

function ground(context: Context, width: number, height: number): void {
  // paved ground under the blocks, so a town reads as a patch even when the houses are tiny
  context.fillStyle = 'rgba(70, 62, 56, 0.32)';
  context.beginPath();
  context.ellipse(0, 0.1, width, height, 0, 0, Math.PI * 2);
  context.fill();
  context.strokeStyle = 'rgba(230, 220, 200, 0.35)';
  context.lineWidth = 0.01;
  context.beginPath();
  context.moveTo(-width * 0.9, 0.1);
  context.lineTo(width * 0.9, 0.1);
  context.moveTo(0, 0.1 - height * 0.85);
  context.lineTo(0, 0.1 + height * 0.85);
  context.stroke();
}

export function drawSettlement(context: Context, amount: number): void {
  const roofs = ['#b5452f', '#8f3a2b', '#c2643a', '#7d4a3a'];
  if (amount === 1) {
    ground(context, 0.18, 0.12);
    house(context, -0.08, 0.08, 0.12, 0.085, roofs[0]);
    house(context, 0.09, 0.12, 0.11, 0.075, roofs[1]);
    house(context, 0.0, 0.22, 0.1, 0.07, roofs[2]);
    return;
  }
  if (amount === 2) {
    ground(context, 0.3, 0.2);
    const spots = [
      [-0.17, 0.02],
      [0.0, -0.03],
      [0.17, 0.03],
      [-0.09, 0.16],
      [0.09, 0.18],
      [-0.24, 0.2],
      [0.25, 0.22],
      [0.0, 0.3],
    ];
    spots.forEach(([x, y], i) => house(context, x, y, 0.12, 0.085, roofs[i % roofs.length]));
    return;
  }
  // city: a cluster of towers with houses around
  ground(context, 0.38, 0.26);
  const ring = [
    [-0.28, 0.08],
    [0.29, 0.1],
    [-0.22, 0.27],
    [0.22, 0.29],
    [0.0, 0.34],
  ];
  ring.forEach(([x, y], i) => house(context, x, y, 0.11, 0.08, roofs[i % roofs.length]));
  tower(context, -0.13, 0.12, 0.11, 0.3);
  tower(context, 0.12, 0.1, 0.12, 0.36);
  tower(context, -0.01, 0.06, 0.12, 0.44);
  tower(context, 0.02, 0.24, 0.14, 0.2);
}
