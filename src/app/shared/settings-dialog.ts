import { Component, DestroyRef, inject, output, signal } from '@angular/core';
import { SQUAWK_CONFIG } from '../config';
import { Backend, MAX_DISPLAY_NAME } from '../core/backend/backend';
import { DeviceSettings } from '../core/devices';
import { buildMicConstraints, mediaErrorMessage, supportsVoiceIsolation } from '../core/media';
import { SrcObject } from './src-object';

/** Profile and audio/video device settings. */
@Component({
  selector: 'sq-settings',
  imports: [SrcObject],
  template: `
    <div class="dialog-backdrop" (click)="close()">
      <div class="card dialog settings" role="dialog" aria-modal="true" aria-labelledby="settings-title" (click)="$event.stopPropagation()">
        <h2 id="settings-title">Settings</h2>

        <form class="settings-section" (submit)="$event.preventDefault(); saveName()">
          <h3>Profile</h3>
          <label>Display name
            <span class="settings-inline">
              <input name="displayName" [value]="draft()" (input)="draft.set($any($event.target).value)"
                     [attr.maxlength]="maxName" autocomplete="nickname" />
              <button type="submit" class="btn btn-secondary" [disabled]="busy() || !draft().trim() || draft().trim() === backend.user()?.name">Save</button>
            </span>
          </label>
          <p class="hint">This is the name other people see. It updates for everyone online straight away.</p>
          @if (nameStatus()) { <p class="form-info" role="status">{{ nameStatus() }}</p> }
          <div class="settings-account">
            <span class="muted small">Signed in as {{ backend.user()?.email }}</span>
            <button type="button" class="btn btn-danger btn-small" (click)="stopTests(); signOut.emit()">Sign out</button>
          </div>
        </form>

        <section class="settings-section">
          <h3>Microphone</h3>
          @if (devices.labelsHidden()) {
            <p class="hint">Your browser hides device names until Squawk is allowed to use them.
              <button type="button" class="link-btn" (click)="allow()">Allow access</button></p>
          }
          <span class="settings-inline">
            <select (change)="pickMic($any($event.target).value)" aria-label="Microphone">
              <option value="" [selected]="!devices.micId()">System default</option>
              @for (d of devices.mics(); track d.id) { <option [value]="d.id" [selected]="d.id === devices.micId()">{{ d.label }}</option> }
            </select>
            <button type="button" class="btn btn-secondary" (click)="toggleMicTest()">{{ micTest() ? 'Stop test' : 'Test' }}</button>
          </span>
          @if (micTest()) {
            <div class="meter" role="meter" aria-label="Microphone level" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="level()">
              <span [style.width.%]="level()"></span>
            </div>
            <p class="hint">Speak and watch the bar move.</p>
          }
          <p class="hint">
            @if (!voiceIsolation) {
              Background noise is reduced by your browser's standard noise suppression.
            } @else if (isolationActive() === true) {
              ✨ Voice isolation is active. Your browser filters out background noise and other voices.
            } @else if (isolationActive() === false) {
              Voice isolation was requested, but this microphone isn't using it, so standard noise suppression applies.
            } @else {
              ✨ Voice isolation is used when your device supports it. Press Test to check this microphone.
            }
          </p>
        </section>

        <section class="settings-section">
          <h3>Camera</h3>
          <span class="settings-inline">
            <select (change)="pickCam($any($event.target).value)" aria-label="Camera">
              <option value="" [selected]="!devices.camId()">System default</option>
              @for (d of devices.cams(); track d.id) { <option [value]="d.id" [selected]="d.id === devices.camId()">{{ d.label }}</option> }
            </select>
            <button type="button" class="btn btn-secondary" (click)="toggleCamTest()">{{ camPreview() ? 'Stop preview' : 'Preview' }}</button>
          </span>
          @if (camPreview(); as stream) {
            <video class="settings-preview" [sqSrcObject]="stream" autoplay playsinline [muted]="true"></video>
          }
          <p class="hint">Changes apply straight away, including to a call you're already in.</p>
        </section>

        @if (error()) { <p class="form-error" role="alert">{{ error() }}</p> }
        <div class="dialog-actions">
          <button type="button" class="btn btn-primary" (click)="close()">Done</button>
        </div>
      </div>
    </div>
  `,
  host: { '(document:keydown.escape)': 'close()' },
})
export class SettingsDialog {
  readonly closed = output<void>();
  readonly signOut = output<void>();
  protected readonly backend = inject(Backend);
  protected readonly devices = inject(DeviceSettings);
  protected readonly maxName = MAX_DISPLAY_NAME;
  protected readonly draft = signal(this.backend.user()?.name ?? '');
  protected readonly busy = signal(false);
  protected readonly nameStatus = signal('');
  protected readonly error = signal('');
  protected readonly micTest = signal<MediaStream | null>(null);
  protected readonly camPreview = signal<MediaStream | null>(null);
  protected readonly level = signal(0);
  protected readonly voiceIsolation = supportsVoiceIsolation();
  /** What the browser actually applied to the test mic (null until tested). */
  protected readonly isolationActive = signal<boolean | null>(null);
  private audioCtx: AudioContext | null = null;
  private meterFrame = 0;

  constructor() {
    void this.devices.refresh();
    inject(DestroyRef).onDestroy(() => this.stopTests());
  }

  protected close() {
    this.stopTests();
    this.closed.emit();
  }

  protected async saveName() {
    this.busy.set(true);
    this.error.set('');
    this.nameStatus.set('');
    try {
      await this.backend.updateDisplayName(this.draft());
      this.draft.set(this.backend.user()?.name ?? this.draft());
      this.nameStatus.set('Saved.');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not update your name');
    } finally {
      this.busy.set(false);
    }
  }

  protected async allow() {
    this.error.set('');
    try {
      await this.devices.requestAccess();
    } catch (e) {
      this.error.set(mediaErrorMessage(e, 'microphone and camera'));
    }
  }

  protected pickMic(id: string) {
    this.devices.setMic(id);
    if (this.micTest()) void this.startMicTest();
  }

  protected pickCam(id: string) {
    this.devices.setCam(id);
    if (this.camPreview()) void this.startCamPreview();
  }

  protected toggleMicTest() {
    if (this.micTest()) this.stopMicTest();
    else void this.startMicTest();
  }

  protected toggleCamTest() {
    if (this.camPreview()) this.stopCamPreview();
    else void this.startCamPreview();
  }

  private async startMicTest() {
    this.stopMicTest();
    this.error.set('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: buildMicConstraints(this.devices.micId()) });
      this.micTest.set(stream);
      const applied = (stream.getAudioTracks()[0]?.getSettings() as { voiceIsolation?: boolean } | undefined)?.voiceIsolation;
      this.isolationActive.set(this.voiceIsolation ? !!applied : null);
      void this.devices.refresh();
      this.audioCtx ??= new AudioContext();
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 512;
      this.audioCtx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      const tick = () => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        // Scale RMS up so normal speech fills most of the bar.
        this.level.set(Math.min(100, Math.round(Math.sqrt(sum / buf.length) * 400)));
        this.meterFrame = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) {
      this.error.set(mediaErrorMessage(e, 'microphone'));
    }
  }

  private stopMicTest() {
    cancelAnimationFrame(this.meterFrame);
    for (const t of this.micTest()?.getTracks() ?? []) t.stop();
    this.micTest.set(null);
    this.level.set(0);
  }

  private async startCamPreview() {
    this.stopCamPreview();
    this.error.set('');
    try {
      const id = this.devices.camId();
      const video = id ? { ...SQUAWK_CONFIG.media.camera, deviceId: { ideal: id } } : SQUAWK_CONFIG.media.camera;
      this.camPreview.set(await navigator.mediaDevices.getUserMedia({ video }));
      void this.devices.refresh();
    } catch (e) {
      this.error.set(mediaErrorMessage(e, 'camera'));
    }
  }

  private stopCamPreview() {
    for (const t of this.camPreview()?.getTracks() ?? []) t.stop();
    this.camPreview.set(null);
  }

  protected stopTests() {
    this.stopMicTest();
    this.stopCamPreview();
    void this.audioCtx?.close();
    this.audioCtx = null;
  }
}
