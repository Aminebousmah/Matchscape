// Précalcule le joueur : maillage allégé + animations cuites dans une texture.
//
// Le modèle d'origine fait 42 000 triangles et 52 os, animés par le processeur pour chacun
// des 22 joueurs. Ici : un seul maillage de quelques milliers de triangles, dessiné en une
// fois pour toutes les instances, et des poses que la carte graphique lit dans une texture.
//
//   npm run bake
import { writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize, simplifyPrimitive, weldPrimitive } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptSimplifier } from 'meshoptimizer';
import * as THREE from 'three';

const SOURCE = '../assets/player.glb';
const OUT = 'public/player.bin.gz';
const FPS = 24;

// mesh -> [region, share of triangles kept]
const PARTS = {
  Ch38_Body: [0, 0.075],
  Ch38_Hair: [1, 0.035],
  Ch38_Shirt: [2, 0.1],
  Ch38_Shorts: [3, 0.06],
  Ch38_Socks: [4, 0.25],
  Ch38_Shoes: [5, 0.09],
};

// name -> [clip, loop?, window in seconds around the contact (or from the start)]
const CLIPS = {
  idle: ['Idle2', true],
  gkIdle: ['GkIdle', true],
  walk: ['Walk', true],
  run: ['Run', true],
  sprint: ['Sprint', true],
  back: ['JogBack', true],
  left: ['StrafeLeft', true],
  right: ['StrafeRight', true],
  pass: ['Pass', false, 'feet', 0.4, 0.45],
  long: ['LongPass', false, 'feet', 0.5, 0.55],
  shot: ['Shoot', false, 'feet', 0.5, 0.55],
  penalty: ['Penalty', false, 'feet', 0.6, 0.6],
  head: ['Header2', false, 'headUp', 0.5, 0.5],
  throw: ['ThrowIn', false, 'hands', 0.8, 0.5],
  tackle: ['Tackle', false, 'feet', 0.4, 0.8],
  dive: ['GkDive', false, 'start', 0, 2.2],
  catch: ['GkCatch', false, 'hands', 0.4, 0.8],
  kick: ['GkKick', false, 'feet', 0.7, 0.6],
  celebrate: ['Celebrate', false, 'start', 0, 4.4],
  fall: ['Fall', false, 'start', 0, 1.6],
};

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
const doc = await io.read(SOURCE);
await doc.transform(dequantize());
await MeshoptSimplifier.ready;
const root = doc.getRoot();
const skin = root.listSkins()[0];
const joints = skin.listJoints();
const short = (j) => j.getName().replace(/^mixamorig\d*:/, '');

// fingers follow the hand: 52 bones become 22
const isFinger = (n) => /Hand(Thumb|Index|Middle|Ring|Pinky)/.test(n);
const kept = joints.filter((j) => !isFinger(short(j)));
const boneIndex = joints.map((j) => {
  const name = short(j);
  const target = isFinger(name) ? name.replace(/(Hand).*/, '$1') : name;
  return kept.findIndex((k) => short(k) === target);
});

// ---------- mesh ----------
const verts = { position: [], normal: [], region: [], bones: [], weights: [] };
const indices = [];
let before = 0;
for (const node of root.listNodes()) {
  const part = PARTS[node.getName()];
  if (!part || !node.getMesh()) continue;
  for (const prim of node.getMesh().listPrimitives()) {
    before += prim.getIndices().getCount() / 3;
    // normals and UV seams would block the simplification: weld on position and skinning only
    for (const name of ['NORMAL', 'TEXCOORD_0', 'TANGENT']) prim.setAttribute(name, null);
    weldPrimitive(prim, { overwrite: true });
    simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio: part[1], error: 0.05 });
    const pos = prim.getAttribute('POSITION');
    const J = prim.getAttribute('JOINTS_0');
    const W = prim.getAttribute('WEIGHTS_0');
    const base = verts.position.length / 3;
    const used = new Map();
    for (const i of prim.getIndices().getArray()) {
      if (!used.has(i)) {
        used.set(i, base + used.size);
        verts.position.push(...pos.getElement(i, []));
        verts.region.push(part[0]);
        const sum = new Map();
        const j = J.getElement(i, []);
        const w = W.getElement(i, []);
        for (let k = 0; k < 4; k++) sum.set(boneIndex[j[k]], (sum.get(boneIndex[j[k]]) ?? 0) + w[k]);
        const top = [...sum].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
        const total = top.reduce((a, [, v]) => a + v, 0);
        while (top.length < 3) top.push([0, 0]);
        verts.bones.push(...top.map(([b]) => b), 0);
        verts.weights.push(...top.map(([, v]) => v / total), 0);
      }
      indices.push(used.get(i));
    }
  }
}
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts.position, 3));
geometry.setIndex(indices);
geometry.computeVertexNormals();
verts.normal = Array.from(geometry.attributes.normal.array);

// ---------- skeleton ----------
const scene = new THREE.Object3D();
const objects = new Map();
const build = (node, parent) => {
  const o = new THREE.Object3D();
  o.position.fromArray(node.getTranslation());
  o.quaternion.fromArray(node.getRotation());
  o.scale.fromArray(node.getScale());
  parent.add(o);
  objects.set(node, o);
  node.listChildren().forEach((c) => build(c, o));
};
root.listScenes()[0].listChildren().forEach((n) => build(n, scene));
const rest = new Map([...objects].map(([n, o]) => [n, [o.position.clone(), o.quaternion.clone(), o.scale.clone()]]));
const ibm = skin.getInverseBindMatrices();
const inverseBind = kept.map((j) =>
  new THREE.Matrix4().fromArray(ibm.getElement(joints.indexOf(j), [])),
);

function sampler(animation) {
  const tracks = animation.listChannels().map((c) => {
    const times = c.getSampler().getInput().getArray();
    const path = c.getTargetPath();
    const out = c.getSampler().getOutput();
    const values = [];
    for (let i = 0; i < out.getCount(); i++) values.push(out.getElement(i, []));
    return { o: objects.get(c.getTargetNode()), path, times, values };
  });
  const a = new THREE.Quaternion();
  const b = new THREE.Quaternion();
  const duration = Math.max(...tracks.map((t) => t.times[t.times.length - 1]));
  const pose = (t) => {
    for (const [n, o] of objects) {
      const [p, q, s] = rest.get(n);
      o.position.copy(p);
      o.quaternion.copy(q);
      o.scale.copy(s);
    }
    for (const { o, path, times, values } of tracks) {
      let i = 0;
      while (i < times.length - 2 && times[i + 1] <= t) i++;
      const n = Math.min(i + 1, times.length - 1);
      const u = n === i ? 0 : Math.min(1, Math.max(0, (t - times[i]) / (times[n] - times[i])));
      if (path === 'rotation') {
        o.quaternion.copy(a.fromArray(values[i]).slerp(b.fromArray(values[n]), u));
      } else {
        const v = values[i].map((x, k) => x + (values[n][k] - x) * u);
        (path === 'translation' ? o.position : o.scale).fromArray(v);
      }
    }
    scene.updateMatrixWorld(true);
  };
  return { duration, pose };
}
const byName = (name) => objects.get(kept.find((j) => short(j) === name));
const where = (name) => new THREE.Vector3().setFromMatrixPosition(byName(name).matrixWorld);

// ---------- animations ----------
const texels = [];
const clips = {};
let frames = 0;
for (const [name, [source, loop, mode, pre = 0, post = 0]] of Object.entries(CLIPS)) {
  const animation = root.listAnimations().find((a) => a.getName() === source);
  const { duration, pose } = sampler(animation);

  // the contact is when the striking limb is fastest (or when the head is highest)
  let contact = 0;
  if (mode && mode !== 'start') {
    const step = 1 / 60;
    let best = -Infinity;
    const limbs = { feet: ['RightFoot', 'LeftFoot'], hands: ['RightHand', 'LeftHand'], headUp: ['Head'] }[mode];
    let last = null;
    for (let t = 0; t < duration; t += step) {
      pose(t);
      const hips = where('Hips');
      const now = limbs.map(where);
      const value =
        mode === 'headUp'
          ? now[0].y
          : last
            ? Math.max(...now.map((p, i) => (p.z - hips.z - last[i].z) / step))
            : -Infinity;
      if (value > best) [best, contact] = [value, t];
      last = now.map((p) => p.clone().setZ(p.z - hips.z));
    }
  }
  const start = loop ? 0 : Math.max(0, contact - pre);
  const end = loop ? duration : Math.min(duration, mode === 'start' ? post : contact + post);
  const count = Math.max(2, Math.round((end - start) * FPS) + (loop ? 0 : 1));
  // a loop does not store its last frame, which is its first
  const at = (k) => start + ((end - start) * k) / (loop ? count : count - 1);

  let speed = 0;
  if (loop && !name.toLowerCase().includes('idle')) {
    // ground speed: how fast the planted foot slides back under the body
    const slides = [];
    for (const foot of ['RightToeBase', 'LeftToeBase']) {
      const path = [];
      for (let k = 0; k <= 60; k++) {
        pose((duration * k) / 60);
        path.push(where(foot));
      }
      const floor = Math.min(...path.map((p) => p.y));
      for (let k = 1; k <= 60; k++) {
        if (path[k].y < floor + 0.035 && path[k - 1].y < floor + 0.035) {
          slides.push(Math.hypot(path[k].x - path[k - 1].x, path[k].z - path[k - 1].z) / (duration / 60));
        }
      }
    }
    slides.sort((a, b) => a - b);
    speed = slides[Math.floor(slides.length / 2)] ?? 0;
  }

  // same foot at the same phase in every gait, so that walk, run and sprint can be blended
  let phase = 0;
  if (speed) {
    let ahead = -Infinity;
    for (let k = 0; k < 60; k++) {
      pose((duration * k) / 60);
      const reach = where('LeftFoot').z - where('Hips').z;
      if (reach > ahead) [ahead, phase] = [reach, k / 60];
    }
  }

  for (let k = 0; k < count; k++) {
    pose(at(k));
    // the real trajectory moves the player: the clip must not move him a second time
    const hips = where('Hips');
    const root = new THREE.Matrix4();
    if (!loop && name !== 'dive') root.makeTranslation(-hips.x, 0, -hips.z);
    kept.forEach((j, b) => {
      const e = new THREE.Matrix4().multiplyMatrices(objects.get(j).matrixWorld, inverseBind[b]).premultiply(root).elements;
      // three rows of the matrix
      texels.push(e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]);
    });
  }
  clips[name] = {
    first: frames,
    count,
    duration: +(end - start).toFixed(3),
    loop,
    contact: +(contact - start).toFixed(3),
    speed: +speed.toFixed(2),
    phase: +phase.toFixed(3),
  };
  frames += count;
  console.log(name.padEnd(10), JSON.stringify(clips[name]));
}

// ---------- file ----------
const half = new Uint16Array(texels.length);
for (let i = 0; i < texels.length; i++) half[i] = THREE.DataUtils.toHalfFloat(texels[i]);
const sections = {
  position: new Float32Array(verts.position),
  normal: new Int8Array(verts.normal.map((v) => Math.round(v * 127))),
  region: new Uint8Array(verts.region),
  bones: new Uint8Array(verts.bones),
  weights: new Uint8Array(verts.weights.map((v) => Math.round(v * 255))),
  index: new Uint16Array(indices),
  poses: half,
};
const header = { fps: FPS, bones: kept.length, frames, clips, sections: {} };
let offset = 0;
const blobs = [];
for (const [name, array] of Object.entries(sections)) {
  const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  header.sections[name] = { offset, length: array.length };
  blobs.push(bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4));
  offset += Math.ceil(bytes.length / 4) * 4;
}
let json = Buffer.from(JSON.stringify(header));
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const size = Buffer.alloc(4);
size.writeUInt32LE(json.length);
mkdirSync('public', { recursive: true });
const file = gzipSync(Buffer.concat([size, json, ...blobs]), { level: 9 });
writeFileSync(OUT, file);
console.log(
  `${before} -> ${indices.length / 3} triangles, ${verts.region.length} sommets, ${kept.length} os, ` +
    `${frames} poses, ${(file.length / 1024).toFixed(0)} Ko`,
);
