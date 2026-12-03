import { Injectable, signal } from '@angular/core';

const MIC_KEY = 'squawk.device.mic';
const CAM_KEY = 'squawk.device.cam';

export interface DeviceOption {
  id: string;
  label: string;
}

/** Lists audio/video inputs and remembers the user's preferred microphone and camera. */
@Injectable({ providedIn: 'root' })
export class DeviceSettings {
  /** Preferred device ids; '' means the browser default. */
  readonly micId = signal(localStorage.getItem(MIC_KEY) ?? '');
  readonly camId = signal(localStorage.getItem(CAM_KEY) ?? '');
  readonly mics = signal<DeviceOption[]>([]);
  readonly cams = signal<DeviceOption[]>([]);
  /** Browsers hide device names until the site has been granted mic/camera access once. */
  readonly labelsHidden = signal(false);

  constructor() {
    navigator.mediaDevices?.addEventListener('devicechange', () => void this.refresh());
  }

  async refresh(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const all = await navigator.mediaDevices.enumerateDevices();
    const pick = (kind: MediaDeviceKind, fallback: string) =>
      all
        .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map((d, i) => ({ id: d.deviceId, label: d.label || `${fallback} ${i + 1}` }));
    this.mics.set(pick('audioinput', 'Microphone'));
    this.cams.set(pick('videoinput', 'Camera'));
    this.labelsHidden.set(all.some((d) => (d.kind === 'audioinput' || d.kind === 'videoinput') && !d.label));
  }

  /** Prompts for access so device names can be shown, then re-lists. */
  async requestAccess(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true }).catch(() =>
      navigator.mediaDevices.getUserMedia({ audio: true }),
    );
    for (const t of stream.getTracks()) t.stop();
    await this.refresh();
  }

  setMic(id: string): void {
    this.micId.set(id);
    localStorage.setItem(MIC_KEY, id);
  }

  setCam(id: string): void {
    this.camId.set(id);
    localStorage.setItem(CAM_KEY, id);
  }
}
