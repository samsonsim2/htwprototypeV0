import * as T from 'three';

function addCylindricalUV(geometry: T.BufferGeometry, tilesPerUnit?: number) {
  if (geometry.hasAttribute('uv')) return;
  geometry.computeBoundingBox();
  const center = geometry.boundingBox!.getCenter(new T.Vector3()).toArray();
  const size = geometry.boundingBox!.getSize(new T.Vector3()).toArray();
  const axis = size.indexOf(Math.max(...size));
  const radialA = (axis + 1) % 3, radialB = (axis + 2) % 3;
  const uTiles = tilesPerUnit ? Math.max(1, Math.round(Math.PI * (size[radialA] + size[radialB]) / 2 * tilesPerUnit)) : 1;
  const vTiles = tilesPerUnit ? size[axis] * tilesPerUnit : 1;
  const position = geometry.getAttribute('position');
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    const point = [position.getX(i), position.getY(i), position.getZ(i)];
    uv[i * 2] = (Math.atan2(
      (point[radialB] - center[radialB]) / (size[radialB] || 1),
      (point[radialA] - center[radialA]) / (size[radialA] || 1),
    ) / (2 * Math.PI) + .5) * uTiles;
    uv[i * 2 + 1] = (.5 + (point[axis] - center[axis]) / (size[axis] || 1)) * vTiles;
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

const scalePatch = { x: 272, y: 868, size: 64 };

function scaleTile(source: T.Texture) {
  const image = source.image as CanvasImageSource & {width: number; height: number};
  const scale = image.width / 1024;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = scalePatch.size;
  canvas.getContext('2d')!.drawImage(image, scalePatch.x * scale, scalePatch.y * scale,
    scalePatch.size * scale, scalePatch.size * scale, 0, 0, canvas.width, canvas.height);
  const texture = new T.CanvasTexture(canvas);
  texture.flipY = source.flipY;
  texture.colorSpace = source.colorSpace;
  texture.wrapS = texture.wrapT = T.MirroredRepeatWrapping;
  return texture;
}

function textureDensity(geometry: T.BufferGeometry) {
  const uv = geometry.getAttribute('uv'), positions = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!uv || !index) return 1;
  const lengths: number[] = [];
  const step = Math.max(3, Math.floor(index.count / 1800 / 3) * 3);
  for (let i = 0; i + 2 < index.count; i += step) {
    const a = index.getX(i), b = index.getX(i + 1);
    const x = (uv.getX(a) + uv.getX(b)) / 2 * 1024;
    const y = (uv.getY(a) + uv.getY(b)) / 2 * 1024;
    if (Math.abs(x - 314) > 80 || Math.abs(y - 890) > 110) continue;
    const distance = Math.hypot(positions.getX(a) - positions.getX(b),
      positions.getY(a) - positions.getY(b), positions.getZ(a) - positions.getZ(b));
    const texels = Math.hypot(uv.getX(a) - uv.getX(b), uv.getY(a) - uv.getY(b)) * 1024;
    if (distance > 0.0001 && texels > .01) lengths.push(texels / distance / scalePatch.size);
  }
  lengths.sort((a, b) => a - b);
  return lengths[Math.floor(lengths.length / 2)] ?? 2;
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
    const body = meshes.find(mesh => mesh.material instanceof T.MeshStandardMaterial &&
      mesh.material.name === '100f13.001');
    const material = body?.material;
    if (!body || !(material instanceof T.MeshStandardMaterial) || !material.map || !material.normalMap) return;
    const tiled = material.clone();
    tiled.map = scaleTile(material.map);
    tiled.normalMap = scaleTile(material.normalMap);
    const density = textureDensity(body.geometry);
    for (const mesh of meshes) {
      if (!/^(Limb|Digit)(?:[._]?\d+)?$/.test(mesh.name)) continue;
      addCylindricalUV(mesh.geometry, density);
      mesh.material = tiled;
    }
  }
}