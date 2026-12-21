import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  useMap,
} from 'react-leaflet';
import L from 'leaflet';
import { Navigation, Play, Pause, Settings, Layers, Moon, Sun } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Link } from 'react-router-dom';
import { BOARDING_AUDIO_URL, getStoredPins, LocationPin } from '../config';
import { journeyPins, isWalkingStop, WALKING_STOP_IDS, nearWalkingPath, backOnBusPath } from '../journeyRoutes';
import { macritchieWalkingRoute } from '../macritchieWalkingRoute';
import { projectWalkingProgress, advanceWalkingProgress } from '../walkingProgress';
import MagneticField from './MagneticField';
import MapDebugOverlays from './MapDebugOverlays';
import DebugAudioPanel from './DebugAudioPanel';
import { fadeGain, loadFade, type FadeSettings } from './audioFade';
import MapSubtitles from './MapSubtitles';
import BusArrival from './BusArrival';
import DirectionGuides from './DirectionGuides';
import JourneyOpening from './JourneyOpening';
import usePlaybackField from './usePlaybackField';
import FieldDebugPanel, { DEFAULT_FIELD_SETTINGS } from './FieldDebugPanel';
import { launchGroundAR, type GroundARLaunch } from './ar/session';
import { wildlifeAt, type Wildlife } from './ar/wildlife';

const WildlifeAR = React.lazy(() => import('./WildlifeAR'));
const MANUAL_PAVILION_IDS = new Set(['pin-11', 'pin-11b', 'pin-12']);

class ARLoadBoundary extends React.Component<{ onClose: () => void; launch: { dispose: () => Promise<void> }; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { void this.props.launch.dispose().catch(() => {}); }
  render() {
    return this.state.failed ? createPortal(<div className="ar-loading" role="dialog" aria-modal="true" aria-label="AR unavailable">
      <p>AR could not load. Refresh the app to try again.</p>
      <button type="button" className="ar-capsule" onClick={this.props.onClose}>Back to map</button>
    </div>, document.body) : this.props.children;
  }
}

const makeDotIcon = (colour: string, size = 10, pulseIndex = -1) => L.divIcon({
  className: 'soft-location-marker',
  html: `<span class="soft-location-dot${pulseIndex >= 0 ? ' walking-pin-pulse' : ''}" style="animation-delay:${pulseIndex * 0.45}s;width:${size}px;height:${size}px;left:${(28 - size) / 2}px;top:${(28 - size) / 2}px;background:${colour};box-shadow:0 0 ${size * 0.4}px ${size * 0.2}px ${colour.slice(0, 7)}99;filter:blur(${size * 0.08}px)"></span>`,
  iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -8],
});
const pinIcon = makeDotIcon('#FF8A3D', 5);
const inactivePinIcon = makeDotIcon('#2D4A36F5', 5);
const walkingPinIcons = WALKING_STOP_IDS.map((_, i) => makeDotIcon('#FF8A3D', 5, i));
const userIcon = makeDotIcon('#80C9FF');
const DEFAULT_ZOOM_BOOST = Math.log2(1.2);
function getDistance(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371e3;
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

type RoutePathProps = {
  pins: LocationPin[];
  animated?: boolean;
  pedestrian?: boolean;
  progress?: number;
};

function RoutePath({ pins, animated = true, pedestrian = false, progress = 0 }: RoutePathProps) {
  const map = useMap();
  useEffect(() => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.style.position = 'absolute';
    svg.style.pointerEvents = 'none';
    svg.style.overflow = 'hidden';
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('fill', 'none');
    path.setAttribute('class', pedestrian ? 'walking-route-path' : `route-path${animated ? '' : ' route-path-inactive'}`);
    path.setAttribute('stroke', pedestrian ? '#e53935' : '#888888');
    path.setAttribute('stroke-width', pedestrian ? '3' : '0.5');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(path);
    const completedPath = path.cloneNode(false) as SVGPathElement;
    if (pedestrian) svg.appendChild(completedPath);
    map.getPanes().overlayPane.appendChild(svg);

    const update = () => {
      const size = map.getSize();
      svg.setAttribute('width', String(size.x));
      svg.setAttribute('height', String(size.y));
      const topLeft = map.containerPointToLayerPoint([0, 0]);
      svg.style.transform = `translate(${topLeft.x}px, ${topLeft.y}px)`;

      // Project without Leaflet's integer rounding to retain subpixel precision.
      const origin = map.getPixelOrigin();
      const offset = map.containerPointToLayerPoint([0, 0]);
      const precise = pins.map(pin => map.project([pin.lat, pin.lng], map.getZoom()).subtract(origin).subtract(offset))
        .filter((point, i, all) => i === 0 || point.distanceTo(all[i - 1]) > 0.001);
      if (precise.length < 2) { path.setAttribute('d', ''); return; }
      if (pedestrian) {
        // Round locally instead of a broad spline that could cut across roads.
        // A geographic cap keeps the same shape at every zoom level.
        const cornerLimit = map.project([pins[0].lat + 8 / 111320, pins[0].lng], map.getZoom())
          .distanceTo(map.project([pins[0].lat, pins[0].lng], map.getZoom()));
        let d = `M ${precise[0].x} ${precise[0].y}`;
        for (let i = 1; i < precise.length - 1; i++) {
          const before = precise[i - 1];
          const corner = precise[i];
          const after = precise[i + 1];
          const incoming = corner.distanceTo(before);
          const outgoing = corner.distanceTo(after);
          const listeningStop = pins[i]?.id.startsWith('pin-');
          const trim = listeningStop ? 0 : Math.min(cornerLimit, incoming * 0.35, outgoing * 0.35);
          const entry = corner.add(before.subtract(corner).multiplyBy(trim / incoming));
          const exit = corner.add(after.subtract(corner).multiplyBy(trim / outgoing));
          d += ` L ${entry.x} ${entry.y} Q ${corner.x} ${corner.y} ${exit.x} ${exit.y}`;
        }
        const end = precise[precise.length - 1];
        path.setAttribute('d', `${d} L ${end.x} ${end.y}`);
        const length = path.getTotalLength();
        path.setAttribute('stroke', '#999999');
        path.setAttribute('stroke-width', '4');
        path.style.filter = 'blur(0.65px)';
        completedPath.setAttribute('d', path.getAttribute('d')!);
        completedPath.setAttribute('stroke', '#254b39');
        completedPath.setAttribute('stroke-width', '4');
        completedPath.style.filter = 'blur(0.65px)';
        const fraction = Math.max(0, Math.min(1, progress));
        completedPath.style.display = fraction > 0 ? '' : 'none';
        completedPath.setAttribute('stroke-dasharray', `${length * fraction} ${length + 1}`);
        return;
      }
      const handles = precise.map((point, i) => {
        const before = precise[Math.max(0, i - 1)];
        const after = precise[Math.min(precise.length - 1, i + 1)];
        const direction = after.subtract(before);
        const incoming = i ? point.distanceTo(before) : point.distanceTo(after);
        const outgoing = i < precise.length - 1 ? point.distanceTo(after) : incoming;
        return direction.multiplyBy(Math.min(incoming, outgoing) * 0.33 / (Math.hypot(direction.x, direction.y) || 1));
      });
      let d = `M ${precise[0].x} ${precise[0].y}`;
      for (let i = 0; i < precise.length - 1; i++) {
        let a = precise[i].add(handles[i]);
        const end = precise[i + 1];
        const b = end.subtract(handles[i + 1]);
        if (pins[i]?.id === 'pin-9' && pins[i + 1]?.id === 'pin-10') {
          // These stops are almost collinear with the pavilion. Give the
          // departure a gentle bow while keeping the arrival tangent shared
          // with the next segment, so the curve flows smoothly through Walk 1.
          const direction = end.subtract(precise[i]);
          a = a.add(L.point(-direction.y, direction.x).multiplyBy(0.3));
        }
        d += ` C ${a.x} ${a.y}, ${b.x} ${b.y}, ${end.x} ${end.y}`;
      }
      path.setAttribute('d', d);
    };
    const hide = () => { svg.style.visibility = 'hidden'; };
    const show = () => { update(); svg.style.visibility = ''; };
    update();
    map.on('move resize viewreset', update);
    map.on('zoomstart', hide);
    map.on('zoomend', show);
    return () => {
      map.off('move resize viewreset', update);
      map.off('zoomstart', hide);
      map.off('zoomend', show);
      svg.remove();
    };
  }, [map, pins, animated, pedestrian, progress]);
  return null;
}
function DebugMapFocus({ pin }: { pin: LocationPin | null }) {
  const map = useMap();
  useEffect(() => {
    if (pin) map.setView([pin.lat, pin.lng], 17 + DEFAULT_ZOOM_BOOST, { animate: false });
  }, [map, pin]);
  return null;
}
function WalkingRouteFocus({ walking, pins }: { walking: boolean; pins: LocationPin[] }) {
  const map = useMap();
  useEffect(() => {
    if (!walking) return;
    const stops = pins;
    if (!stops.length) return;
    const size = map.getSize();
    const options = {
      paddingTopLeft: L.point(40, Math.min(160, size.y * 0.22)),
      paddingBottomRight: L.point(40, Math.min(180, size.y * 0.25)),
      maxZoom: 17 + DEFAULT_ZOOM_BOOST,
      duration: 1.2,
    };
    // Include more of the surrounding path, beyond simply fitting the pins.
    const bounds = L.latLngBounds(stops.map(pin => L.latLng(pin.lat, pin.lng))).pad(0.4);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) map.fitBounds(bounds, options);
    else map.flyToBounds(bounds, options);
  }, [map, walking, pins]);
  return null;
}

function LocationMarker({ setUserPos, visible, followUser }: { setUserPos: (pos: [number, number]) => void; visible: boolean; followUser: boolean }) {
  const [position, setPosition] = useState<L.LatLng | null>(null);
  const map = useMap();
  const followUserRef = useRef(followUser);
  const latestPositionRef = useRef<L.LatLng | null>(null);
  useEffect(() => {
    const resumingBus = followUser && !followUserRef.current;
    followUserRef.current = followUser;
    if (resumingBus && latestPositionRef.current) {
      map.setView(latestPositionRef.current, 17 + DEFAULT_ZOOM_BOOST, { animate: true });
    }
  }, [followUser, map]);

  const handleRecenter = () => {
    if (position) {
      map.setView(position, 17 + DEFAULT_ZOOM_BOOST);
    }
  };

  useEffect(() => {
    let disposed = false;
    let hasLocated = false;
    const watchId = navigator.geolocation.watchPosition(
      (result) => {
        if (disposed) return;
        const next = L.latLng(result.coords.latitude, result.coords.longitude);
        latestPositionRef.current = next;
        setPosition(next);
        setUserPos([next.lat, next.lng]);
        // Keep GPS and audio triggers live without moving the walking overview.
        if (!followUserRef.current) { hasLocated = true; return; }
        // Use a fixed close-up zoom, independent of GPS accuracy bounds.
        // Subsequent fixes keep the user centered while preserving their zoom.
        if (!hasLocated) {
          hasLocated = true;
          map.setView(next, 17 + DEFAULT_ZOOM_BOOST, { animate: false });
        } else {
          map.panTo(next, { animate: true, duration: 0.5 });
        }
      },
      (error) => {
        if (disposed) return;
        console.error('Location error:', error.message);
        if (hasLocated) return;
        const fallback = L.latLng(1.370050598938354, 103.84907773928799);
        setPosition(fallback);
        setUserPos([fallback.lat, fallback.lng]);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
    );
    return () => {
      disposed = true;
      navigator.geolocation.clearWatch(watchId);
    };
  }, [map, setUserPos]);
  return position === null ? null : (
    <>
      {visible && <Marker position={position} icon={userIcon} title="Your location">
        <Popup>You are here</Popup>
      </Marker>}
      <div
        className="leaflet-bottom leaflet-left recenter-control"
        style={{ pointerEvents: 'auto' }}
      >
        <div className="leaflet-control">
          <button
            onClick={handleRecenter}
            className="w-12 h-12 bg-white rounded-xl shadow-lg flex items-center justify-center text-zinc-900 hover:bg-zinc-50 active:scale-95 transition-all border border-zinc-200"
            title="Recenter to my location"
          >
            <Navigation className="w-6 h-6 fill-current text-blue-500" />
          </button>
        </div>
      </div>
    </>
  );
}

export default function MapPage() {
  const [pins] = useState<LocationPin[]>(getStoredPins());
  // Deliberately session-only: refresh always returns to the bus journey.
  const [walking, setWalking] = useState(false);
  const [leavingBus, setLeavingBus] = useState(false);
  const walkingRef = useRef(false);
  const navigationPins = useMemo(() => journeyPins(pins, walking), [pins, walking]);
  const busRoutePins = useMemo(() => journeyPins(pins, false), [pins]);
  const walkingGeometry = useMemo(() => macritchieWalkingRoute(pins), [pins]);
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const [walkedMetres, setWalkedMetres] = useState(0);
  const routeLength = useMemo(() => walkingGeometry.length
    ? projectWalkingProgress(walkingGeometry, [walkingGeometry[0].lat, walkingGeometry[0].lng]).total : 0, [walkingGeometry]);
  useEffect(() => {
    if (!walking || !userPos || debugPlaybackRef.current) return;
    const projected = projectWalkingProgress(walkingGeometry, userPos);
    setWalkedMetres(previous => advanceWalkingProgress(previous, projected.along, projected.distance));
  }, [walking, userPos, walkingGeometry]);
  const walkingProgress = routeLength ? walkedMetres / routeLength : 0;
  const [activePin, setActivePin] = useState<LocationPin | null>(null);
  const [waitingToListen, setWaitingToListen] = useState(false);
  const boardedBusRef = useRef(false);
  const [mtAlverniaBoarded, setMtAlverniaBoarded] = useState(false);
  const [showBoardingInstructions, setShowBoardingInstructions] = useState(true);
  const [subtitlesStarted, setSubtitlesStarted] = useState(false);
  const [showDirectionGuides, setShowDirectionGuides] = useState(false);
  const [pavilionContinued, setPavilionContinued] = useState(false);
  const pavilionContinuedRef = useRef<string | null>(null);
  const pavilionFadeRef = useRef<number | null>(null);
  const [showPavilionGuide, setShowPavilionGuide] = useState(false);
  const [showLandmarks, setShowLandmarks] = useState(false);
  const [showParkRoute, setShowParkRoute] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [showOpening, setShowOpening] = useState(true);
  useEffect(() => {
    if (!hasStarted) return;
    const timer = window.setTimeout(() => setShowOpening(false), 850);
    return () => window.clearTimeout(timer);
  }, [hasStarted]);
  const [mapOpacity, setMapOpacity] = useState(0);
  const [showRoute, setShowRoute] = useState(true);
  const [showMarkers, setShowMarkers] = useState(true);
  const [showLocationNames, setShowLocationNames] = useState(false);
  const [showGeofences, setShowGeofences] = useState(true);
  const [debugPlayback, setDebugPlayback] = useState(false);
  const [fadeSettings, setFadeSettings] = useState(loadFade);
  const [fadeProgress, setFadeProgress] = useState<number | null>(null);
  const audioCardRef = useRef<HTMLDivElement | null>(null);
  const [audioClearance, setAudioClearance] = useState(260);
  useEffect(() => {
    const card = audioCardRef.current;
    if (!card) return;
    const measure = () => setAudioClearance(card.getBoundingClientRect().height + (parseFloat(getComputedStyle(card).bottom) || 18) + 16);
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    window.addEventListener('resize', measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [hasStarted, activePin, showOpening]);
  const changeFadeSettings = (value: FadeSettings) => {
    setFadeSettings(value);
    try { localStorage.setItem('htw-audio-fade', JSON.stringify(value)); } catch { /* Session settings still apply. */ }
  };
  const [arScene, setArScene] = useState<{ kind: Wildlife; launch: GroundARLaunch } | null>(null);
  const arLaunchRef = useRef<GroundARLaunch | null>(null);
  useEffect(() => () => { void arLaunchRef.current?.dispose().catch(() => {}); }, []);
  const arOpenRef = useRef(false);
  const debugPlaybackRef = useRef(false);
  const playbackRequestRef = useRef(0);
  const [debugPinId, setDebugPinId] = useState(pins[0]?.id ?? '');
  const [showLayerDebug, setShowLayerDebug] = useState(false);
  const [fieldSettings, setFieldSettings] = useState({ ...DEFAULT_FIELD_SETTINGS });
  const [darkMap, setDarkMap] = useState(false);
  const lightPaletteRef = useRef({ color: DEFAULT_FIELD_SETTINGS.color, background: DEFAULT_FIELD_SETTINGS.background });
  const toggleMapTheme = () => {
    if (!darkMap) lightPaletteRef.current = { color: fieldSettings.color, background: fieldSettings.background };
    const palette = darkMap ? lightPaletteRef.current : { color: '#e8e6df', background: '#000000' };
    setFieldSettings(current => ({ ...current, ...palette }));
    setDarkMap(!darkMap);
  };
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const formatTime = (seconds: number) => {
    const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
    return Math.floor(safe / 60) + ':' + String(safe % 60).padStart(2, '0');
  };
  const [audioError, setAudioError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const firstAudioRef = useRef<HTMLAudioElement | null>(null);
  const secondAudioRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => { audioRef.current = firstAudioRef.current; }, []);
  const playbackField = usePlaybackField(audioRef);
  const pendingAudioRef = useRef<HTMLAudioElement | null>(null);
  const fadingAudiosRef = useRef<HTMLAudioElement[]>([]);
  const fadeIntervalsRef = useRef<number[]>([]);
  const fadeCompletionsRef = useRef(new Map<number, () => void>());
  const isSwitchingRef = useRef(false);
  const switchTimeoutRef = useRef<number | null>(null);

  const fadeOutAndStopAudio = (audioEl: HTMLAudioElement, settings = fadeSettings): Promise<void> => new Promise(resolve => {
    const startVolume = audioEl.volume;
    const startedAt = performance.now();

    const intervalId = window.setInterval(() => {
      const progress = Math.min(1, (performance.now() - startedAt) / (settings.seconds * 1000));
      playbackField.setVolume(audioEl, startVolume * (1 - fadeGain(progress, settings)));

      if (progress >= 1) {
        window.clearInterval(intervalId);

        try {
          audioEl.pause();
          audioEl.currentTime = 0;
          audioEl.removeAttribute('src');
          audioEl.load();
        } catch (err) {
          console.warn('Error while stopping faded audio:', err);
        }

        fadingAudiosRef.current = fadingAudiosRef.current.filter((a) => a !== audioEl);
        fadeIntervalsRef.current = fadeIntervalsRef.current.filter((id) => id !== intervalId);
        fadeCompletionsRef.current.delete(intervalId);
        resolve();
      }
    }, 50);

    fadeIntervalsRef.current.push(intervalId);
    fadeCompletionsRef.current.set(intervalId, resolve);
  });

  const getClosestPinInRange = (pos: [number, number]) => {
    const nearbyPins = navigationPins
      .map((pin) => ({
        pin,
        distance: getDistance(pos[0], pos[1], pin.lat, pin.lng),
      }))
      .filter((item) => item.distance <= item.pin.radius &&
        item.pin.id !== pavilionContinuedRef.current &&
        !(boardedBusRef.current && item.pin.id === 'pin-1'))
      .sort((a, b) => a.distance - b.distance);

    return nearbyPins.length > 0 ? nearbyPins[0].pin : null;
  };

  const leaveBus = async () => {
    const getOffPin = pins.find(pin => pin.id === 'pin-9b');
    if (walkingRef.current || !getOffPin || !audioRef.current) return;
    const request = ++playbackRequestRef.current;
    if (switchTimeoutRef.current) window.clearTimeout(switchTimeoutRef.current);
    switchTimeoutRef.current = null;
    pendingAudioRef.current?.pause();
    pendingAudioRef.current = null;
    fadeIntervalsRef.current.forEach(id => window.clearInterval(id));
    fadeIntervalsRef.current = [];
    fadeCompletionsRef.current.forEach(resolve => resolve());
    fadeCompletionsRef.current.clear();
    fadingAudiosRef.current.forEach(audio => { audio.pause(); audio.removeAttribute('src'); audio.load(); });
    fadingAudiosRef.current = [];
    const audio = audioRef.current;
    // Lock GPS and controls until the exclusive transition has finished.
    walkingRef.current = true;
    setWalking(true);
    setDebugPinId(getOffPin.id);
    setLeavingBus(true);
    isSwitchingRef.current = true;
    try {
      // Start within the tap gesture, without waiting for the GPS fade.
      // Mobile browsers can reject playback after an asynchronous fade.
      audio.pause();
      if (request === playbackRequestRef.current) await playPinAudio(getOffPin);
    } finally {
      if (request + 1 === playbackRequestRef.current) {
        isSwitchingRef.current = false;
        setLeavingBus(false);
      }
    }
  };

  const playPinAudio = async (pin: LocationPin, userConfirmed = false) => {
    if (!audioRef.current) return;
    if (pavilionFadeRef.current !== null) window.clearInterval(pavilionFadeRef.current);
    pavilionFadeRef.current = null;
    setPavilionContinued(false);
    setShowPavilionGuide(false);
    setShowLandmarks(false);
    setShowParkRoute(false);
    if (pin.id === pavilionContinuedRef.current) pavilionContinuedRef.current = null;

    const request = ++playbackRequestRef.current;
    setElapsed(0);
    setDuration(0);
    setAudioError(null);
    setActivePin(pin);

    const manualPavilion = MANUAL_PAVILION_IDS.has(pin.id) && !userConfirmed;
    setWaitingToListen(manualPavilion);
    if (!pin.audioUrl || manualPavilion || (pin.id === 'pin-13' && !userConfirmed)) {
      if (pin.id === 'pin-13') setMtAlverniaBoarded(false);
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
      setIsPlaying(false);
      return;
    }

    audioRef.current.src = pin.audioUrl;
    playbackField.setVolume(audioRef.current, 1);
    audioRef.current.currentTime = 0;

    try {
      await audioRef.current.play();
      if (request === playbackRequestRef.current) setIsPlaying(true);
    } catch (err) {
      if (request !== playbackRequestRef.current) return;
      console.warn('Audio play failed:', err);
      setIsPlaying(false);
      setAudioError('Tap play to start audio.');
    }
  };

  const switchToPinAudio = async (nextPin: LocationPin) => {
    if (!audioRef.current || isSwitchingRef.current) return;
    if (!nextPin.audioUrl || nextPin.id === 'pin-13' || MANUAL_PAVILION_IDS.has(nextPin.id)) {
      await playPinAudio(nextPin);
      return;
    }

    const request = ++playbackRequestRef.current;
    isSwitchingRef.current = true;
    setAudioError(null);

    const outgoing = audioRef.current;
    const incoming = outgoing === firstAudioRef.current ? secondAudioRef.current : firstAudioRef.current;
    const settings = { ...fadeSettings };
    let completed = false;
    let loadTimeout: number | undefined;
    try {
      if (!incoming) return;
      playbackField.connectFadeAudio(incoming);
      incoming.src = nextPin.audioUrl;
      incoming.currentTime = 0;
      playbackField.setVolume(incoming, 1);
      // Keep the existing player audible throughout loading and buffering.
      pendingAudioRef.current = incoming;
      await Promise.race([
        incoming.play(),
        new Promise<never>((_, reject) => {
          loadTimeout = window.setTimeout(() => reject(new Error('Incoming audio timed out')), 15000);
        }),
      ]);
      window.clearTimeout(loadTimeout);
      if (pendingAudioRef.current === incoming) pendingAudioRef.current = null;
      if (request !== playbackRequestRef.current) {
        incoming.pause();
        return;
      }
      audioRef.current = incoming;
      playbackField.activate(incoming);
      setActivePin(nextPin);
      setWaitingToListen(false);
      setElapsed(incoming.currentTime);
      setDuration(Number.isFinite(incoming.duration) ? incoming.duration : 0);
      setIsPlaying(true);
      if (!outgoing.paused && !outgoing.ended) {
        fadingAudiosRef.current.push(outgoing);
        setFadeProgress(0);
        const startedAt = performance.now();
        const intervalId = window.setInterval(() => {
          if (request === playbackRequestRef.current) {
            setFadeProgress(Math.min(1, (performance.now() - startedAt) / (settings.seconds * 1000)));
          }
        }, 30);
        fadeIntervalsRef.current.push(intervalId);
        try {
          await fadeOutAndStopAudio(outgoing, settings);
        } finally {
          window.clearInterval(intervalId);
          fadeIntervalsRef.current = fadeIntervalsRef.current.filter(id => id !== intervalId);
        }
      } else {
        outgoing.pause();
      }
      completed = true;
    } catch (err) {
      if (request !== playbackRequestRef.current) return;
      incoming?.pause();
      console.warn('Failed to start incoming audio:', err);
      // Preserve the current recording if the incoming recording cannot start.
      setIsPlaying(!outgoing.paused);
      setAudioError('Could not start the next track. Please try again.');
    } finally {
      window.clearTimeout(loadTimeout);
      if (pendingAudioRef.current === incoming) pendingAudioRef.current = null;
      if (request === playbackRequestRef.current) {
        isSwitchingRef.current = false;
        setFadeProgress(null);
      } else if (!completed && incoming && audioRef.current !== incoming) {
        incoming.pause();
      }
    }
  };

  useEffect(() => {
    if (debugPlaybackRef.current || arOpenRef.current || !userPos || !hasStarted || !audioRef.current) return;
    if (isSwitchingRef.current) return;

    const closestPin = getClosestPinInRange(userPos);

    if (!closestPin) return;
    if (activePin?.id === closestPin.id) return;
    // Keep a manually selected recording at a shared geofence (9 / 9b).
    if (activePin && activePin.lat === closestPin.lat && activePin.lng === closestPin.lng) return;

    if (switchTimeoutRef.current) {
      window.clearTimeout(switchTimeoutRef.current);
    }

    switchTimeoutRef.current = window.setTimeout(() => {
      if (!debugPlaybackRef.current && !arOpenRef.current) void switchToPinAudio(closestPin);
    }, 500);

    return () => {
      if (switchTimeoutRef.current) {
        window.clearTimeout(switchTimeoutRef.current);
      }
    };
  }, [userPos, hasStarted, activePin, debugPlayback, arScene, walking, leavingBus]);

  useEffect(() => {
    return () => {
      ++playbackRequestRef.current;
      pendingAudioRef.current?.pause();
      pendingAudioRef.current = null;
      if (pavilionFadeRef.current !== null) window.clearInterval(pavilionFadeRef.current);
      if (switchTimeoutRef.current) {
        window.clearTimeout(switchTimeoutRef.current);
      }

      fadeIntervalsRef.current.forEach((id) => window.clearInterval(id));
      fadeIntervalsRef.current = [];
      fadeCompletionsRef.current.forEach(resolve => resolve());
      fadeCompletionsRef.current.clear();

      fadingAudiosRef.current.forEach((audio) => {
        try {
          audio.pause();
          audio.currentTime = 0;
          audio.removeAttribute('src');
          audio.load();
        } catch (err) {
          console.warn('Cleanup error:', err);
        }
      });

      fadingAudiosRef.current = [];
    };
  }, []);

  const stopPreviewAudio = () => {
    setFadeProgress(null);
    if (pavilionFadeRef.current !== null) window.clearInterval(pavilionFadeRef.current);
    pavilionFadeRef.current = null;
    ++playbackRequestRef.current;
    isSwitchingRef.current = false;
    setLeavingBus(false);
    if (switchTimeoutRef.current) window.clearTimeout(switchTimeoutRef.current);
    switchTimeoutRef.current = null;
    pendingAudioRef.current?.pause();
    pendingAudioRef.current = null;
    fadeIntervalsRef.current.forEach(id => window.clearInterval(id));
    fadeIntervalsRef.current = [];
    fadeCompletionsRef.current.forEach(resolve => resolve());
    fadeCompletionsRef.current.clear();
    fadingAudiosRef.current.forEach(audio => { audio.pause(); audio.removeAttribute('src'); audio.load(); });
    fadingAudiosRef.current = [];
    const audio = audioRef.current;
    if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
    setActivePin(null);
    setIsPlaying(false);
    setElapsed(0);
    setDuration(0);
    setAudioError(null);
  };

  const enterDebugPlayback = () => {
    debugPlaybackRef.current = true;
    setDebugPlayback(true);
    setDebugPinId(activePin?.id ?? pins[0]?.id ?? '');
    stopPreviewAudio();
  };

  const continuePavilionWalk = () => {
    if (!activePin || !['pin-10', 'pin-11', 'pin-11b', 'pin-12'].includes(activePin.id) || pavilionContinuedRef.current === activePin.id) return;
    pavilionContinuedRef.current = activePin.id;
    setPavilionContinued(true);
    const audio = audioRef.current;
    if (!audio || audio.paused) { setIsPlaying(false); return; }
    const startVolume = audio.volume;
    const startedAt = performance.now();
    pavilionFadeRef.current = window.setInterval(() => {
      const progress = Math.min(1, (performance.now() - startedAt) / 1200);
      playbackField.setVolume(audio, startVolume * (1 - progress));
      if (progress === 1) {
        window.clearInterval(pavilionFadeRef.current!);
        pavilionFadeRef.current = null;
        audio.pause();
        playbackField.setVolume(audio, 1);
        setIsPlaying(false);
      }
    }, 30);
  };

  const goBackToPavilion = () => {
    const pin = pins.find(candidate => candidate.id === activePin?.id);
    if (!pin || !['pin-10', 'pin-11', 'pin-11b', 'pin-12'].includes(pin.id)) return;
    playbackField.prepare();
    void playPinAudio(pin);
  };

  const previewDebugPin = (id: string) => {
    const pin = pins.find(candidate => candidate.id === id);
    if (!pin) return;
    debugPlaybackRef.current = true;
    setDebugPlayback(true);
    setDebugPinId(pin.id);
    stopPreviewAudio();
    playbackField.prepare();
    void playPinAudio(pin);
  };

  const exitDebugPlayback = () => {
    stopPreviewAudio();
    debugPlaybackRef.current = false;
    setDebugPlayback(false);
  };

  const previewCrossfade = (id: string) => {
    const pin = pins.find(candidate => candidate.id === id);
    if (!pin || isSwitchingRef.current || fadeProgress !== null) return;
    debugPlaybackRef.current = true;
    setDebugPlayback(true);
    setDebugPinId(pin.id);
    playbackField.prepare();
    void switchToPinAudio(pin);
  };

  const encounter = wildlifeAt(activePin?.id, activePin?.audioUrl === BOARDING_AUDIO_URL, pavilionContinued);
  const openAR = () => {
    if (!encounter || isSwitchingRef.current || arOpenRef.current) return;
    const launch = launchGroundAR();
    arLaunchRef.current = launch;
    arOpenRef.current = true;
    if (switchTimeoutRef.current) window.clearTimeout(switchTimeoutRef.current);
    switchTimeoutRef.current = null;
    setArScene({ kind: encounter.kind, launch });
  };

  const closeAR = async () => {
    const launch = arLaunchRef.current;
    if (!launch) return;
    await launch.dispose();
    if (arLaunchRef.current !== launch) return;
    arLaunchRef.current = null;
    arOpenRef.current = false;
    setArScene(null);
  };

  const retryAR = () => {
    if (!arScene) return;
    const launch = launchGroundAR();
    void arLaunchRef.current?.dispose().catch(() => {});
    arLaunchRef.current = launch;
    setArScene({ ...arScene, launch });
  };

  const seekAudio = (seconds: number) => {
    const audio = audioRef.current;
    if (leavingBus || isSwitchingRef.current || !audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    audio.currentTime = Math.max(0, Math.min(seconds, audio.duration));
    setElapsed(audio.currentTime);
  };

  const handleStart = async () => {
    playbackField.prepare();
    setHasStarted(true);

    if (!userPos) return;

    const closestPin = getClosestPinInRange(userPos);
    if (!closestPin) return;

    await playPinAudio(closestPin);
  };

  const toggleAudio = () => {
    if (isSwitchingRef.current || pavilionContinued) return;
    if (activePin?.id === 'pin-13' && !mtAlverniaBoarded) return;
    playbackField.prepare();
    if (!audioRef.current || !activePin?.audioUrl || waitingToListen) return;

    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      const currentSrc = audioRef.current.currentSrc || audioRef.current.src;
      const expectedAbsoluteUrl = new URL(activePin.audioUrl, window.location.origin).href;

      if (currentSrc !== expectedAbsoluteUrl && !currentSrc.endsWith(activePin.audioUrl)) {
        audioRef.current.src = activePin.audioUrl;
        audioRef.current.currentTime = 0;
      }

      audioRef.current
        .play()
        .then(() => setIsPlaying(true))
        .catch((err) => {
          console.error('Play failed:', err);
          setAudioError('Tap again to start audio.');
        });
    }
  };

  const waitingAtMtAlvernia = activePin?.id === 'pin-13' && !mtAlverniaBoarded;
  const canBoardBus = (activePin?.id === 'pin-1' && activePin.audioUrl !== BOARDING_AUDIO_URL) || waitingAtMtAlvernia;
  const boardBus = () => {
    if (!canBoardBus || !activePin || isSwitchingRef.current) return;
    setShowBoardingInstructions(false);
    if (switchTimeoutRef.current !== null) window.clearTimeout(switchTimeoutRef.current);
    switchTimeoutRef.current = null;
    if (!debugPlaybackRef.current) boardedBusRef.current = true;
    playbackField.prepare();
    if (activePin.id === 'pin-13') {
      setMtAlverniaBoarded(true);
      void playPinAudio(activePin, true);
      return;
    }
    void playPinAudio({ ...activePin, audioUrl: BOARDING_AUDIO_URL });
  };

  const canLeaveBus = hasStarted && !walking &&
    (activePin?.id === 'pin-9' || (!debugPlayback && !!(userPos && nearWalkingPath(userPos, pins))));

  useEffect(() => {
    if (!walking || leavingBus || arScene) return;
    const position: [number, number] | null = debugPlayback
      ? (activePin ? [activePin.lat, activePin.lng] : null)
      : userPos;
    if (!position || !backOnBusPath(position, pins)) return;
    walkingRef.current = false;
    setWalking(false);
  }, [walking, userPos, pins, debugPlayback, activePin, leavingBus, arScene]);

  const pavilionPrompt = !showOpening && ['pin-10', 'pin-11', 'pin-11b', 'pin-12'].includes(activePin?.id ?? '') ? (<motion.section className="pavilion-instructions" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .65 }}>
          <h1>{pavilionContinued ? 'Ready for the next stretch?' : 'Stay here for this story.'}</h1>
          <p>{pavilionContinued ? (activePin?.id === 'pin-10' ? 'Walk towards the reservoir and look for the first pavilion. Begin when you are ready to move.' : activePin?.id === 'pin-12' ? 'Follow the directions to the Amenities Centre. Begin when you are ready to move.' : 'Follow the path along the reservoir to find the next pavilion. Begin when you are ready to move.') : activePin?.id === 'pin-10' ? 'Stand beside the fig tree and listen to this story.' : 'Find a comfortable place at the pavilion. This is a listening stop.'}</p>
          {activePin?.id === 'pin-12' && !pavilionContinued && <button type="button" className="direction-guide-link" onClick={() => setShowLandmarks(true)}><span className="phone-info-icon" aria-hidden="true" /><span>View landmarks</span></button>}
          {pavilionContinued ? <button type="button" className="direction-guide-link" onClick={() => setShowPavilionGuide(true)}><span className="phone-info-icon" aria-hidden="true" /><span>View direction guides</span></button> : null}
        </motion.section>) : null;
  return (
    <div inert={!!arScene} className={`relative w-full h-full bg-zinc-950${darkMap ? " dark-map" : ""}${showOpening ? " opening-active" : ""}`}>
      <div hidden={showOpening} className="map-header absolute top-0 left-0 right-0 z-[1000] pointer-events-none">
        <div className="map-header-row">
          <div className="map-toolbar">
            <div className="map-tool">
              <button type="button" onClick={toggleMapTheme} aria-pressed={darkMap}
                aria-label="Dark map" title={darkMap ? 'Switch to light map' : 'Switch to dark map'}
                className="flex items-center justify-center rounded-xl border backdrop-blur-md">
                {darkMap ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
              </button>
            </div>      {hasStarted && (
        <aside className="map-tool text-white">
          <button type="button" title="Map overlays" aria-label="Map overlay debug settings"
            aria-expanded={showLayerDebug} aria-controls="map-overlay-debug"
            onClick={() => setShowLayerDebug(!showLayerDebug)}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/10 text-white/80 backdrop-blur-md hover:text-white">
            <Layers className="h-5 w-5" />
          </button>
          {showLayerDebug && (
            <div id="map-overlay-debug" className="map-debug-popover space-y-3 rounded-xl border border-white/10 bg-zinc-950/95 p-3 shadow-lg backdrop-blur-md">
              <p className="text-sm font-medium">Debug · Map overlays</p>
              <label className="flex min-h-10 cursor-pointer items-center justify-between gap-3 text-xs">
                Route line
                <input type="checkbox" checked={showRoute} onChange={e => setShowRoute(e.target.checked)} className="h-5 w-5 accent-emerald-500" />
              </label>
              <label className="flex min-h-10 cursor-pointer items-center justify-between gap-3 text-xs">
                Location markers
                <input type="checkbox" checked={showMarkers} onChange={e => setShowMarkers(e.target.checked)} className="h-5 w-5 accent-emerald-500" />              </label>
              <label className="flex min-h-10 cursor-pointer items-center justify-between gap-3 text-xs">
                Stop names & radius labels
                <input type="checkbox" checked={showLocationNames} onChange={e => setShowLocationNames(e.target.checked)} className="h-5 w-5 accent-emerald-500" />
              </label>
              <label className="flex min-h-10 cursor-pointer items-center justify-between gap-3 text-xs">
                Geofence circles
                <input type="checkbox" checked={showGeofences} onChange={e => setShowGeofences(e.target.checked)} className="h-5 w-5 accent-emerald-500" />
              </label>
            </div>
          )}
        </aside>
      )}
      {hasStarted && <DebugAudioPanel pins={pins} enabled={debugPlayback} selectedId={debugPinId}
        activeId={activePin?.id} playing={isPlaying} elapsed={elapsed} duration={duration}
        onEnter={enterDebugPlayback} onExit={exitDebugPlayback} onPreview={previewDebugPin}
        onTogglePlayback={toggleAudio} onSeek={seekAudio}
        fadeSettings={fadeSettings} onFadeSettings={changeFadeSettings} fadeProgress={fadeProgress}
        audioClearance={audioClearance}
        onCrossfade={previewCrossfade} />}
      {hasStarted && (
        <FieldDebugPanel settings={fieldSettings} onChange={setFieldSettings}
          mapOpacity={mapOpacity} onMapOpacity={setMapOpacity} />
      )}
          <Link
            to="/configurelocation"
            className="pointer-events-auto w-9 h-9 bg-white/10 backdrop-blur-md border border-white/10 rounded-xl flex items-center justify-center text-white/80 hover:text-white transition-colors"
          >
            <Settings className="w-5 h-5" />
          </Link></div>
        </div>
      </div>

      <div className="map-scene absolute inset-0 z-0" inert={showOpening}>
        <MapContainer
          center={[1.370050598938354, 103.84907773928799]}
          zoom={15 + DEFAULT_ZOOM_BOOST}
          zoomSnap={0}
          style={{ height: '100%', width: '100%', background: fieldSettings.background }}
          zoomControl={false}
        >
          <TileLayer
            opacity={mapOpacity}
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          />


          <MagneticField pins={pins} enabled={true} userPos={debugPlayback && activePin ? [activePin.lat, activePin.lng] : userPos} settings={fieldSettings}
            sampleAudio={playbackField.sample} />
          <DebugMapFocus pin={debugPlayback && !(walking && activePin && (isWalkingStop(activePin.id) || activePin.id === 'pin-9b')) ? activePin : null} />
          <MapDebugOverlays pins={pins} circles={showGeofences} labels={showLocationNames && showMarkers} activeId={activePin?.id} />
          <WalkingRouteFocus walking={walking} pins={walkingGeometry} />
          {hasStarted && !debugPlayback && <LocationMarker setUserPos={setUserPos} visible={showMarkers} followUser={!walking} />}
          {showRoute && <>
            <RoutePath pins={busRoutePins} />
            <RoutePath pins={walkingGeometry} animated={walking} pedestrian progress={walkingProgress} />
          </>}

          {pins.map((pin) => (
            <React.Fragment key={pin.id}>
              {showMarkers && pin.id !== 'pin-9b' && <Marker key={`${pin.id}-${isWalkingStop(pin.id) && walking}`} position={[pin.lat, pin.lng]}
                icon={isWalkingStop(pin.id) ? (walking ? walkingPinIcons[WALKING_STOP_IDS.indexOf(pin.id)] : inactivePinIcon) : pinIcon}
                title={`${pin.name}${isWalkingStop(pin.id) && !walking ? ' (walking route inactive)' : ''}`}>
                <Popup>
                  <div className="p-1">
                    <h3 className="font-bold text-zinc-900">{pin.name}</h3>
                    <p className="text-xs text-zinc-600 mt-1">{pin.description}</p>
                    {pins.filter(candidate => candidate.lat === pin.lat && candidate.lng === pin.lng).map(candidate => (
                      <button key={candidate.id} type="button" className="mt-2 block text-xs underline" onClick={() => previewDebugPin(candidate.id)}>
                        Debug: play {candidate.name}
                      </button>
                    ))}
                  </div>
                </Popup>
              </Marker>}

            </React.Fragment>
          ))}

        </MapContainer>
      </div>

      <AnimatePresence>
        {!showOpening && waitingAtMtAlvernia && <motion.section className="map-boarding-instructions" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.8 }} aria-label="Mt Alvernia boarding instructions">
          <h1>Wait for bus 166 at<br />Mt Alvernia Hospital station<BusArrival stop="51069" /></h1>
        </motion.section>}
        {!showOpening && showBoardingInstructions && (!activePin || activePin.id === 'pin-1') && <motion.section className="map-boarding-instructions" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.8 }} aria-label="Boarding instructions">
          <h1>Wait for bus 166 at<br />Ang Mo Kio Interchange<BusArrival stop="54009" /></h1>
          <motion.div className="map-boarding-copy" animate={{ opacity: subtitlesStarted ? 0 : 1 }} transition={{ duration: 0.65 }} aria-hidden={subtitlesStarted}>
            <p>Board the bus and settle<br />in.</p>
            <p>Remember to head<br />upstairs and sit near the<br />front when a seat is<br />available.</p>
            <p>Start once you are<br />seated.</p>
          </motion.div>
        </motion.section>}
      </AnimatePresence>
      <AnimatePresence>
        {!showOpening && !walking && !leavingBus && (activePin?.id === 'pin-8' || activePin?.id === 'pin-9') && <motion.section className="map-boarding-instructions" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.65 }} aria-label="Decide to step outside or stay on board">
          <h1 className={activePin?.id === 'pin-9' ? 'decision-pulse' : undefined}>{activePin?.id === 'pin-8' ? <>At the next stop, step outside<br />or stay on board.<span style={{ display: 'block', marginTop: 12 }}>The choice is yours.</span></> : <>Decide to step outside<br />or stay on board...</>}</h1>
        </motion.section>}
      </AnimatePresence>
      <AnimatePresence>
        {!showOpening && ((walking && leavingBus) || activePin?.id === 'pin-9b') && <motion.section className="map-boarding-instructions fig-tree-instructions" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.65 }} aria-label="Find the fig tree">
          <h1>Find the fig tree</h1>
          <div className="fig-tree-copy">
            <p>Go down the stairs</p>
            <p>Through the tunnel</p>
            <p>Towards the park</p>
            <button type="button" className="phone-help-link" onClick={() => setShowParkRoute(true)}><span aria-hidden="true" className="phone-info-icon" /><span>Show me photos</span></button>
          </div>
        </motion.section>}
      </AnimatePresence>

      {hasStarted && !leavingBus && activePin?.id !== 'pin-9b' && <MapSubtitles key={activePin?.audioUrl ?? 'no-track'} audioRef={audioRef}
        leadingContent={pavilionPrompt}
        hideCue={pavilionContinued}
        onSubtitlesStarted={setSubtitlesStarted}
        onOpenDirections={activePin?.id === 'pin-12b' ? () => setShowDirectionGuides(true) : undefined}
        belowBoardingHeading={waitingAtMtAlvernia || activePin?.id === 'pin-8' || activePin?.id === 'pin-9' || (showBoardingInstructions && activePin?.id === 'pin-1' && activePin.audioUrl !== BOARDING_AUDIO_URL)}
        trackId={activePin?.audioUrl === BOARDING_AUDIO_URL ? 'boarding' : activePin?.id}
        audioUrl={activePin?.audioUrl} />}
      <AnimatePresence>{showDirectionGuides && <DirectionGuides onClose={() => setShowDirectionGuides(false)} />}</AnimatePresence>
      <AnimatePresence>{showPavilionGuide && <DirectionGuides singlePavilion={activePin?.id !== 'pin-12' && activePin?.id !== 'pin-10'} variant={activePin?.id === 'pin-10' ? 'fig-route' : activePin?.id === 'pin-12' ? 'amenities' : 'bus'} pavilionNumber={activePin?.id === 'pin-11b' ? 3 : 2} onClose={() => setShowPavilionGuide(false)} />}</AnimatePresence>
      <AnimatePresence>{showLandmarks && <DirectionGuides variant="landmarks" onClose={() => setShowLandmarks(false)} />}</AnimatePresence>
      <AnimatePresence>{showParkRoute && <DirectionGuides variant="park-route" onClose={() => setShowParkRoute(false)} />}</AnimatePresence>
      {(activePin || canLeaveBus) && <div className="audio-bottom-wash" aria-hidden="true" />}
      <AnimatePresence>
        {(activePin || canLeaveBus) && (
          <motion.div initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 16, opacity: 0 }}
            ref={audioCardRef} className="audio-card absolute z-[1000] text-zinc-800">
            {canLeaveBus && <div className="journey-actions">
              <button type="button" className="journey-ar-launch" onClick={() => void leaveBus()}>I Left the Bus</button>
            </div>}
            {encounter && <button type="button" style={{ marginBottom: 8 }} className="journey-ar-launch" onClick={openAR}>{encounter.label}</button>}
            {canBoardBus &&
              <button type="button" className="journey-ar-launch" onClick={boardBus}>I'm on the bus</button>}
            <AnimatePresence mode="wait">
              {activePin && (activePin.id === 'pin-10' || MANUAL_PAVILION_IDS.has(activePin.id)) && (
                waitingToListen ? (
                  <motion.button key="pavilion-listen" type="button" className="journey-ar-launch" onClick={() => {
                    playbackField.prepare();
                    void playPinAudio(activePin, true);
                  }}>Sit and listen</motion.button>
                ) : (
                  <motion.button key={pavilionContinued ? 'pavilion-back' : 'pavilion-continue'} type="button" className="journey-ar-launch" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .4 }} onClick={pavilionContinued ? goBackToPavilion : continuePavilionWalk}>
                    {pavilionContinued ? 'Go back' : activePin.id === 'pin-10' ? 'Continue walking' : activePin.id === 'pin-12' ? 'Continue walking - end of walk' : `Continue walking - start part ${activePin.id === 'pin-11b' ? 3 : 2}`}
                  </motion.button>
                )
              )}
            </AnimatePresence>
            {leavingBus && <p role="status" className="mb-2 text-xs">Switching to the walking route…</p>}
            {debugPlayback && <p className="debug-audio-status mb-2 text-xs font-bold">DEBUG AUDIO PREVIEW - GPS triggers paused</p>}
            <h2 className="mb-4 truncate font-mono text-sm font-normal tracking-wide" title={activePin?.name}>{activePin?.name ?? 'Optional MacRitchie walk'}</h2>
            {activePin?.id === 'pin-17' && <p role="status" className="text-sm">You’ve reached the end of the journey.</p>}
            {activePin?.audioUrl && !waitingToListen && <div className="flex items-start gap-2">
              <button type="button" onClick={toggleAudio} disabled={leavingBus || waitingAtMtAlvernia} aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
                className="-mt-5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-zinc-800">
                {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
              </button>
              <div className="min-w-0 flex-1">
                <div className="audio-seek-track relative h-px w-full bg-zinc-400/50">
                  <div aria-hidden="true" className="h-full bg-zinc-800 transition-[width] duration-200 ease-linear"
                    style={{ width: `${duration > 0 ? Math.min(elapsed / duration, 1) * 100 : 0}%` }} />
                  <input type="range" min={0} max={duration || 1} step={0.1}
                    value={Math.min(elapsed, duration)} disabled={duration <= 0 || leavingBus}
                    aria-label="Seek audio" aria-valuetext={formatTime(elapsed)}
                    onChange={event => seekAudio(event.currentTarget.valueAsNumber)}
                    className="absolute -top-3 left-0 m-0 h-6 w-full cursor-pointer opacity-0 disabled:cursor-default" />
                </div>
                <div className="mt-2 flex justify-between font-mono text-[11px] tabular-nums text-zinc-500">
                  <span aria-label="Elapsed time">{formatTime(elapsed)}</span>
                  <span aria-label="Remaining time">-{formatTime(duration - elapsed)}</span>
                </div>
              </div>
            </div>}
            {audioError && <p role="status" className="mt-1 text-xs text-red-700">{audioError}</p>}
          </motion.div>
        )}
      </AnimatePresence>
      {arScene && <ARLoadBoundary key={arScene.launch.id} launch={arScene.launch} onClose={closeAR}><React.Suspense fallback={createPortal(<div className="ar-loading" role="dialog" aria-modal="true" aria-label="Loading AR"><p>Opening ground tracking…</p><button type="button" className="ar-capsule" onClick={closeAR}>Back to map</button></div>, arScene.launch.overlayRoot)}>
        <WildlifeAR kind={arScene.kind} launch={arScene.launch} onClose={closeAR} onRetry={retryAR} />
      </React.Suspense></ARLoadBoundary>}
      {[firstAudioRef, secondAudioRef].map((playerRef, index) => <audio
        key={index}
        ref={playerRef}
        preload="auto"
        onEnded={e => { if (e.currentTarget === audioRef.current) setIsPlaying(false); }}
        onLoadStart={e => { if (e.currentTarget === audioRef.current) { setElapsed(0); setDuration(0); } }}
        onLoadedMetadata={e => { if (e.currentTarget === audioRef.current) setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0); }}
        onDurationChange={e => { if (e.currentTarget === audioRef.current) setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0); }}
        onTimeUpdate={e => { if (e.currentTarget === audioRef.current) setElapsed(e.currentTarget.currentTime); }}
        onError={e => {
          if (e.currentTarget !== audioRef.current) return;
          setIsPlaying(false);
          setAudioError('Failed to load audio file. Please try again.');
        }}
        className="hidden"
      />)}

      {showOpening && <JourneyOpening settings={fieldSettings} onContinue={handleStart} />}
    </div>
  );
}





