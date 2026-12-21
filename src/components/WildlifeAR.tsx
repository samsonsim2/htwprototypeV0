import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { endGroundSession, type GroundARLaunch } from './ar/session';
import type { Wildlife } from './ar/wildlife';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { applyWildlifeMaterials } from './ar/wildlifeMaterials';

const widths = {'Mynah-v5': .25, Monitor: 1.25, 'Five-v2': .133, Tembusu: 1};

function release(root: T.Object3D) {
  const textures = new Set<T.Texture>();
  const materials = new Set<T.Material>();
  const geometries = new Set<T.BufferGeometry>();
  root.traverse(o => {
    if (!(o instanceof T.Mesh)) return;
    geometries.add(o.geometry);
    if (o instanceof T.SkinnedMesh) o.skeleton.dispose();
    for (const m of [o.material].flat()) {
      for (const v of Object.values(m)) if (v instanceof T.Texture) textures.add(v);
      materials.add(m);
    }
  });
  materials.forEach(material => material.dispose());
  geometries.forEach(geometry => geometry.dispose());
  textures.forEach(t => { (t.image as ImageBitmap)?.close?.(); t.dispose(); });
}

export default function WildlifeAR({kind, launch, onClose, onRetry}: {
  kind: Wildlife; launch: GroundARLaunch; onClose: () => Promise<void>; onRetry: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [hint, tell] = useState('Opening camera…');
  const [failed, fail] = useState(false);
  const [cameraPreview, setCameraPreview] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [offerCamera, offer] = useState(false);
  const actions = useRef(() => {});
  const close = () => void onClose().catch(() => tell('Tap Back to map again to close AR.'));

  useEffect(() => {
    const el = host.current!, film = video.current!;
    const scene = new T.Scene(), anchor = new T.Group();
    const camera = new T.PerspectiveCamera(48, 1, .005, 40);
    const ray = new T.Raycaster();
    const decoder = new DRACOLoader().setDecoderPath('/wild/').setWorkerLimit(1);
    const loader = new GLTFLoader().setDRACOLoader(decoder);
    scene.add(anchor, new T.HemisphereLight(0xfffaf0,0xcad3db,1.35));
    const sun = new T.DirectionalLight(0xfff4df,1.65);
    sun.position.set(3,6,4);
    scene.add(sun);
    anchor.visible = false;
    let renderer: T.WebGLRenderer, stream: MediaStream, session: XRSession, hits: XRHitTestSource;
    let model: T.Group, tree: T.Group;
    const animate: ((seconds: number) => void)[] = [];
    const peckAxis = new T.Vector3(0, 0, 1), peckRotation = new T.Quaternion();
    const candidate = new T.Vector3(), ground = new T.Vector3();
    let stableSince: number | undefined, fallbackSince = 0;
    let stopped=false, fallback=false, ready=false, growing=false, last=0, growth=0, timer=0;
    const resize = () => {
      if (!renderer || renderer.xr.isPresenting) return;
      const w=el.clientWidth || innerWidth, h=el.clientHeight || innerHeight;
      renderer.setSize(w,h);
      camera.aspect=w/h;
      camera.updateProjectionMatrix();
    };
    const error = (msg:string) => {
      if (stopped) return;
      tell(msg); fail(true); offer(false); setScanning(false); clearTimeout(timer);
      stream?.getTracks().forEach(t=>t.stop());
    };
    async function load(name: keyof typeof widths) {
      const gltf=await loader.loadAsync('/wild/'+name+'.glb');
      const obj=gltf.scene;
      if (stopped) { release(obj); return; }
      applyWildlifeMaterials(obj, name);
      obj.updateMatrixWorld(true);
      const bounds = new T.Box3().setFromObject(obj, true);
      const size = bounds.getSize(new T.Vector3());
      const scale = widths[name] / (name === 'Tembusu' ? size.y : size.x);
      const center = bounds.getCenter(new T.Vector3());
      obj.scale.setScalar(scale);
      obj.position.set(-center.x, -bounds.min.y, -center.z).multiplyScalar(scale);
      const group = new T.Group();
      const count = name === 'Mynah-v5' ? 2 : 1;
      const clip = gltf.animations[0];
      for (let i = 0; i < count; i++) {
        const birdOrModel = i ? clone(obj) : obj;
        const pivot = new T.Group();
        if (count === 2) {
          pivot.position.set(i ? .15 : -.14, 0, i ? -.09 : .025);
          pivot.rotation.y = i ? 1.15 : -.48;
          pivot.scale.setScalar(i ? .92 : 1);
        }
        pivot.add(birdOrModel);
        group.add(pivot);
        if (clip) {
          const mixer = new T.AnimationMixer(birdOrModel);
          const action = mixer.clipAction(clip);
          action.time = i ? clip.duration * (.31 + Math.random() * .28) : 0;
          action.timeScale = count === 2 ? (i ? .87 : 1.09) : 1;
          action.play();
          const body = count === 2 ? birdOrModel.getObjectByName('Joint0') : undefined;
          const head = count === 2 ? birdOrModel.getObjectByName('Joint1') : undefined;
          const peckPeriod = i ? 5.1 : 4.3;
          let elapsed = i ? 2.2 : .55;
          const baseBody = body?.quaternion.clone(), baseHead = head?.quaternion.clone();
          animate.push(seconds => {
            if (body && baseBody) body.quaternion.copy(baseBody);
            if (head && baseHead) head.quaternion.copy(baseHead);
            mixer.update(seconds);
            if (!body || !head || !baseBody || !baseHead) return;
            baseBody.copy(body.quaternion);
            baseHead.copy(head.quaternion);
            elapsed += seconds;
            const phase = elapsed % peckPeriod;
            const dip = Math.max(0, 1 - Math.abs(phase - 1.4) / .55);
            const secondDip = Math.max(0, 1 - Math.abs(phase - 2.05) / .31) * .75;
            const depth = Math.sin(Math.max(dip, secondDip) * Math.PI / 2);
            body.quaternion.premultiply(peckRotation.setFromAxisAngle(peckAxis, depth * .66));
            head.quaternion.premultiply(peckRotation.setFromAxisAngle(peckAxis, depth * .34));
          });
        }
      }
      anchor.add(group);
      return group;
    }
    function beginScan() {
      ready = true;
      if (fallback) {
        fallbackSince = performance.now();
        tell('');
        setScanning(true);
        return;
      }
      tell('');
      setScanning(true);
      clearTimeout(timer);
      timer = window.setTimeout(() => { if (!anchor.visible) offer(true); }, 10000);
    }
    function place() {
      anchor.visible = true;
      setScanning(false);
      offer(false);
      clearTimeout(timer);
      tell(kind === 'Five-v2' ? 'Tap the $5 note on the ground to reveal the Tembusu tree.' : '');
    }
    async function reveal() {
      if (growing || !model.visible) return;
      growing=true;
      tell('Loading the Tembusu…');
      try {
        tree ??= await load('Tembusu');
        if (!tree || stopped) return;
        tree.visible=anchor.visible;
        if (!anchor.visible) return;
        model.visible=false;
        tree.scale.setScalar(.01);
        growth=.01;
        if (fallback) {
          anchor.position.set(0, -.9, -2.5);
          camera.rotation.x = -.12;
        }
        tell('Tembusu tree');
      } catch { if (!stopped) tell('Tree unavailable. Tap the note to try again.'); }
      finally { growing=false; }
    }
    function tap(e:PointerEvent) {
      if (!ready || !e.isPrimary) return;
      const rect=el.getBoundingClientRect();
      const uv=new T.Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height);
      const view= fallback ? camera : renderer.xr.getCamera().cameras[0] || camera;
      ray.setFromCamera(uv,view);
      if (anchor.visible && kind==='Five-v2' && model.visible && ray.intersectObject(model,true).length) {
        void reveal(); return;
      }
    }
    function draw(time: number, frame?: XRFrame) {
      if (stopped) return;
      const dt = Math.min(.06, Math.max(0, (time - last) / 1000));
      last = time;
      animate.forEach(update => update(dt));
      if (growth > 0 && growth < 1) {
        growth = Math.min(1, growth + dt * 1.4);
        tree.scale.setScalar(1 - (1 - growth) ** 3);
      }
      if (ready && !anchor.visible) {
        if (fallback && time - fallbackSince >= 2400) {
          const depth = kind === 'Five-v2' ? .8 : kind === 'Monitor' ? 3.1 : 1.55;
          camera.rotation.x = -.35;
          anchor.position.set(0, -depth * .59, -depth);
          anchor.rotation.y = -.35;
          place();
        } else if (frame && hits && !fallback) {
          const space = renderer.xr.getReferenceSpace();
          const pose = space && frame.getHitTestResults(hits)[0]?.getPose(space);
          const viewer = space && frame.getViewerPose(space);
          if (pose && viewer && pose.transform.matrix[5] > .94) {
            const point = pose.transform.position;
            const eye = viewer.transform.position;
            const distance = Math.hypot(point.x - eye.x, point.z - eye.z);
            ground.set(point.x, point.y, point.z);
            if (eye.y - point.y >= .45 && distance >= .3 && distance <= 5) {
              if (stableSince === undefined || ground.distanceTo(candidate) > .16) {
                candidate.copy(ground);
                stableSince = time;
              }
              if (time - stableSince >= 350) {
                anchor.position.copy(ground);
                anchor.rotation.y = Math.atan2(eye.x - ground.x, eye.z - ground.z);
                place();
              }
            } else stableSince = undefined;
          } else stableSince = undefined;
        }
      }
      renderer.render(scene, camera);
    }
    const ended=()=>{if(!fallback&&!stopped)close()};
    async function cameraMode() {
      if (fallback || stopped) return;
      fallback=true; ready=false; offer(false); clearTimeout(timer);
      setScanning(false);
      try {
        if(session) await endGroundSession(session);
        if(stopped) return;
        renderer.xr.enabled=false;
        camera.position.set(0,0,0); camera.quaternion.identity(); camera.updateMatrixWorld();
        resize();
        stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280}}});
        if(stopped){stream.getTracks().forEach(t=>t.stop());return;}
        film.srcObject=stream; await film.play();
        if(stopped)return;
        setCameraPreview(true);
        renderer.setAnimationLoop(draw);
        if(model)beginScan()
      } catch { error('Allow camera access and open this page over HTTPS to use AR.'); }
    }
    actions.current=()=>void cameraMode();
    async function start() {
      if(stopped)return;
      renderer=new T.WebGLRenderer({alpha:true,antialias:true});
      renderer.setPixelRatio(Math.min(devicePixelRatio,1.6));
      el.appendChild(renderer.domElement); resize();
      const asset=load(kind).then(obj=>{model=obj}).catch(()=>error('Could not load the model. Check your connection and retry.'));
      try {
        session=await launch.session;
        if(stopped)return;
        session.addEventListener('end',ended);
        renderer.xr.enabled=true;
        renderer.xr.setReferenceSpaceType('local');
        await renderer.xr.setSession(session);
        const viewer=await session.requestReferenceSpace('viewer');
        hits=await session.requestHitTestSource!({space:viewer});
        if(stopped){hits?.cancel();return}
        if(!hits)throw Error();
        renderer.setAnimationLoop(draw);
      } catch { await cameraMode(); }
      await asset;
      if(!stopped && !ready && model && (!fallback || film.srcObject)) beginScan();
    }
    const suppress=(e:Event)=>e.preventDefault();
    launch.overlayRoot.addEventListener('beforexrselect',suppress);
    if (kind === 'Five-v2') el.addEventListener('pointerup',tap);
    window.addEventListener('resize',resize);
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')close()};
    window.addEventListener('keydown',escape);
    // Skip the discarded StrictMode mount before requesting the camera.
    queueMicrotask(()=>void start().catch(()=>error('Unable to start 3D on this device.')));
    return ()=>{
      stopped=true; clearTimeout(timer);
      session?.removeEventListener('end',ended);
      launch.overlayRoot.removeEventListener('beforexrselect',suppress);
      el.removeEventListener('pointerup',tap);
      window.removeEventListener('resize',resize);
      window.removeEventListener('keydown',escape);
      stream?.getTracks().forEach(t=>t.stop()); film.srcObject=null;
      try {hits?.cancel()}catch{}
      renderer?.setAnimationLoop(null);
      release(scene); decoder.dispose(); renderer?.dispose(); renderer?.domElement.remove();
    };
  },[launch,kind]);

  return createPortal(<section role="dialog" aria-modal="true" aria-label="Wildlife AR" style={{position:'absolute',inset:0,background:cameraPreview?'black':'transparent'}}>
    <video muted autoPlay playsInline ref={video} style={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover'}}/>
    <div ref={host} style={{position:'absolute',inset:0,touchAction:'none'}}/>
    <button type="button" className="ar-capsule" style={{position:'absolute',top:'calc(16px + env(safe-area-inset-top))',left:16}} onClick={close}>Back to map</button>
    {scanning && <div style={{position:'absolute',inset:0,display:'grid',placeItems:'center',padding:16,pointerEvents:'none'}}>
      <div role="status" style={{background:'rgba(0,0,0,.64)',color:'white',padding:'22px 24px',width:'min(100%, 340px)',
        boxSizing:'border-box',display:'grid',justifyItems:'center',alignContent:'center',gap:8,textAlign:'center'}}>
        <style>{`
          .wildlife-scan-phone { animation: wildlife-scan 2.2s ease-in-out infinite; transform-origin: center; }
          @keyframes wildlife-scan { 0%,100% { transform:translateX(-12px) rotate(-14deg) } 50% { transform:translateX(12px) rotate(14deg) } }
          @media (prefers-reduced-motion: reduce) { .wildlife-scan-phone { animation:none } }
        `}</style>
        <svg aria-hidden="true" width="120" height="52" viewBox="0 0 120 52" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M32 26H12m0 0 6-5m-6 5 6 5m70-5h20m0 0-6-5m6 5-6 5"/>
          <g className="wildlife-scan-phone"><rect x="49" y="8" width="22" height="36" rx="3"/><path d="M57 39h6"/></g>
        </svg>
        <div><strong>{cameraPreview ? 'Aim at the ground' : 'Scan the ground'}</strong></div>
        <div>{cameraPreview ? 'Angle your phone down slightly. The model will appear in the camera preview automatically.' : 'Point your phone at the ground and slowly sweep it left and right. Hold steady when you find a flat area.'}</div>
      </div></div>}
    <div style={{position:'absolute',bottom:'calc(24px + env(safe-area-inset-bottom))',left:16,right:16,display:'grid',justifyItems:'center',gap:10,pointerEvents:'none'}}>
      {hint && !scanning && <p role="status" style={{background:'#111d',padding:'10px 16px',borderRadius:0,textAlign:'center'}}>{hint}</p>}
      {(failed || offerCamera) && <button type="button" className="ar-capsule" style={{pointerEvents:'auto'}}
        onClick={failed ? onRetry : actions.current}>{failed ? 'Retry' : 'Use camera preview'}</button>}
    </div>
  </section>,launch.overlayRoot);
}

