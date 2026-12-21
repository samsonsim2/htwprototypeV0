import * as T from 'three';

function addCylindricalUV(geometry: T.BufferGeometry) {
  if (geometry.hasAttribute('uv')) return;
  geometry.computeBoundingBox();
  const center = geometry.boundingBox!.getCenter(new T.Vector3()).toArray();
  const size = geometry.boundingBox!.getSize(new T.Vector3()).toArray();
  const axis = size.indexOf(Math.max(...size));
  const radialA = (axis + 1) % 3, radialB = (axis + 2) % 3;
  const position = geometry.getAttribute('position');
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    const point = [position.getX(i), position.getY(i), position.getZ(i)];
    uv[i * 2] = Math.atan2(
      (point[radialB] - center[radialB]) / (size[radialB] || 1),
      (point[radialA] - center[radialA]) / (size[radialA] || 1),
    ) / (2 * Math.PI) + .5;
    uv[i * 2 + 1] = .5 + (point[axis] - center[axis]) / (size[axis] || 1);
  }
  geometry.setAttribute('uv', new T.BufferAttribute(uv, 2));
}

function barkTexture(relief: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const u = x / 256 * Math.PI * 2, v = y / 256 * Math.PI * 2;
      const warp = u + .035 * Math.sin(v * 2 + u * 3) + .014 * Math.sin(v * 7 - u * 5);
      const grooves = Math.pow(.5 + .5 * Math.cos(warp * 23 + .5 * Math.sin(u * 7)), 7);
      const grain = Math.sin(u * 57 + v * 9) * Math.cos(u * 31 - v * 13);
      const tone = .55 + .08 * Math.sin(u * 6 + v * 2) + .045 * grain - .36 * grooves;
      const i = (y * 256 + x) * 4;
      image.data.set(relief ? [tone * 255, tone * 255, tone * 255, 255]
        : [46 + tone * 111, 34 + tone * 91, 23 + tone * 72, 255], i);
    }
  }
  context.putImageData(image, 0, 0);
  const texture = new T.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.repeat.set(4, 1);
  if (!relief) texture.colorSpace = T.SRGBColorSpace;
  return texture;
}

export function applyWildlifeMaterials(root: T.Object3D, name: string) {
  const meshes: T.Mesh[] = [];
  root.traverse(object => { if (object instanceof T.Mesh) meshes.push(object); });
  if (name === 'Tembusu') {
    const map = barkTexture(false), bumpMap = barkTexture(true);
    let used = false;
    for (const mesh of meshes) {
      for (const material of [mesh.material].flat()) {
        if (!(material instanceof T.MeshStandardMaterial) || material.name !== '191713') continue;
        addCylindricalUV(mesh.geometry);
        material.color.set(0xffffff);
        material.map = map;
        material.bumpMap = bumpMap;
        material.bumpScale = .025;
        material.roughness = .9;
        material.needsUpdate = true;
        used = true;
      }
    }
    if (!used) { map.dispose(); bumpMap.dispose(); }
  }
  if (name === 'Monitor') {
    const body = meshes.flatMap(mesh => [mesh.material].flat())
      .find(material => material instanceof T.MeshStandardMaterial && material.name === '100f13.001');
    if (!body) return;
    for (const mesh of meshes) {
      if (!/^(Limb|Digit)(?:[._]?\d+)?$/.test(mesh.name)) continue;
      addCylindricalUV(mesh.geometry);
      // Use the body's existing color and tangent-space normal maps on the limbs.
      mesh.material = body;
    }
  }
}
