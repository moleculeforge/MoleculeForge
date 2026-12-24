/** The atom skins players can equip (introspection layer 4): materials only, colours stay readable. */
import * as THREE from "three";
import type { ViewerHandle } from "@/features/canvas/Viewer3D";
import type { AtomSkin } from "@shared/rewards.ts";

/** A soft studio light in every direction, drawn once per renderer, for reflections and refraction. */
export function studioLight(renderer: THREE.WebGLRenderer, stops: readonly [string, string, string]): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const g = canvas.getContext("2d");
  if (g) {
    const sky = g.createLinearGradient(0, 0, 0, 128);
    stops.forEach((c, i) => sky.addColorStop(i / 2, c));
    g.fillStyle = sky;
    g.fillRect(0, 0, 256, 128);
    for (const [x, y, w, h, a] of [[40, 14, 50, 22, 0.95], [150, 24, 28, 40, 0.7], [214, 10, 18, 14, 0.8]] as const) {
      g.fillStyle = `rgba(255,255,255,${a})`;
      g.fillRect(x, y, w, h);
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.mapping = THREE.EquirectangularReflectionMapping;
  map.colorSpace = THREE.SRGBColorSpace;
  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromEquirectangular(map);
  map.dispose();
  generator.dispose();
  return target.texture;
}

/** Rings of growth in two browns, wrapped around each sphere. */
function woodGrain(): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const g = canvas.getContext("2d");
  if (g) {
    g.fillStyle = "#f4e3c8";
    g.fillRect(0, 0, 128, 128);
    for (let y = 0; y < 128; y += 4) {
      g.strokeStyle = `rgba(146, 98, 52, ${0.16 + 0.14 * Math.abs(Math.sin(y * 0.7))})`;
      g.lineWidth = 1 + Math.abs(Math.sin(y * 1.3)) * 1.6;
      g.beginPath();
      for (let x = 0; x <= 128; x += 8) g.lineTo(x, y + 3 * Math.sin((x / 128) * Math.PI * 4 + y * 0.09));
      g.stroke();
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

/** Materials for a skin; null means the workbench's own. `environment` must be disposed of with the viewer. */
export function skinMaterials(renderer: THREE.WebGLRenderer, skin: AtomSkin): { atoms: THREE.Material; bonds: THREE.Material; environment: THREE.Texture | null } | null {
  if (skin === "LIQUID_GLASS") {
    const environment = studioLight(renderer, ["#dff1ff", "#7fa6c8", "#25374c"]);
    const glass = { roughness: 0.06, metalness: 0, envMap: environment, envMapIntensity: 1.15, clearcoat: 1, clearcoatRoughness: 0.05, transparent: true, ior: 1.45 };
    return { environment, atoms: new THREE.MeshPhysicalMaterial({ ...glass, opacity: 0.78 }), bonds: new THREE.MeshPhysicalMaterial({ ...glass, opacity: 0.6 }) };
  }
  if (skin === "AURORA_GEM") {
    const environment = studioLight(renderer, ["#b8f7e4", "#8e7bff", "#2a1550"]);
    const gem = { roughness: 0.18, metalness: 0.25, envMap: environment, envMapIntensity: 1.3, iridescence: 1, iridescenceIOR: 1.8, clearcoat: 0.8, clearcoatRoughness: 0.12, flatShading: true };
    return { environment, atoms: new THREE.MeshPhysicalMaterial(gem), bonds: new THREE.MeshPhysicalMaterial({ ...gem, flatShading: false }) };
  }
  if (skin === "COZY_WOODEN") {
    return { environment: null, atoms: new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0, map: woodGrain() }), bonds: new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, color: "#e9d3b0" }) };
  }
  return null;
}

/** Dress a running viewer. Returns a function that frees what the skin added besides its materials. */
export function applyVisualSkin(viewer: ViewerHandle, skin: AtomSkin): () => void {
  const materials = skinMaterials(viewer.renderer, skin);
  viewer.setMaterials(materials);
  return () => materials?.environment?.dispose();
}
