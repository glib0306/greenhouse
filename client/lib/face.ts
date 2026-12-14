/**
 * Face sign-in helpers. face-api.js (with its bundled TensorFlow.js) and the three models are served by this
 * application from /face/, so face sign-in works fully offline. Images stay in the browser: only the
 * 128-value face descriptor is sent to the server.
 */
declare global { interface Window { faceapi?: any } }

let loading: Promise<any> | null = null;

function base() {
  // The UI is served from the site root (Next dev server and the desktop build alike).
  return '/face/';
}

export function cameraAvailable(): string | null {
  if (typeof window === 'undefined') return 'no window';
  if (!window.isSecureContext) return 'insecure';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return 'unsupported';
  return null;
}

/** Loads face-api.js and the detector, landmark and recognition models once. */
export function loadFaceApi(): Promise<any> {
  if (loading) return loading;
  loading = new Promise<any>((resolve, reject) => {
    const ready = async () => {
      try {
        const fa = window.faceapi;
        if (!fa) throw new Error('face-api.js did not load');
        await fa.tf.ready();
        const url = base() + 'model';
        await Promise.all([fa.nets.tinyFaceDetector.loadFromUri(url), fa.nets.faceLandmark68Net.loadFromUri(url), fa.nets.faceRecognitionNet.loadFromUri(url)]);
        resolve(fa);
      } catch (e) { loading = null; reject(e); }
    };
    if (window.faceapi) { ready(); return; }
    const s = document.createElement('script');
    s.src = base() + 'face-api.js'; s.async = true;
    s.onload = ready;
    s.onerror = () => { loading = null; reject(new Error('Could not load the face recognition module')); };
    document.head.appendChild(s);
  });
  return loading;
}

export type FaceFrame = { count: number; descriptor: number[] | null; ear: number | null; score: number; box: { x: number; y: number; w: number; h: number } | null };

/** Eye aspect ratio from the 68-point landmarks (open eyes ≈ 0.25-0.35, closed < 0.2). */
function eyeRatio(pts: { x: number; y: number }[]) {
  const d = (a: any, b: any) => Math.hypot(a.x - b.x, a.y - b.y);
  const one = (e: any[]) => (d(e[1], e[5]) + d(e[2], e[4])) / (2 * d(e[0], e[3]));
  return (one(pts.slice(36, 42)) + one(pts.slice(42, 48))) / 2;
}

/** Detects faces in the current video frame; describes the face only when exactly one is visible. */
export async function analyse(fa: any, video: HTMLVideoElement): Promise<FaceFrame> {
  const opts = new fa.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
  const all = await fa.detectAllFaces(video, opts).withFaceLandmarks().withFaceDescriptors();
  if (all.length !== 1) return { count: all.length, descriptor: null, ear: null, score: 0, box: null };
  const r = all[0];
  const b = r.detection.box;
  return { count: 1, descriptor: Array.from(r.descriptor as Float32Array).map(Number), ear: eyeRatio(r.landmarks.positions), score: r.detection.score, box: { x: b.x, y: b.y, w: b.width, h: b.height } };
}

export function meanDescriptor(list: number[][]): number[] {
  const out = new Array(128).fill(0);
  list.forEach((d) => { for (let i = 0; i < 128; i++) out[i] += d[i] / list.length; });
  return out;
}
