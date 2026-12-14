import React, { useEffect, useRef, useState } from 'react';
import { Camera, RefreshCw } from 'lucide-react';
import { useApp } from '../lib/app';
import { analyse, cameraAvailable, loadFaceApi, meanDescriptor } from '../lib/face';
import { Btn } from './ui';

/**
 * Camera capture for face sign-in and enrolment, with a blink check: a descriptor is only accepted after the
 * eyes were seen open, closed and open again, which rejects a printed photo held in front of the camera.
 * mode 'login'  -> onDone(descriptor)   (mean of 3 open-eye frames)
 * mode 'enroll' -> onDone(samples)      (5 open-eye frames taken at least 400 ms apart)
 */
const OPEN = 0.24, CLOSED = 0.19, MIN_SCORE = 0.7, MIN_FACE_PX = 110, TIMEOUT_MS = 25000;

type Props = { mode: 'login' | 'enroll'; onDone: (result: any) => void; busy?: boolean };

export default function FaceCapture({ mode, onDone, busy }: Props) {
  const { L } = useApp();
  const video = useRef<HTMLVideoElement>(null);
  const [msg, setMsg] = useState(L('Loading face recognition…', '正在加载人脸识别…'));
  const [err, setErr] = useState('');
  const [progress, setProgress] = useState(0);
  const [box, setBox] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  const [run, setRun] = useState(0); // increments to retry
  const stopRef = useRef(false);

  useEffect(() => {
    stopRef.current = false; setErr(''); setProgress(0); setBox(null);
    let stream: MediaStream | null = null;
    const why = cameraAvailable();
    if (why) {
      setErr(why === 'insecure'
        ? L('The camera is only available on this computer (http://127.0.0.1) or over HTTPS. Use password sign-in here.', '摄像头仅可在本机 (http://127.0.0.1) 或 HTTPS 下使用。此处请使用密码登录。')
        : L('This browser cannot use a camera. Use password sign-in.', '此浏览器无法使用摄像头，请使用密码登录。'));
      return;
    }
    (async () => {
      let fa: any;
      try { fa = await loadFaceApi(); } catch (e) { setErr(L('The face recognition module could not be loaded.', '人脸识别模块加载失败。')); return; }
      if (stopRef.current) return;
      setMsg(L('Starting camera…', '正在启动摄像头…'));
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false }); }
      catch (e) { setErr((e as any) && (e as any).name === 'NotAllowedError' ? L('Camera access was denied. Allow the camera, then press Retry.', '摄像头权限被拒绝。请允许使用摄像头后点击重试。') : L('No camera found or the camera is in use by another program.', '未找到摄像头，或摄像头正被其他程序占用。')); return; }
      if (stopRef.current || !video.current) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.current.srcObject = stream;
      await video.current.play().catch(() => {});

      const t0 = Date.now();
      let seenOpen = false, seenClosed = false, blinked = false;
      const samples: number[][] = []; let lastSample = 0;
      const need = mode === 'login' ? 3 : 5;
      while (!stopRef.current) {
        if (Date.now() - t0 > TIMEOUT_MS) { setErr(L('No face could be confirmed in time.', '未能在规定时间内确认人脸。')); break; }
        const v = video.current;
        if (!v || v.readyState < 2) { await new Promise((r) => setTimeout(r, 100)); continue; }
        let f;
        try { f = await analyse(fa, v); } catch (e) { await new Promise((r) => setTimeout(r, 200)); continue; }
        if (stopRef.current) break;
        const vw = v.videoWidth || 640, vh = v.videoHeight || 480, cw = v.clientWidth || vw, ch = v.clientHeight || vh;
        if (f.box) { const s = cw / vw; setBox({ l: cw - (f.box.x + f.box.w) * s, t: f.box.y * (ch / vh), w: f.box.w * s, h: f.box.h * (ch / vh) }); } else setBox(null); // mirrored like the video
        if (f.count === 0) { setMsg(L('Look at the camera', '请正视摄像头')); continue; }
        if (f.count > 1) { setMsg(L('Only one face may be in view', '画面中只能有一张人脸')); continue; }
        if (!f.box || f.box.w < MIN_FACE_PX) { setMsg(L('Move a little closer', '请靠近一些')); continue; }
        if (f.score < MIN_SCORE) { setMsg(L('Face the camera in good light', '请在光线充足处正对摄像头')); continue; }
        const ear = f.ear || 0;
        if (ear > OPEN) { if (seenClosed) blinked = true; seenOpen = true; }
        else if (ear < CLOSED && seenOpen) seenClosed = true;
        if (ear > OPEN && f.descriptor && Date.now() - lastSample >= (mode === 'enroll' ? 400 : 0)) { samples.push(f.descriptor); lastSample = Date.now(); if (samples.length > 8) samples.shift(); }
        const have = Math.min(samples.length, need);
        setProgress((blinked ? 0.5 : 0) + 0.5 * have / need);
        if (!blinked) { setMsg(L('Blink once', '请眨一下眼')); continue; }
        if (samples.length < need) { setMsg(L('Hold still…', '请保持不动…')); continue; }
        setMsg(L('Face captured', '已采集人脸')); setProgress(1);
        stopRef.current = true;
        onDone(mode === 'login' ? meanDescriptor(samples.slice(-3)) : samples.slice(-need));
        break;
      }
    })();
    return () => { stopRef.current = true; if (stream) stream.getTracks().forEach((t) => t.stop()); };
  }, [run]);

  return (
    <div className="face-cap">
      <div className="face-view">
        <video ref={video} muted playsInline />
        {box && !err && <div className="face-box" style={{ left: box.l, top: box.t, width: box.w, height: box.h }} />}
        {!err && <div className="face-msg">{busy ? L('Checking…', '正在验证…') : msg}</div>}
        {err && <div className="face-err"><Camera size={22} /><span>{err}</span></div>}
      </div>
      <div className="bar-track" style={{ marginTop: 8 }}><div className="bar-fill" style={{ width: Math.round(progress * 100) + '%' }} /></div>
      {(err || progress >= 1) && !busy && <Btn size="sm" icon={<RefreshCw size={14} />} onClick={() => setRun((n) => n + 1)} style={{ marginTop: 8 }}>{L('Retry', '重试')}</Btn>}
      <p className="muted" style={{ fontSize: 11.5, margin: '8px 0 0' }}>{L('Processed on this computer. Only a numeric face template is sent to the server; no image is stored.', '在本机处理。仅向服务器发送数值化人脸模板，不保存图像。')}</p>
    </div>
  );
}
