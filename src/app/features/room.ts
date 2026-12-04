import {
  Component,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  Injector,
  input,
  OnDestroy,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { environment } from '../../environments/environment';
import { SQUAWK_CONFIG } from '../config';
import { Backend, InvalidPasswordError, RoomInfo } from '../core/backend/backend';
import { deriveRoomKeyBytes, importRoomKey } from '../core/crypto';
import { ChatMessage, FileMeta, MAX_TEXT_LENGTH, mediaKind } from '../core/message';
import { forgetRoomKey, recallRoomKey, rememberRoomKey } from '../core/room-keys';
import { RoomSession } from '../core/room-session';
import { TAB_SESSION_ID } from '../core/session-id';
import { LocalStore } from '../core/store';
import { Sounds } from '../core/sounds';
import { ParticipantVolumes } from '../core/volumes';
import { DeviceSettings } from '../core/devices';
import { CallAudio, CallControls, CallScreen, CallVideo, Icon } from './call';
import { PANEL_NAMES, Panel, roomLayout } from '../core/layout';

type Phase = 'loading' | 'password' | 'joining' | 'ready' | 'full' | 'missing' | 'error';

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

@Component({
  selector: 'sq-room',
  host: { class: 'route-fill' },
  imports: [FormsModule, RouterLink, NgTemplateOutlet, CallControls, CallScreen, CallVideo, CallAudio, Icon],
  template: `
    @switch (phase()) {
      @case ('loading') { <p class="center muted">Finding the room…</p> }
      @case ('joining') { <p class="center muted">Flapping over…</p> }
      @case ('missing') {
        <div class="empty"><img src="squawk-mascot.png" alt="" /><h2>That room has flown away</h2>
          <a class="btn btn-secondary" routerLink="/">Back to rooms</a></div>
      }
      @case ('full') {
        <div class="empty"><img src="squawk-mascot.png" alt="" /><h2>This perch is full</h2>
          <p class="muted">Rooms hold up to {{ room()?.maxPeers }} people. Try again soon.</p>
          <a class="btn btn-secondary" routerLink="/">Back to rooms</a></div>
      }
      @case ('error') {
        <div class="empty"><h2>Couldn't join</h2><p class="form-error">{{ error() }}</p>
          <a class="btn btn-secondary" routerLink="/">Back to rooms</a></div>
      }
      @case ('password') {
        <form class="card dialog dialog-inline" (ngSubmit)="submitPassword()">
          <h2>🔒 {{ room()?.name }}</h2>
          <p class="muted">This room is password protected and end-to-end encrypted.</p>
          <label>Password <input name="pw" type="password" [(ngModel)]="password" autofocus autocomplete="off" /></label>
          @if (error()) { <p class="form-error" role="alert">{{ error() }}</p> }
          <div class="dialog-actions">
            <a class="btn btn-ghost" routerLink="/">Cancel</a>
            <button class="btn btn-primary" type="submit">Enter</button>
          </div>
        </form>
      }
      @case ('ready') {
        @let s = session()!;
        <section class="room" (dragover)="$event.preventDefault(); dragging.set(true)"
                 (dragleave)="dragging.set(false)" (drop)="onDrop($event)">
          <header class="room-head">
            <a routerLink="/" class="btn btn-ghost" aria-label="Back to rooms">←</a>
            <h1>@if (room()?.isPrivate) { <span title="End-to-end encrypted">🔒</span> } {{ room()?.name }}</h1>
            <span class="spacer"></span>
            <sq-call-controls [session]="s" />
          </header>
          <div class="room-areas" [class.single]="!layout()[1]">
            @for (slot of slots; track slot; let i = $index) {
              @let panel = layout()[i];
              @if (panel) {
                <div [class]="'area area-' + slot" [class.area-max]="maximized() === slot" [attr.data-panel]="panel">
                  <div class="area-bar">
                    <span class="area-title">{{ panelNames[panel] }}</span>
                    <button type="button" class="area-toggle" (click)="toggleMax(slot)"
                            [title]="maximized() === slot ? 'Restore' : 'Fill the window'"
                            [attr.aria-label]="(maximized() === slot ? 'Restore ' : 'Expand ') + panelNames[panel]"
                            [attr.aria-pressed]="maximized() === slot">
                      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
                        [attr.d]="maximized() === slot ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'"/></svg>
                    </button>
                  </div>
                  @switch (panel) {
                    @case ('screen') { <sq-call-screen [session]="s" [selfName]="myName()" /> }
                    @case ('video') { <sq-call-video [session]="s" [selfName]="myName()" /> }
                    @case ('chat') { <ng-container [ngTemplateOutlet]="chatTpl" /> }
                    @case ('people') { <ng-container [ngTemplateOutlet]="peopleTpl" /> }
                  }
                </div>
              }
            }
          </div>
          <sq-call-audio [session]="s" />
          <ng-template #chatTpl>
          <div class="panel panel-chat">
            <ol class="messages" #scroller aria-live="polite">
              @if (s.messages().length === 0) {
                <li class="empty empty-small"><img src="squawk-mascot.png" alt="" /><p class="muted">No squawks yet. Say hello!</p></li>
              }
              @for (m of s.messages(); track m.id; let i = $index) {
                @let prev = s.messages()[i - 1];
                <li class="msg" [class.mine]="m.authorId === myId" [class.cont]="prev?.authorId === m.authorId">
                  @if (prev?.authorId !== m.authorId) {
                    <div class="msg-meta"><strong>{{ authorName(m) }}</strong> <time>{{ time(m) }}</time></div>
                  }
                  <div class="msg-row">
                  @if (m.kind === 'deleted') {
                    <div class="bubble bubble-deleted">This message was deleted</div>
                  } @else if (m.kind === 'text') {
                    <div class="bubble">{{ m.text }}</div>
                  } @else {
                    @let f = m.file!;
                    @let t = s.transfers()[f.fileId];
                    @let url = s.previews()[f.fileId];
                    @let kind = media(f.mime);
                    @if (url && kind) {
                      <figure class="bubble media-card">
                        @if (kind === 'image') {
                          <button type="button" class="media-open" (click)="lightbox.set({ url, name: f.name })"
                                  [attr.aria-label]="'View ' + f.name">
                            <img [src]="url" [alt]="f.name" (load)="onMediaLoad()" />
                          </button>
                        } @else {
                          <video [src]="url" controls playsinline preload="metadata" (loadedmetadata)="onMediaLoad()"></video>
                        }
                        <figcaption>
                          <span class="file-name" [title]="f.name">{{ f.name }}</span>
                          <span class="muted">{{ size(f.size) }}</span>
                          <button type="button" class="btn btn-icon-plain" title="Save" aria-label="Save file" (click)="download(f)">
                            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                          </button>
                        </figcaption>
                      </figure>
                    } @else {
                      <div class="bubble file-card">
                        <span class="file-icon" aria-hidden="true">
                          <svg viewBox="0 0 24 24" width="22" height="22"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
                        </span>
                        <div class="file-info">
                          <span class="file-name" [title]="f.name">{{ f.name }}</span>
                          <span class="muted">{{ size(f.size) }}
                            @switch (t?.status) {
                              @case ('downloading') { · {{ pct(t!.received, t!.size) }}% }
                              @case ('unavailable') { · no one online has this file }
                            }
                          </span>
                          @if (t?.status === 'downloading') {
                            <progress [value]="t!.received" [max]="t!.size"></progress>
                          }
                        </div>
                        <button class="btn btn-secondary" [disabled]="t?.status === 'downloading'" (click)="download(f)">
                          {{ t?.status === 'done' ? 'Save' : t?.status === 'unavailable' ? 'Retry' : kind ? 'Load' : 'Download' }}
                        </button>
                      </div>
                    }
                  }
                  @if (m.authorId === myId && m.kind !== 'deleted') {
                    @if (confirmDelete() === m.id) {
                      <span class="msg-confirm" role="group" aria-label="Confirm delete">
                        <button type="button" class="btn btn-danger btn-small" (click)="deleteMessage(m.id)">Delete</button>
                        <button type="button" class="btn btn-ghost btn-small" (click)="confirmDelete.set(null)">Cancel</button>
                      </span>
                    } @else {
                      <button type="button" class="msg-action" title="Delete message" aria-label="Delete message"
                              (click)="confirmDelete.set(m.id)">
                        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                      </button>
                    }
                  }
                  </div>
                </li>
              }
            </ol>
            <form class="composer" (ngSubmit)="send()">
              <label class="attach" title="Share a file, image or video">
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>
                <span class="sr-only">Share a file</span>
                <input type="file" multiple (change)="onPick($event)" hidden />
              </label>
              <textarea #composerInput name="text" [value]="text()" (input)="onType($event)" rows="1"
                        placeholder="Squawk something…" [attr.maxlength]="maxText" (keydown.enter)="onEnter($event)"></textarea>
              <button class="btn btn-primary send" type="submit" [disabled]="!text().trim()">Send</button>
            </form>
            @if (error()) { <p class="form-error composer-error" role="alert">{{ error() }}</p> }
          </div>
          </ng-template>
          <ng-template #peopleTpl>
          <aside class="panel panel-people">
            <h2>People <span class="muted">{{ s.peers().length }}/{{ room()?.maxPeers }}</span></h2>
            <ul class="people">
              @for (p of s.peers(); track p.sessionId) {
                @let ms = p.state === 'you' ? s.media.local() : s.media.remote()[p.sessionId];
                <li><span [class]="'dot dot-' + p.state"></span><span class="person-name">{{ p.name }}</span>
                  <span class="muted small">{{ p.state === 'you' ? '(you)' : p.state === 'connected' ? '' : p.state }}</span>
                  <span class="person-media">
                    @if (ms?.screen) { <sq-icon name="screen" [size]="16" title="Sharing their screen" class="media-on" /> }
                    @if (ms?.cam) { <sq-icon name="cam" [size]="16" title="Camera on" class="media-on" /> }
                    @if (ms?.voice) {
                      <sq-icon [name]="ms!.muted ? 'micOff' : 'mic'" [size]="16" [class]="ms!.muted ? 'media-muted' : 'media-on'"
                               [title]="ms!.muted ? 'In voice, muted' : 'In voice, unmuted'" />
                    }
                  </span>
                </li>
                @if (p.state !== 'you' && ms?.voice) {
                  @let vol = volumes.get(p.userId);
                  <li class="person-volume">
                    <button type="button" class="btn-icon-plain" [title]="vol === 0 ? 'Unmute for me' : 'Mute for me'"
                            [attr.aria-label]="(vol === 0 ? 'Unmute ' : 'Mute ') + p.name + ' for me'"
                            (click)="volumes.set(p.userId, vol === 0 ? 1 : 0)">
                      <sq-icon [name]="vol === 0 ? 'volumeOff' : 'volume'" [size]="16" />
                    </button>
                    <input type="range" class="sq-range" min="0" max="100" step="5" [value]="vol * 100" [style.--v]="vol"
                           (input)="volumes.set(p.userId, +$any($event.target).value / 100)"
                           [attr.aria-label]="'Volume for ' + p.name" />
                    <span class="muted small">{{ round(vol * 100) }}%</span>
                  </li>
                }
              }
            </ul>
            <p class="hint">Messages and files travel directly between browsers. The last {{ historyLimit }} messages are kept by the people here.</p>
            <button type="button" class="btn btn-ghost btn-small sound-toggle" [attr.aria-pressed]="sounds.enabled()" (click)="sounds.toggle()"
                    [title]="sounds.enabled() ? 'Turn off join/leave sounds' : 'Turn on join/leave sounds'">
              {{ sounds.enabled() ? '🔔 Join/leave sounds on' : '🔕 Join/leave sounds off' }}
            </button>
          </aside>
          </ng-template>
          @if (dragging()) { <div class="drop-overlay">Drop to share</div> }
        </section>
        @if (lightbox(); as lb) {
          <div class="lightbox" role="dialog" aria-modal="true" [attr.aria-label]="lb.name" (click)="lightbox.set(null)">
            <img [src]="lb.url" [alt]="lb.name" />
            <span class="lightbox-name">{{ lb.name }}</span>
          </div>
        }
      }
    }
  `,
})
export class RoomPage implements OnDestroy {
  readonly id = input.required<string>();
  private readonly backend = inject(Backend);
  private readonly store = inject(LocalStore);
  private readonly injector = inject(Injector);
  protected readonly phase = signal<Phase>('loading');
  protected readonly room = signal<RoomInfo | null>(null);
  protected readonly session = signal<RoomSession | null>(null);
  protected readonly error = signal('');
  protected readonly dragging = signal(false);
  protected readonly lightbox = signal<{ url: string; name: string } | null>(null);
  protected readonly slots = ['left', 'right'] as const;
  protected readonly panelNames = PANEL_NAMES;
  /** Which area (if any) has been expanded to fill the window. */
  protected readonly maximized = signal<'left' | 'right' | null>(null);
  /** [left, right] panels, chosen by priority from what currently has content. */
  protected readonly layout = computed<Panel[]>(() => {
    const media = this.session()?.media;
    const available: Panel[] = ['chat', 'people'];
    if (media?.screenSharers().length) available.push('screen');
    if (media?.hasCamera()) available.push('video');
    return roomLayout(available);
  });
  protected readonly confirmDelete = signal<string | null>(null);
  protected readonly sounds = inject(Sounds);
  protected readonly volumes = inject(ParticipantVolumes);
  protected readonly round = Math.round;
  private readonly devices = inject(DeviceSettings);
  protected readonly media = mediaKind;
  protected readonly historyLimit = SQUAWK_CONFIG.historyLimit;
  protected readonly maxText = MAX_TEXT_LENGTH;
  protected readonly myId = this.backend.user()?.id;
  protected readonly myName = computed(() => this.backend.user()?.name ?? 'You');
  protected password = (history.state as { password?: string } | null)?.password ?? '';
  protected readonly text = signal('');
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly composerInput = viewChild<ElementRef<HTMLTextAreaElement>>('composerInput');
  private readonly messageCount = computed(() => this.session()?.messages().length ?? 0);
  private destroyed = false;
  /** Sessions present last time we looked; null until the initial roster has settled. */
  private knownPeers: Set<string> | null = null;
  private soundsArmed = false;

  constructor() {
    history.replaceState({ ...history.state, password: undefined }, '');
    effect(() => {
      this.messageCount();
      const el = this.scroller()?.nativeElement;
      if (el) queueMicrotask(() => (el.scrollTop = el.scrollHeight));
    });
    // Chirp when someone joins or leaves, but not for everyone already here when we arrive.
    effect(() => {
      const s = this.session();
      if (!s || this.phase() !== 'ready') return;
      const now = new Set(s.peers().filter((p) => p.state !== 'you').map((p) => p.sessionId));
      if (this.soundsArmed && this.knownPeers) {
        const joined = [...now].some((id) => !this.knownPeers!.has(id));
        const left = [...this.knownPeers].some((id) => !now.has(id));
        if (joined) this.sounds.play('join');
        else if (left) this.sounds.play('leave');
      }
      this.knownPeers = now;
    });
    queueMicrotask(() => void this.init());
  }

  private async init() {
    try {
      const room = (await this.backend.listRooms()).find((r) => r.id === this.id());
      if (!room) return this.phase.set('missing');
      this.room.set(room);
      const others = this.backend.lobby().filter((m) => m.roomId === room.id && m.sessionId !== TAB_SESSION_ID);
      if (others.length >= room.maxPeers) return this.phase.set('full');

      if (!room.isPrivate) {
        await this.backend.joinRoom(room.id, null);
        return this.enter(room, null);
      }
      const key = await recallRoomKey(room.id);
      if (key) return this.enter(room, key);
      if (this.password) return this.submitPassword();
      this.phase.set('password');
    } catch (e) {
      this.fail(e);
    }
  }

  protected async submitPassword() {
    const room = this.room();
    if (!room || !this.password) return;
    this.error.set('');
    this.phase.set('joining');
    try {
      await this.backend.joinRoom(room.id, this.password);
      const raw = await deriveRoomKeyBytes(this.password, room.kdfSalt!);
      rememberRoomKey(room.id, raw);
      this.password = '';
      await this.enter(room, await importRoomKey(raw));
    } catch (e) {
      if (e instanceof InvalidPasswordError) {
        forgetRoomKey(room.id);
        this.error.set('That password is not right.');
        this.phase.set('password');
      } else {
        this.fail(e);
      }
    }
  }

  private async enter(room: RoomInfo, key: CryptoKey | null) {
    this.phase.set('joining');
    const user = this.backend.user();
    if (!user || this.destroyed) return;
    const session = new RoomSession({
      backend: this.backend,
      store: this.store,
      room,
      user,
      key,
      iceServers: environment.iceServers,
      injector: this.injector,
      devices: this.devices,
    });
    this.session.set(session);
    this.backend.setLobbyLocation(room.id);
    await session.start();
    if (!this.destroyed) this.phase.set('ready');
    // Presence arrives in a burst right after joining; only start chirping once it has settled.
    setTimeout(() => (this.soundsArmed = true), SQUAWK_CONFIG.joinSoundGraceMs);
  }

  private fail(e: unknown) {
    this.error.set(e instanceof Error ? e.message : 'Something went wrong');
    this.phase.set('error');
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.backend.setLobbyLocation(null);
    void this.session()?.stop();
  }

  protected time(m: ChatMessage): string {
    return new Date(m.ts.p).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  protected deleteMessage(id: string) {
    this.confirmDelete.set(null);
    this.session()?.deleteMessage(id);
  }

  /** Shows an author's current name when they're online, otherwise the name they sent with. */
  protected authorName(m: ChatMessage): string {
    if (m.authorId === this.myId) return this.backend.user()?.name ?? m.authorName;
    return this.session()?.peers().find((p) => p.userId === m.authorId)?.name ?? m.authorName;
  }

  /** Media changes the list height after render; stay pinned to the bottom if we were near it. */
  protected onMediaLoad() {
    const el = this.scroller()?.nativeElement;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 600) el.scrollTop = el.scrollHeight;
  }

  @HostListener('document:keydown.escape')
  protected closeLightbox() {
    if (this.lightbox()) this.lightbox.set(null);
    else this.maximized.set(null);
  }

  protected toggleMax(slot: 'left' | 'right') {
    this.maximized.update((cur) => (cur === slot ? null : slot));
  }

  protected size = formatBytes;

  protected pct(received: number, total: number): number {
    return total ? Math.floor((received / total) * 100) : 100;
  }

  protected onEnter(e: Event) {
    const ke = e as KeyboardEvent;
    if (ke.shiftKey) return;
    ke.preventDefault();
    this.send();
  }

  protected send() {
    const text = this.text().trim();
    if (!text) return;
    this.session()?.sendText(text.slice(0, MAX_TEXT_LENGTH));
    this.text.set('');
    const el = this.composerInput()?.nativeElement;
    if (el) {
      // The [value] binding updates on the next render; clear now so the size resets immediately.
      el.value = '';
      this.autosize(el);
    }
  }

  protected onType(e: Event) {
    const el = e.target as HTMLTextAreaElement;
    this.text.set(el.value);
    this.autosize(el);
  }

  /** Grows the composer with its content up to the CSS max-height, after which it scrolls. */
  private autosize(el: HTMLTextAreaElement) {
    el.style.height = 'auto';
    const max = parseFloat(getComputedStyle(el).maxHeight) || Infinity;
    const next = Math.min(el.scrollHeight + 2, max);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight + 2 > max ? 'auto' : 'hidden';
  }

  protected onPick(e: Event) {
    const input = e.target as HTMLInputElement;
    void this.share([...(input.files ?? [])]);
    input.value = '';
  }

  protected onDrop(e: DragEvent) {
    e.preventDefault();
    this.dragging.set(false);
    void this.share([...(e.dataTransfer?.files ?? [])]);
  }

  private async share(files: File[]) {
    this.error.set('');
    for (const f of files) {
      try {
        await this.session()?.sendFile(f);
      } catch (e) {
        this.error.set(e instanceof Error ? e.message : 'Could not share file');
      }
    }
  }

  protected async download(meta: FileMeta) {
    const blob = await this.session()?.fetchFile(meta);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = meta.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
