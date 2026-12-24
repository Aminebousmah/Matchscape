import * as THREE from 'three';
import type { Team } from './types';

const L = 105;
const W = 68;
const MARGIN = 7;

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

/** Petit générateur à graine : le même stade à chaque chargement. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function pitchTexture(maxSize: number): THREE.Texture {
  const width = Math.min(maxSize, 4096);
  const k = width / (L + 2 * MARGIN);
  const [c, g] = canvas(width, Math.round((W + 2 * MARGIN) * k));
  const X = (x: number) => (x + L / 2 + MARGIN) * k;
  const Y = (y: number) => (W / 2 + MARGIN - y) * k;

  g.fillStyle = '#2f6b34';
  g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 20; i++) {
    g.fillStyle = i % 2 ? '#3a7f3d' : '#347538';
    g.fillRect(X(-L / 2 + (i * L) / 20), Y(W / 2), (L / 20) * k + 1, W * k);
  }
  // mowing across, barely visible, and a bit of grain so the grass is not a flat colour
  const r = random(11);
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = r() > 0.5 ? 'rgba(255,255,220,.035)' : 'rgba(0,20,0,.05)';
    g.fillRect(r() * c.width, r() * c.height, 2 + r() * 5, 1 + r() * 2);
  }

  g.strokeStyle = 'rgba(244,248,240,.92)';
  g.fillStyle = g.strokeStyle;
  g.lineWidth = Math.max(0.13 * k, 2);
  const rect = (x0: number, y0: number, x1: number, y1: number) =>
    g.strokeRect(X(Math.min(x0, x1)), Y(Math.max(y0, y1)), Math.abs(x1 - x0) * k, Math.abs(y1 - y0) * k);
  const arc = (x: number, y: number, radius: number, a = 0, b = Math.PI * 2) => {
    g.beginPath();
    g.arc(X(x), Y(y), radius * k, a, b);
    g.stroke();
  };
  const dot = (x: number, y: number) => {
    g.beginPath();
    g.arc(X(x), Y(y), 0.18 * k, 0, Math.PI * 2);
    g.fill();
  };
  rect(-L / 2, -W / 2, L / 2, W / 2);
  g.beginPath();
  g.moveTo(X(0), Y(W / 2));
  g.lineTo(X(0), Y(-W / 2));
  g.stroke();
  arc(0, 0, 9.15);
  dot(0, 0);
  const open = Math.acos(5.5 / 9.15);
  for (const s of [-1, 1]) {
    rect(s * (L / 2), -20.16, s * (L / 2 - 16.5), 20.16);
    rect(s * (L / 2), -9.16, s * (L / 2 - 5.5), 9.16);
    dot(s * (L / 2 - 11), 0);
    const middle = s === 1 ? Math.PI : 0;
    arc(s * (L / 2 - 11), 0, 9.15, middle - open, middle + open);
    arc(s * (L / 2), W / 2, 1, s === 1 ? Math.PI / 2 : 0, s === 1 ? Math.PI : Math.PI / 2);
    arc(s * (L / 2), -W / 2, 1, s === 1 ? Math.PI : -Math.PI / 2, s === 1 ? Math.PI * 1.5 : 0);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function crowdTexture(teams: [Team, Team]): THREE.Texture {
  const [c, g] = canvas(1024, 512);
  const r = random(5);
  g.fillStyle = '#141b2b';
  g.fillRect(0, 0, c.width, c.height);
  const clothes = ['#d9dde4', '#8a93a3', '#3b4356', '#b9493f', '#c9a24b', '#59636f', teams[0].ui, '#eef1f5', teams[0].ui, teams[1].ui];
  const rows = 26;
  const h = c.height / rows;
  for (let row = 0; row < rows; row++) {
    g.fillStyle = 'rgba(255,255,255,.05)';
    g.fillRect(0, row * h + h - 2, c.width, 2);
    for (let x = (row % 2) * 5; x < c.width; x += 10) {
      if (r() < 0.06) continue;
      const shade = 0.55 + r() * 0.45;
      g.globalAlpha = shade;
      g.fillStyle = clothes[Math.floor(r() * clothes.length)];
      g.fillRect(x + r() * 2, row * h + 8, 8, h - 9);
      g.fillStyle = ['#c69a7b', '#a87b5d', '#7d5a45', '#d9b194'][Math.floor(r() * 4)];
      g.beginPath();
      g.arc(x + 4 + r() * 2, row * h + 6, 3.1, 0, 7);
      g.fill();
    }
  }
  g.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Contour du terrain, à `d` mètres des lignes, avec des coins arrondis. */
function outline(d: number, segments: number): [number, number, number][] {
  const radius = 10 + d * 0.9;
  const hx = L / 2 + MARGIN + d;
  const hy = W / 2 + MARGIN + d;
  const points: [number, number][] = [];
  const corners: [number, number, number][] = [
    [hx - radius, hy - radius, 0],
    [-hx + radius, hy - radius, Math.PI / 2],
    [-hx + radius, -hy + radius, Math.PI],
    [hx - radius, -hy + radius, Math.PI * 1.5],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= segments; i++) {
      const a = a0 + (Math.PI / 2) * (i / segments);
      points.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
    }
  }
  points.push(points[0]);
  let length = 0;
  return points.map(([x, y], i) => {
    if (i) length += Math.hypot(x - points[i - 1][0], y - points[i - 1][1]);
    return [x, y, length];
  });
}

/** Une bande entre deux contours : gradin, mur ou toit. */
function ring(d0: number, z0: number, d1: number, z1: number, tile: [number, number]): THREE.BufferGeometry {
  const a = outline(d0, 8);
  const b = outline(d1, 8);
  const position: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const height = Math.hypot(d1 - d0, z1 - z0);
  a.forEach(([x, y, s], i) => {
    position.push(x, z0, -y, b[i][0], z1, -b[i][1]);
    // seen from the pitch, the outline runs right to left: a negative u keeps text readable
    uv.push(-s / tile[0], 0, -s / tile[0], height / tile[1]);
    if (i) index.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i, 2 * i - 1, 2 * i + 1);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function boards(teams: [Team, Team]): THREE.Texture {
  const [c, g] = canvas(2048, 64);
  g.fillStyle = '#0c1424';
  g.fillRect(0, 0, c.width, c.height);
  g.font = '700 40px "Barlow Condensed", system-ui, sans-serif';
  g.textBaseline = 'middle';
  const words: [string, string][] = [
    ['MATCHSCAPE', '#7fd08a'],
    [teams[0].name.toUpperCase(), teams[0].ui],
    ['RECONSTITUTION 3D', '#e8edf5'],
    [teams[1].name.toUpperCase(), '#7f9bff'],
    ['DONNÉES STATSBOMB', '#e8edf5'],
  ];
  // equal gaps between words of unequal length, and nothing cut at the seam
  const widths = words.map(([word]) => g.measureText(word).width);
  const gap = (c.width - widths.reduce((a, b) => a + b, 0)) / words.length;
  let x = gap / 2;
  words.forEach(([word, color], i) => {
    g.fillStyle = color;
    g.fillText(word, x, 34);
    x += widths[i] + gap;
  });
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function goal(side: 1 | -1): THREE.Group {
  const group = new THREE.Group();
  const white = new THREE.MeshLambertMaterial({ color: '#f5f7fa', emissive: '#777777' });
  const bar = (length: number) => new THREE.CylinderGeometry(0.06, 0.06, length, 8);
  for (const y of [-3.66, 3.66]) {
    const post = new THREE.Mesh(bar(2.44), white);
    post.position.set(side * (L / 2), 1.22, y);
    group.add(post);
  }
  const top = new THREE.Mesh(bar(7.44), white);
  top.rotation.x = Math.PI / 2;
  top.position.set(side * (L / 2), 2.44, 0);
  group.add(top);

  // the net: plain lines, cheap and readable from afar
  const p: number[] = [];
  const x0 = side * (L / 2);
  const x1 = side * (L / 2 + 0.9);
  const x2 = side * (L / 2 + 2);
  const line = (...v: number[]) => p.push(...v);
  const n = 25;
  for (let i = 0; i <= n; i++) {
    const y = -3.66 + (7.32 * i) / n;
    line(x0, 2.44, y, x1, 2.44, y, x1, 2.44, y, x2, 0, y);
  }
  for (let i = 0; i <= 8; i++) {
    const u = i / 8;
    line(x1 + (x2 - x1) * u, 2.44 * (1 - u), -3.66, x1 + (x2 - x1) * u, 2.44 * (1 - u), 3.66);
    for (const y of [-3.66, 3.66]) line(x0, 2.44 * u, y, x2 + (x1 - x2) * u, 2.44 * u, y);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  group.add(
    new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#dfe6ee', transparent: true, opacity: 0.45 })),
  );
  return group;
}

/**
 * Le stade, construit par le code : environ 1 500 triangles, contre 1,8 million pour le
 * modèle importé qu'il remplace.
 */
export function buildStadium(teams: [Team, Team], maxTexture: number): THREE.Group {
  const group = new THREE.Group();
  const pitch = new THREE.Mesh(
    new THREE.PlaneGeometry(L + 2 * MARGIN, W + 2 * MARGIN),
    new THREE.MeshLambertMaterial({ map: pitchTexture(maxTexture) }),
  );
  pitch.rotation.x = -Math.PI / 2;
  group.add(pitch);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 400),
    new THREE.MeshBasicMaterial({ color: '#141b28' }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
  group.add(ground);

  const crowd = new THREE.MeshLambertMaterial({
    map: crowdTexture(teams),
    side: THREE.DoubleSide,
    emissive: '#ffffff',
    emissiveIntensity: 0.12,
  });
  crowd.emissiveMap = crowd.map;
  const concrete = new THREE.MeshLambertMaterial({ color: '#39445a', side: THREE.DoubleSide });
  const roof = new THREE.MeshBasicMaterial({ color: '#0d1422', side: THREE.DoubleSide });
  const tile: [number, number] = [44, 21];
  const add = (g: THREE.BufferGeometry, m: THREE.Material) => group.add(new THREE.Mesh(g, m));
  add(ring(2.5, 1.2, 20, 11, tile), crowd);
  add(ring(20, 11, 20, 14.5, tile), concrete);
  add(ring(20, 14.5, 38, 28, tile), crowd);
  add(ring(38, 28, 38, 38, tile), concrete);
  add(ring(38, 38, 20, 41, tile), roof);

  const led = boards(teams);
  add(ring(1.2, 0, 1.2, 1.0, [48, 1]), new THREE.MeshBasicMaterial({ map: led, side: THREE.DoubleSide }));
  // the edge of the roof, lit
  add(ring(20, 40.2, 20, 41, tile), new THREE.MeshBasicMaterial({ color: '#dfe9ff', side: THREE.DoubleSide }));

  group.add(goal(1), goal(-1));
  return group;
}
