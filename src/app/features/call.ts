import { Component, computed, Directive, effect, ElementRef, inject, input, signal } from '@angular/core';
import { mediaErrorMessage } from '../core/media';
import { RoomSession } from '../core/room-session';

/** Binds a MediaStream to a <video>/<audio> element (Angular can't bind srcObject directly). */
@Directive({ selector: 'video[sqSrcObject], audio[sqSrcObject]' })
export class SrcObject {
  readonly sqSrcObject = input<MediaStream | null>(null);
  private readonly el = inject<ElementRef<HTMLMediaElement>>(ElementRef).nativeElement;

  constructor() {
    effect(() => {
      const stream = this.sqSrcObject();
      if (this.el.srcObject !== stream) this.el.srcObject = stream;
      if (stream) void this.el.play().catch(() => undefined);
    });
  }
}

const ICONS = {
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  micOff: 'M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11.9 5M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18',
  cam: 'M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM16 10l5-3v10l-5-3',
  camOff: 'M3 7a2 2 0 0 1 2-2h1m4 0h4a2 2 0 0 1 2 2v4l5-3v10l-3-1.8M14 19H5a2 2 0 0 1-2-2V9M3 3l18 18',
  screen: 'M3 5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM8 21h8M12 17v4',
  leave: 'M4 15.5c4.5-4 11.5-4 16 0l-2 2.5-3-1.5v-2.5a10 10 0 0 0-6 0v2.5L6 18z',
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
  name: string;
  stream: MediaStream | null;
  self: boolean;
  voice: boolean;
  muted: boolean;
}

@Component({
  selector: 'sq-call-stage',
  imports: [SrcObject, Icon],
  // Let the stage size itself against the room column rather than this wrapper element.
  host: { style: 'display: contents' },
  template: `
    @if (screen() || tiles().length) {
      <section class="stage" [class.with-screen]="!!screen()" aria-label="Video">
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
        <div class="tiles">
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
            </div>
          }
        </div>
      </section>
    }
    @if (media().local().voice) {
      @for (a of voices(); track a.id) {
        <audio [sqSrcObject]="a.stream" autoplay></audio>
      }
    }
  `,
})
export class CallStage {
  readonly session = input.required<RoomSession>();
  readonly selfName = input('You');
  protected readonly media = computed(() => this.session().media);

  protected readonly tiles = computed<Tile[]>(() => {
    const media = this.media();
    const me = media.local();
    const remote = media.remote();
    const out: Tile[] = [];
    if (me.cam) out.push({ id: 'self', name: this.selfName(), stream: media.localCam(), self: true, voice: me.voice, muted: me.muted });
    for (const p of this.session().peers()) {
      const s = remote[p.sessionId];
      if (!s?.cam) continue;
      out.push({ id: p.sessionId, name: p.name, stream: media.remoteStream(p.sessionId, 'cam'), self: false, voice: s.voice, muted: s.muted });
    }
    return out;
  });

  protected readonly screen = computed(() => {
    const media = this.media();
    const id = media.screenSharers()[0];
    if (!id) return null;
    if (media.local().screen && media.localScreen()) return { name: this.selfName(), stream: media.localScreen(), self: true };
    const peer = this.session().peers().find((p) => p.sessionId === id);
    return { name: peer?.name ?? 'Someone', stream: media.remoteStream(id, 'screen'), self: false };
  });

  /** Remote microphones to play while we're in the voice chat. */
  protected readonly voices = computed(() => {
    const media = this.media();
    return Object.entries(media.remote())
      .filter(([, s]) => s.voice)
      .map(([id]) => ({ id, stream: media.remoteStream(id, 'mic') }))
      .filter((v): v is { id: string; stream: MediaStream } => !!v.stream);
  });

  protected initial(name: string): string {
    return [...name.trim()][0]?.toUpperCase() ?? '?';
  }
}
