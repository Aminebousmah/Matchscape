import * as THREE from 'three';
import { Animator, FLOATS, type Clip, type Poses } from './animator';
import type { Motion, Replay } from './replay';
import type { Team } from './types';

const MAX = 32;
const SKIN = '#b98a68';
const HAIR = '#2a211c';
const BOOTS = '#15181d';

interface Header {
  fps: number;
  bones: number;
  frames: number;
  clips: Record<string, Clip>;
  sections: Record<string, { offset: number; length: number }>;
}

const SKINNING = /* glsl */ `
  uniform sampler2D uPoses;
  in vec4 bones;
  in vec4 weights;
  mat4 boneAt(float b) {
    int x = int(b + 0.5) * 3;
    vec4 r0 = texelFetch(uPoses, ivec2(x, gl_InstanceID), 0);
    vec4 r1 = texelFetch(uPoses, ivec2(x + 1, gl_InstanceID), 0);
    vec4 r2 = texelFetch(uPoses, ivec2(x + 2, gl_InstanceID), 0);
    return mat4(r0.x, r1.x, r2.x, 0., r0.y, r1.y, r2.y, 0., r0.z, r1.z, r2.z, 0., r0.w, r1.w, r2.w, 1.);
  }
  mat4 skin() {
    return boneAt(bones.x) * weights.x + boneAt(bones.y) * weights.y + boneAt(bones.z) * weights.z;
  }
`;

/**
 * Tous les joueurs en deux appels de dessin : un pour les corps, un pour les ombres.
 * Les poses sont mélangées ici, puis envoyées dans une petite texture (un joueur par ligne).
 */
export class Squad {
  readonly group = new THREE.Group();
  /** nombre de triangles par joueur, pour le panneau de mesures */
  readonly triangles: number;
  private readonly body: THREE.InstancedMesh;
  private readonly shadow: THREE.InstancedMesh;
  private readonly palette: Float32Array<ArrayBuffer>;
  private readonly texture: THREE.DataTexture;
  private readonly kit: THREE.InstancedBufferAttribute;
  private readonly animators: Animator[];
  private readonly stride: number;
  private readonly matrix = new THREE.Matrix4();
  readonly motions: Motion[];

  constructor(
    private readonly replay: Replay,
    buffer: ArrayBuffer,
  ) {
    const size = new DataView(buffer).getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size))) as Header;
    const base = 4 + size;
    const view = <T>(name: string, Type: new (b: ArrayBuffer, o: number, n: number) => T): T =>
      new Type(buffer, base + header.sections[name].offset, header.sections[name].length);

    const half = view('poses', Uint16Array);
    const data = new Float32Array(half.length);
    for (let i = 0; i < half.length; i++) data[i] = THREE.DataUtils.fromHalfFloat(half[i]);
    const poses: Poses = { fps: header.fps, bones: header.bones, clips: header.clips, data };

    const { doc } = replay;
    this.animators = doc.players.map(
      (p, i) => new Animator(poses, i, doc.actions, doc.actionNames, p.keeper),
    );
    this.motions = doc.players.map(() => ({ x: 0, y: 0, vx: 0, vy: 0 }));

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(view('position', Float32Array), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(view('normal', Int8Array), 3, true));
    geometry.setAttribute('region', new THREE.BufferAttribute(view('region', Uint8Array), 1));
    geometry.setAttribute('bones', new THREE.BufferAttribute(view('bones', Uint8Array), 4));
    geometry.setAttribute('weights', new THREE.BufferAttribute(view('weights', Uint8Array), 4, true));
    geometry.setIndex(new THREE.BufferAttribute(view('index', Uint16Array), 1));
    this.triangles = header.sections.index.length / 3;
    this.kit = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1);
    this.kit.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('kit', this.kit);

    this.stride = header.bones * FLOATS;
    this.palette = new Float32Array(this.stride * MAX);
    this.texture = new THREE.DataTexture(
      this.palette,
      header.bones * 3,
      MAX,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    const uniforms = {
      uPoses: { value: this.texture },
      uColors: { value: kitColors(doc.teams) },
    };

    const material = new THREE.MeshLambertMaterial();
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          ${SKINNING}
          in float region;
          in float kit;
          flat out int vSlot;
          out float vStripe;`,
        )
        .replace(
          '#include <beginnormal_vertex>',
          `mat4 pose = skin();
          vec3 objectNormal = mat3(pose) * normal;`,
        )
        .replace(
          '#include <begin_vertex>',
          `vec3 transformed = (pose * vec4(position, 1.)).xyz;
          vSlot = int(kit + 0.5) * 7 + int(region + 0.5);
          // vertical stripes, on the torso only: sleeves stay plain
          vStripe = region > 1.5 && region < 2.5 && abs(position.x) < 0.2 ? position.x : 99.;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uColors[28];
          flat in int vSlot;
          in float vStripe;`,
        )
        .replace(
          '#include <color_fragment>',
          `diffuseColor.rgb = uColors[vSlot];
          if (vStripe < 1.) {
            float s = abs(fract(vStripe / 0.115 + 0.5) - 0.5);
            float aa = fwidth(vStripe / 0.115);
            diffuseColor.rgb = mix(uColors[vSlot + 4], uColors[vSlot], smoothstep(0.25 - aa, 0.25 + aa, s));
          }`,
        );
    };

    this.body = new THREE.InstancedMesh(geometry, material, MAX);
    this.body.frustumCulled = false;
    this.body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    // The same bodies, flattened on the grass. The stencil stops overlapping limbs from
    // darkening each other.
    const flat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms,
      transparent: true,
      depthWrite: false,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.NotEqualStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp,
      vertexShader: `${SKINNING}
        void main() {
          vec4 p = instanceMatrix * vec4((skin() * vec4(position, 1.)).xyz, 1.);
          p.xz += p.y * vec2(-0.42, -0.3);
          p.y = 0.015;
          gl_Position = projectionMatrix * viewMatrix * p;
        }`,
      fragmentShader: `out vec4 color; void main() { color = vec4(0.01, 0.04, 0.02, 0.42); }`,
    });
    this.shadow = new THREE.InstancedMesh(geometry, flat, MAX);
    this.shadow.instanceMatrix = this.body.instanceMatrix;
    this.shadow.frustumCulled = false;
    this.shadow.renderOrder = 1;
    this.group.add(this.shadow, this.body);
  }

  reset(): void {
    for (const a of this.animators) a.reset();
  }

  update(t: number, dt: number, simDt: number, ball: { x: number; y: number }): void {
    const { players } = this.replay.doc;
    let row = 0;
    for (let i = 0; i < players.length && row < MAX; i++) {
      if (!this.replay.present(i, t)) {
        this.animators[i].reset();
        continue;
      }
      const m = this.replay.player(i, t, this.motions[i]);
      this.animators[i].update(t, dt, simDt, m, ball, this.palette, row * this.stride);
      this.matrix.makeRotationY(this.animators[i].heading);
      this.matrix.setPosition(m.x, 0, -m.y);
      this.body.setMatrixAt(row, this.matrix);
      this.kit.setX(row, players[i].team * 2 + (players[i].keeper ? 1 : 0));
      row++;
    }
    this.body.count = row;
    this.shadow.count = row;
    this.body.instanceMatrix.needsUpdate = true;
    this.kit.needsUpdate = true;
    this.texture.needsUpdate = true;
  }
}

/** 4 tenues (deux équipes, deux gardiens) x 7 couleurs (6 zones du corps + rayure). */
function kitColors(teams: [Team, Team]): THREE.Color[] {
  return teams.flatMap((team) => {
    const field = [SKIN, HAIR, team.shirt, team.shorts, team.socks, BOOTS, team.stripe];
    const keeper = [SKIN, HAIR, team.keeper, team.keeper, team.keeper, BOOTS, team.keeper];
    return [...field, ...keeper].map((c) => new THREE.Color(c));
  });
}
