import * as T from 'three';

type Point = {x: number; y: number; z: number};
type Pose = {position: Point; rotation: Point & {w: number}; intrinsics: number[]; trackingStatus: string};
type Frame = {processCpuResult: {reality?: Pose}};
type Pipeline = {
  name: string;
  onStart?: (event: {GLctx: WebGL2RenderingContext}) => void;
  onUpdate?: (event: Frame) => void;
  onRender?: () => void;
  onException?: () => void;
  onCameraStatusChange?: (event: {status: string}) => void;
};
type Engine = {
  GlTextureRenderer: {pipelineModule: () => Pipeline};
  XrController: {
    configure: (options: {scale: 'absolute'}) => void;
    pipelineModule: () => Pipeline;
    hitTest: (x: number, y: number, options: string[]) => Array<{position: Point}>;
  };
  addCameraPipelineModules: (modules: Pipeline[]) => void;
  removeCameraPipelineModules: (names: string[]) => void;
  run: (options: {canvas: HTMLCanvasElement; webgl2: boolean}) => void;
  stop: () => void;
};

const engineUrl = 'https://cdn.jsdelivr.net/npm/@8thwall/engine-binary@1/dist/xr.js';
let loading: Promise<Engine> | undefined;

function loadEngine() {
  if (loading) return loading;
  loading = new Promise<Engine>((resolve, reject) => {
    const script = document.createElement('script');
    const clean = () => {
      clearTimeout(timeout);
      window.removeEventListener('xrloaded', loaded);
    };
    const fail = () => {
      clean();
      script.remove();
      reject(new Error('Could not load iPhone AR tracking.'));
    };
    const loaded = () => {
      const engine = (window as Window & {XR8?: Engine}).XR8;
      if (!engine) { fail(); return; }
      clean();
      resolve(engine);
    };
    const timeout = window.setTimeout(fail, 15000);
    window.addEventListener('xrloaded', loaded, {once: true});
    script.onerror = fail;
    script.src = engineUrl;
    script.crossOrigin = 'anonymous';
    script.dataset.preloadChunks = 'slam';
    document.head.appendChild(script);
  }).catch(error => { loading = undefined; throw error; });
  return loading;
}

const probes = [.35, .5, .65].flatMap(x => [.5, .62, .74].map(y => [x, y]));
const forward = new T.Vector3();
const candidate = new T.Vector3();

// Feature points come from the tracked scene. Require a spread of points at
// the same height around the placement ray before accepting a horizontal patch.
function groundHit(engine: Engine, camera: T.PerspectiveCamera) {
  camera.getWorldDirection(forward);
  if (forward.y >= -.12) return null;
  const eye = camera.position;
  const points = probes.flatMap(([x,y]) => engine.XrController.hitTest(x,y,['FEATURE_POINT']).slice(0,1))
    .map(result => result.position)
    .filter(p => eye.y - p.y >= .45 && eye.y - p.y <= 2.3 && Math.hypot(p.x-eye.x,p.z-eye.z) <= 5);
  let best: Point[] = [];
  for (const point of points) {
    const band = points.filter(p => Math.abs(p.y - point.y) <= .045);
    if (band.length > best.length) best = band;
  }
  if (best.length < 5) return null;
  const height = best.reduce((sum, point) => sum + point.y, 0) / best.length;
  const travel = (height - eye.y) / forward.y;
  candidate.copy(eye).addScaledVector(forward, travel);
  const xs = best.map(p => p.x), zs = best.map(p => p.z);
  const spanX = Math.max(...xs) - Math.min(...xs), spanZ = Math.max(...zs) - Math.min(...zs);
  if (spanX < .22 || spanZ < .18) return null;
  if (candidate.x < Math.min(...xs)-.18 || candidate.x > Math.max(...xs)+.18 ||
      candidate.z < Math.min(...zs)-.18 || candidate.z > Math.max(...zs)+.18) return null;
  const distance = Math.hypot(candidate.x-eye.x,candidate.z-eye.z);
  return distance >= .3 && distance <= 5 ? candidate : null;
}

export function startIphoneGroundAR({
  host, camera, motion, onRenderer, onFrame, onError, needsGround,
}: {
  host: HTMLElement;
  camera: T.PerspectiveCamera;
  motion: Promise<boolean>;
  onRenderer: (renderer: T.WebGLRenderer) => void;
  onFrame: (time: number, ground: Point | null) => void;
  onError: () => void;
  needsGround: () => boolean;
}) {
  let stopped = false, engine: Engine | undefined;
  let modules: Pipeline[] = [];
  const canvas = document.createElement('canvas');
  Object.assign(canvas.style,{position:'absolute',inset:'0',width:'100%',height:'100%'});
  host.appendChild(canvas);
  let renderer: T.WebGLRenderer | undefined, pose: Pose | undefined;
  let scanTime = 0, latestHit: Point | null = null;
  function stop() {
    if (stopped) return;
    stopped=true;
    try {
      if (engine) {
        try {engine.stop();}
        finally {engine.removeCameraPipelineModules(modules.map(module=>module.name));}
      }
    } finally {canvas.remove();}
  }
  function fail() {
    if (stopped) return;
    try {stop();} catch {}
    onError();
  }

  void Promise.all([motion,loadEngine()]).then(([allowed,xr]) => {
    if (stopped) return;
    if (!allowed) { fail(); return; }
    engine = xr;
    xr.XrController.configure({scale:'absolute'});
    modules = [xr.GlTextureRenderer.pipelineModule(),xr.XrController.pipelineModule(),{
      name:'bus166-iphone-ground-ar',
      onStart: ({GLctx}) => {
        if (stopped) return;
        renderer = new T.WebGLRenderer({canvas,context:GLctx,alpha:true,antialias:true});
        renderer.autoClear = false;
        onRenderer(renderer);
      },
      onUpdate: ({processCpuResult}) => { pose=processCpuResult.reality; },
      onRender: () => {
        if (stopped || !renderer || !pose) return;
        camera.position.set(pose.position.x,pose.position.y,pose.position.z);
        camera.quaternion.set(pose.rotation.x,pose.rotation.y,pose.rotation.z,pose.rotation.w);
        camera.projectionMatrix.fromArray(pose.intrinsics);
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
        camera.updateMatrixWorld(true);
        const time = performance.now();
        if (pose.trackingStatus !== 'NORMAL') latestHit=null;
        else if (needsGround() && time-scanTime >= 90) {
          latestHit=groundHit(xr,camera)?.clone() ?? null;
          scanTime=time;
        }
        renderer.resetState();
        renderer.setViewport(0,0,canvas.width,canvas.height);
        renderer.clearDepth();
        onFrame(time,latestHit);
      },
      onException: fail,
      onCameraStatusChange: ({status}) => { if (status === 'failed') fail(); },
    }];
    xr.addCameraPipelineModules(modules);
    xr.run({canvas,webgl2:true});
  }).catch(fail);

  return stop;
}
