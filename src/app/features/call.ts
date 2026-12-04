import { Component, computed, inject, input, signal } from '@angular/core';
import { mediaErrorMessage } from '../core/media';
import { RoomSession } from '../core/room-session';
import { ParticipantVolumes } from '../core/volumes';
import { SrcObject } from '../shared/src-object';

export { SrcObject };

const ICONS = {
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  micOff: 'M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11.9 5M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18',
  cam: 'M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM16 10l5-3v10l-5-3',
  camOff: 'M3 7a2 2 0 0 1 2-2h1m4 0h4a2 2 0 0 1 2 2v4l5-3v10l-3-1.8M14 19H5a2 2 0 0 1-2-2V9M3 3l18 18',
  screen: 'M3 5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM8 21h8M12 17v4',
  leave: 'M4 15.5c4.5-4 11.5-4 16 0l-2 2.5-3-1.5v-2.5a10 10 0 0 0-6 0v2.5L6 18z',
  volume: 'M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  volumeOff: 'M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6',
} as const;
export type IconName = keyof typeof ICONS;

@Component({
  selector: 'sq-icon',
  template: `<svg viewBox="0 0 24 24" [attr.width]="size()" [attr.height]="size()" aria-hidden="true">
    <path [attr.d]="path()" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
  </svg>`,
  host: { style: 'display:inline-flex' },
})
export class Icon {
  readonly name = input.required<IconName>();
  readonly size = input(20);
  protected readonly path = computed(() => ICONS[this.name()]);
}

@Component({
  selector: 'sq-call-controls',
  imports: [Icon],
  template: `
    @let me = media().local();
    <div class="call-controls" role="toolbar" aria-label="Call controls">
      <button type="button" class="call-btn" [class.on]="me.voice && !me.muted" [class.off]="me.voice && me.muted"
              [attr.aria-pressed]="me.voice && !me.muted" [disabled]="busy()" (click)="toggleMic()"
              [title]="!me.voice ? 'Unmute (join voice chat)' : me.muted ? 'Unmute' : 'Mute'">
        <sq-icon [name]="me.voice && !me.muted ? 'mic' : 'micOff'" />
        <span class="call-btn-label">{{ !me.voice ? 'Unmute' : me.muted ? 'Unmute' : 'Mute' }}</span>
      </button>
      <button type="button" class="call-btn" [class.on]="me.cam" [attr.aria-pressed]="me.cam" [disabled]="busy()"
              (click)="run(media().toggleCamera(), 'camera')" [title]="me.cam ? 'Turn camera off' : 'Turn camera on'">
        <sq-icon [name]="me.cam ? 'cam' : 'camOff'" />
        <span class="call-btn-label">Video</span>
      </button>
      <button type="button" class="call-btn" [class.on]="me.screen" [attr.aria-pressed]="me.screen"
              [disabled]="busy() || !media().canShareScreen()" (click)="run(media().toggleScreen(), 'screen')"
              [title]="me.screen ? 'Stop sharing' : media().canShareScreen() ? 'Share your screen' : sharerName() + ' is sharing their screen'">
        <sq-icon name="screen" />
        <span class="call-btn-label">{{ me.screen ? 'Stop share' : 'Share' }}</span>
      </button>
      @if (me.voice) {
        <button type="button" class="call-btn call-leave" [disabled]="busy()" (click)="run(media().leaveVoice(), 'microphone')"
                title="Leave voice chat">
          <sq-icon name="leave" />
          <span class="call-btn-label">Leave</span>
        </button>
      }
    </div>
    @if (error() || media().notice()) {
      <p class="call-notice" role="status">{{ error() || media().notice() }}
        <button type="button" class="btn-icon-plain" aria-label="Dismiss" (click)="dismiss()">✕</button></p>
    }
  `,
})
export class CallControls {
  readonly session = input.required<RoomSession>();
  protected readonly media = computed(() => this.session().media);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly sharerName = computed(() => {
    const id = this.media().screenSharers()[0];
    return this.session().peers().find((p) => p.sessionId === id)?.name ?? 'Someone';
  });

  protected toggleMic() {
    const me = this.media().local();
    if (!me.voice) {
      void this.run(this.media().joinVoice(), 'microphone');
      return;
    }
    this.media().setMuted(!me.muted);
  }

  protected async run(action: Promise<void>, what: string) {
    this.busy.set(true);
    this.dismiss();
    try {
      await action;
    } catch (e) {
      this.error.set(mediaErrorMessage(e, what));
    } finally {
      this.busy.set(false);
    }
  }

  protected dismiss() {
    this.error.set('');
    this.media().notice.set('');
  }
}

interface Tile {
  id: string;
  userId: string;
  name: string;
  stream: MediaStream | null;
  self: boolean;
  voice: boolean;
  muted: boolean;
}

/** The current screen share, sized to fill whichever room area shows it. */
@Component({
  selector: 'sq-call-screen',
  imports: [SrcObject, Icon],
  host: { class: 'panel panel-screen' },
  template: `
    @if (screen(); as sc) {
      <div class="tile tile-screen">
        @if (sc.stream) {
          <video [sqSrcObject]="sc.stream" autoplay playsinline [muted]="true"></video>
        } @else {
          <span class="tile-wait">Connecting to {{ sc.name }}'s screen…</span>
        }
        <span class="tile-label"><sq-icon name="screen" [size]="14" /> {{ sc.self ? 'You are sharing your screen' : sc.name + "'s screen" }}</span>
      </div>
    }
  `,
})
export class CallScreen {
  readonly session = input.required<RoomSession>();
  readonly selfName = input('You');

  protected readonly screen = computed(() => {
    const media = this.session().media;
    const id = media.screenSharers()[0];
    if (!id) return null;
    if (media.local().screen && media.localScreen()) return { name: this.selfName(), stream: media.localScreen(), self: true };
    const peer = this.session().peers().find((p) => p.sessionId === id);
    return { name: peer?.name ?? 'Someone', stream: media.remoteStream(id, 'screen'), self: false };
  });
}

/** Camera tiles for everyone with video on. */
@Component({
  selector: 'sq-call-video',
  imports: [SrcObject, Icon],
  host: { class: 'panel panel-video' },
  template: `
    <div class="tiles" [attr.data-count]="tiles().length">
      @for (t of tiles(); track t.id) {
        <div class="tile">
          @if (t.stream) {
            <video [sqSrcObject]="t.stream" autoplay playsinline [muted]="true" [class.mirror]="t.self"></video>
          } @else {
            <span class="tile-avatar">{{ initial(t.name) }}</span>
          }
          <span class="tile-label">
            @if (t.voice) { <sq-icon [name]="t.muted ? 'micOff' : 'mic'" [size]="14" [class.muted]="t.muted" /> }
            {{ t.self ? t.name + ' (you)' : t.name }}
          </span>
          @if (!t.self && t.voice) {
            @let vol = volumes.get(t.userId);
            <div class="tile-volume">
              <button type="button" class="btn-icon-plain" [attr.aria-label]="(vol === 0 ? 'Unmute ' : 'Mute ') + t.name + ' for me'"
                      (click)="volumes.set(t.userId, vol === 0 ? 1 : 0)">
                <sq-icon [name]="vol === 0 ? 'volumeOff' : 'volume'" [size]="16" />
              </button>
              <input type="range" class="sq-range" min="0" max="100" step="5" [value]="vol * 100" [style.--v]="vol"
                     (input)="volumes.set(t.userId, +$any($event.target).value / 100)" [attr.aria-label]="'Volume for ' + t.name" />
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class CallVideo {
  readonly session = input.required<RoomSession>();
  protected readonly volumes = inject(ParticipantVolumes);
  readonly selfName = input('You');

  protected readonly tiles = computed<Tile[]>(() => {
    const media = this.session().media;
    const me = media.local();
    const remote = media.remote();
    const out: Tile[] = [];
    if (me.cam) out.push({ id: 'self', userId: '', name: this.selfName(), stream: media.localCam(), self: true, voice: me.voice, muted: me.muted });
    for (const p of this.session().peers()) {
      const s = remote[p.sessionId];
      if (!s?.cam) continue;
      out.push({ id: p.sessionId, userId: p.userId, name: p.name, stream: media.remoteStream(p.sessionId, 'cam'), self: false, voice: s.voice, muted: s.muted });
    }
    return out;
  });

  protected initial(name: string): string {
    return [...name.trim()][0]?.toUpperCase() ?? '?';
  }
}

/** Plays remote voices while we're in voice chat; always mounted so audio survives layout changes. */
@Component({
  selector: 'sq-call-audio',
  imports: [SrcObject],
  host: { style: 'display: none' },
  template: `
    @if (session().media.local().voice) {
      @for (a of voices(); track a.id) {
        <audio [sqSrcObject]="a.stream" [sqVolume]="a.volume" autoplay></audio>
      }
    }
  `,
})
export class CallAudio {
  readonly session = input.required<RoomSession>();
  private readonly volumes = inject(ParticipantVolumes);

  protected readonly voices = computed(() => {
    const media = this.session().media;
    const peers = this.session().peers();
    return Object.entries(media.remote())
      .filter(([, s]) => s.voice)
      .map(([id]) => {
        const userId = peers.find((p) => p.sessionId === id)?.userId ?? '';
        return { id, stream: media.remoteStream(id, 'mic'), volume: this.volumes.get(userId) };
      })
      .filter((v): v is { id: string; stream: MediaStream; volume: number } => !!v.stream);
  });
}
