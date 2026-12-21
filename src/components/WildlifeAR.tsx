import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { endGroundSession, type GroundARLaunch } from './ar/session';
import type { Wildlife } from './ar/wildlife';

const widths = {'Mynah-v5': .25, Monitor: 1.25, 'Five-v2': .133, Tembusu: .65};

function release(root: T.Object3D) {
  const textures = new Set<T.Texture>();
  root.traverse(o => {
    if (!(o instanceof T.Mesh)) return;
    o.geometry.dispose();
    if (o instanceof T.SkinnedMesh) o.skeleton.dispose();
    for (const m of [o.material].flat()) {
      for (const v of Object.values(m)) if (v instanceof T.Texture) textures.add(v);
      m.dispose();
    }
  });
  textures.forEach(t => { (t.image as ImageBitmap)?.close?.(); t.dispose(); });
}

export default function WildlifeAR({kind, launch, onClose, onRetry}: {
  kind: Wildlife; launch: GroundARLaunch; onClose: () => Promise<void>; onRetry: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [hint, tell] = useState('Opening camera…');
  const [failed, fail] = useState(false);
  const [manual, setManual] = useState(false);
  const [placed, setPlaced] = useState(false);
  const [offerCamera, offer] = useState(false);
  const actions = useRef({reset: () => {}, fallback: () => {}});
  const close = () => void onClose().catch(() => tell('Tap Back to map again to close AR.'));

  useEffect(() => {
    const el = host.current!, film = video.current!;
    const scene = new T.Scene(), anchor = new T.Group();
    const camera = new T.PerspectiveCamera(48, 1, .005, 40);
    const ray = new T.Raycaster();
    const decoder = new DRACOLoader().setDecoderPath('/wild/').setWorkerLimit(1);
    const loader = new GLTFLoader().setDRACOLoader(decoder);
    const ring = new T.Mesh(new T.RingGeometry(.047,.054,48).rotateX(-Math.PI/2),new T.MeshBasicMaterial({color:0xffffff}));
    scene.add(anchor, ring, new T.HemisphereLight(0xfffaf0,0xcad3db,1.65));
    const sun = new T.DirectionalLight(0xfff4df,2.2);
    sun.position.set(3,6,4);
    scene.add(sun);
    anchor.visible = ring.visible = false;
    let renderer: T.WebGLRenderer, stream: MediaStream, session: XRSession, hits: XRHitTestSource;
    let model: T.Group, tree: T.Group, mixer: T.AnimationMixer;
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
      tell(msg); fail(true); offer(false); clearTimeout(timer);
      stream?.getTracks().forEach(t=>t.stop());
    };
    async function load(name: keyof typeof widths) {
      const gltf=await loader.loadAsync('/wild/'+name+'.glb');
      const obj=gltf.scene;
      if (stopped) { release(obj); return; }
      obj.updateMatrixWorld(true);
      const bounds=new T.Box3().setFromObject(obj,true);
      const scale=widths[name]/bounds.getSize(new T.Vector3()).x;
      const center=bounds.getCenter(new T.Vector3());
      obj.scale.setScalar(scale);
      obj.position.set(-center.x,-bounds.min.y,-center.z).multiplyScalar(scale);
      const group=new T.Group();
      group.add(obj);
      anchor.add(group);
      if (gltf.animations.length) {
        mixer=new T.AnimationMixer(obj);
        mixer.clipAction(gltf.animations[0]).play();
      }
      return group;
    }
    function reset() {
      anchor.visible=false; setPlaced(false);
      if (tree) tree.visible=false;
      if (model) model.visible=true;
      growth=0;
      tell(fallback ? 'Camera mode · Tap the ground to position the model.' : 'Move slowly and aim at a flat patch of ground.');
      if (!fallback) {
        clearTimeout(timer);
        timer=window.setTimeout(()=>{if(!anchor.visible) offer(true)},6500);
      }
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
      if (anchor.visible) return;
      if (fallback) {
        const depth=widths[kind]/(.62*Math.min(camera.aspect,1)*2*Math.tan(T.MathUtils.degToRad(camera.fov/2)));
        anchor.position.copy(ray.ray.direction).multiplyScalar(-depth/ray.ray.direction.z);
        anchor.rotation.set(kind==='Five-v2' ? .95 : .36,kind==='Five-v2'?0:-.35,0);
        anchor.position.y-=widths[kind]*(kind==='Mynah-v5'?.3:.12);
      } else {
        if (!ring.visible) return;
        anchor.position.copy(ring.position);
        const eye=view.getWorldPosition(new T.Vector3());
        anchor.rotation.set(0,Math.atan2(eye.x-anchor.position.x,eye.z-anchor.position.z),0);
      }
      anchor.visible=true; ring.visible=false; setPlaced(true); offer(false);
      tell(kind==='Five-v2'?'Tap the $5 note to reveal the Tembusu.':fallback?'Camera mode · Use Reposition to move it.':'');
    }
    function draw(time:number, frame?:XRFrame) {
      if(stopped) return;
      const dt=Math.min(.06,Math.max(0,(time-last)/1000)); last=time;
      mixer?.update(dt);
      if (growth>0 && growth<1) {
        growth=Math.min(1,growth+dt*1.4);
        tree.scale.setScalar(1-(1-growth)**3);
        if(fallback) anchor.scale.setScalar(1/(1+4*growth));
      }
      if (frame && hits && !anchor.visible && ready && !fallback) {
        const space=renderer.xr.getReferenceSpace();
        const pose=space && frame.getHitTestResults(hits)[0]?.getPose(space);
        const valid=!!pose && pose.transform.matrix[5]>.91;
        if(valid!==ring.visible) tell(valid?'Tap to place at the ring.':'Aim at a flat patch of ground.');
        ring.visible=valid;
        if(valid) ring.position.setFromMatrixPosition(new T.Matrix4().fromArray(pose.transform.matrix));
      }
      renderer.render(scene,camera);
    }
    const ended=()=>{if(!fallback&&!stopped)close()};
    async function cameraMode() {
      if (fallback || stopped) return;
      fallback=true; ready=false; offer(false); clearTimeout(timer);
      ring.visible=false;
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
        setManual(true);
        renderer.setAnimationLoop(draw);
        if(model){ready=true;reset()}
      } catch { error('Allow camera access and open this page over HTTPS to use AR.'); }
    }
    actions.current={reset:()=>{anchor.scale.setScalar(1);reset()},fallback:()=>void cameraMode()};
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
      if(!stopped && model && (!fallback || film.srcObject)) { ready=true; reset(); }
    }
    const suppress=(e:Event)=>e.preventDefault();
    launch.overlayRoot.addEventListener('beforexrselect',suppress);
    el.addEventListener('pointerup',tap);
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

  return createPortal(<section role="dialog" aria-modal="true" aria-label="Wildlife AR" style={{position:'absolute',inset:0,background:manual?'black':'transparent'}}>
    <video muted autoPlay playsInline ref={video} style={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover'}}/>
    <div ref={host} style={{position:'absolute',inset:0,touchAction:'none'}}/>
    <button type="button" className="ar-capsule" style={{position:'absolute',top:'calc(16px + env(safe-area-inset-top))',left:16}} onClick={close}>Back to map</button>
    <div style={{position:'absolute',bottom:'calc(24px + env(safe-area-inset-bottom))',left:16,right:16,display:'grid',justifyItems:'center',gap:10,pointerEvents:'none'}}>
      {hint && <p role="status" style={{background:'#111d',padding:'10px 16px',borderRadius:20,textAlign:'center'}}>{hint}</p>}
      {(failed||offerCamera||placed) && <button type="button" className="ar-capsule" style={{pointerEvents:'auto'}} onClick={failed?onRetry:offerCamera?actions.current.fallback:actions.current.reset}>{failed?'Retry':offerCamera?'Use camera mode':'Reposition'}</button>}
    </div>
  </section>,launch.overlayRoot);
}

