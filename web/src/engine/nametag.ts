import * as THREE from 'three';
import type { PlayerInfo } from './types';

const CELL_W = 512;
const CELL_H = 56;
const COLUMNS = 2;
const FONT = '500 34px "Barlow Condensed", "Arial Narrow", system-ui, sans-serif';

/**
 * Le nom du porteur du ballon.
 *
 * C'était un élément de la page : chaque changement de nom coûtait une image de 50 à 150 ms,
 * le temps que le navigateur redessine du texte par-dessus la 3D. Ici tous les noms sont
 * dessinés une seule fois, dans une texture, et changer de nom revient à changer de case.
 */
export class NameTag {
  readonly mesh: THREE.Mesh;
  private readonly widths: number[];
  private readonly uniforms;

  constructor(players: PlayerInfo[]) {
    const rows = Math.ceil(players.length / COLUMNS);
    const c = document.createElement('canvas');
    c.width = CELL_W * COLUMNS;
    c.height = CELL_H * rows;
    const g = c.getContext('2d')!;
    g.font = FONT;
    g.textBaseline = 'middle';
    this.widths = players.map((p, i) => {
      const x = (i % COLUMNS) * CELL_W;
      const y = Math.floor(i / COLUMNS) * CELL_H;
      const text = `${p.number}  ${p.name}`;
      const width = Math.min(Math.ceil(g.measureText(text).width) + 32, CELL_W);
      g.fillStyle = 'rgba(11, 18, 32, 0.76)';
      g.beginPath();
      g.roundRect(x, y + 2, width, CELL_H - 6, 9);
      g.fill();
      g.fillStyle = '#eef2f8';
      g.fillText(text, x + 16, y + CELL_H / 2, CELL_W - 32);
      return width;
    });
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    this.uniforms = {
      map: { value: map },
      cell: { value: new THREE.Vector4() }, // u, v of the bottom left corner, width, height
      size: { value: new THREE.Vector2() }, // half size, in clip space
      foot: { value: new THREE.Vector3() },
    };
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        vertexShader: `
          uniform vec4 cell; uniform vec2 size; uniform vec3 foot; varying vec2 vUv;
          void main() {
            vUv = cell.xy + uv * cell.zw;
            vec4 p = projectionMatrix * viewMatrix * vec4(foot, 1.);
            p.xy += (position.xy + vec2(0., 1.)) * size * p.w;
            gl_Position = p;
          }`,
        fragmentShader: `
          uniform sampler2D map; varying vec2 vUv;
          void main() { gl_FragColor = texture2D(map, vUv); if (gl_FragColor.a < .01) discard;
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
  }

  /** `width` et `height` : la taille de l'écran en pixels. */
  show(player: number, x: number, y: number, z: number, width: number, height: number): void {
    const { cell, size, foot } = this.uniforms;
    const rows = Math.ceil(this.widths.length / COLUMNS);
    const w = this.widths[player];
    cell.value.set(
      (player % COLUMNS) / COLUMNS,
      1 - (Math.floor(player / COLUMNS) + 1) / rows,
      w / (CELL_W * COLUMNS),
      1 / rows,
    );
    size.value.set((w * 0.5) / width, (CELL_H * 0.5) / height);
    foot.value.set(x, y, z);
    this.mesh.visible = true;
  }

  hide(): void {
    this.mesh.visible = false;
  }
}
