import {
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  OnDestroy,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { environment } from '../../environments/environment';
import { SQUAWK_CONFIG } from '../config';
import { Backend, InvalidPasswordError, RoomInfo } from '../core/backend/backend';
import { deriveRoomKeyBytes, importRoomKey } from '../core/crypto';
import { ChatMessage, FileMeta, MAX_TEXT_LENGTH } from '../core/message';
import { forgetRoomKey, recallRoomKey, rememberRoomKey } from '../core/room-keys';
import { RoomSession } from '../core/room-session';
import { TAB_SESSION_ID } from '../core/session-id';
import { LocalStore } from '../core/store';

type Phase = 'loading' | 'password' | 'joining' | 'ready' | 'full' | 'missing' | 'error';

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

@Component({
  selector: 'sq-room',
  imports: [FormsModule, RouterLink],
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
          <div class="room-main">
            <header class="room-head">
              <a routerLink="/" class="btn btn-ghost" aria-label="Back to rooms">←</a>
              <h1>@if (room()?.isPrivate) { <span title="End-to-end encrypted">🔒</span> } {{ room()?.name }}</h1>
            </header>
            <ol class="messages" #scroller aria-live="polite">
              @if (s.messages().length === 0) {
                <li class="empty empty-small"><img src="squawk-mascot.png" alt="" /><p class="muted">No squawks yet. Say hello!</p></li>
              }
              @for (m of s.messages(); track m.id; let i = $index) {
                @let prev = s.messages()[i - 1];
                <li class="msg" [class.mine]="m.authorId === myId" [class.cont]="prev?.authorId === m.authorId">
                  @if (prev?.authorId !== m.authorId) {
                    <div class="msg-meta"><strong>{{ m.authorName }}</strong> <time>{{ time(m) }}</time></div>
                  }
                  @if (m.kind === 'text') {
                    <div class="bubble">{{ m.text }}</div>
                  } @else {
                    @let f = m.file!;
                    @let t = s.transfers()[f.fileId];
                    <div class="bubble file-card">
                      <span class="file-icon" aria-hidden="true">📎</span>
                      <div class="file-info">
                        <span class="file-name">{{ f.name }}</span>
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
                        {{ t?.status === 'done' ? 'Save' : t?.status === 'unavailable' ? 'Retry' : 'Download' }}
                      </button>
                    </div>
                  }
                </li>
              }
            </ol>
            <form class="composer" (ngSubmit)="send()">
              <label class="btn btn-ghost attach" title="Send a file">📎
                <input type="file" multiple (change)="onPick($event)" hidden />
              </label>
              <textarea name="text" [value]="text()" (input)="text.set($any($event.target).value)" rows="1"
                        placeholder="Squawk something…" [attr.maxlength]="maxText" (keydown.enter)="onEnter($event)"></textarea>
              <button class="btn btn-primary" type="submit" [disabled]="!text().trim()">Send</button>
            </form>
            @if (error()) { <p class="form-error composer-error" role="alert">{{ error() }}</p> }
          </div>
          <aside class="room-side">
            <h2>In the room <span class="muted">{{ s.peers().length }}/{{ room()?.maxPeers }}</span></h2>
            <ul class="people">
              @for (p of s.peers(); track p.sessionId) {
                <li><span [class]="'dot dot-' + p.state"></span>{{ p.name }}
                  <span class="muted small">{{ p.state === 'you' ? '(you)' : p.state === 'connected' ? '' : p.state }}</span></li>
              }
            </ul>
            <p class="hint">Messages and files travel directly between browsers. The last {{ historyLimit }} messages are kept by the people here.</p>
          </aside>
          @if (dragging()) { <div class="drop-overlay">Drop to share</div> }
        </section>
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
  protected readonly historyLimit = SQUAWK_CONFIG.historyLimit;
  protected readonly maxText = MAX_TEXT_LENGTH;
  protected readonly myId = this.backend.user()?.id;
  protected password = (history.state as { password?: string } | null)?.password ?? '';
  protected readonly text = signal('');
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly messageCount = computed(() => this.session()?.messages().length ?? 0);
  private destroyed = false;

  constructor() {
    history.replaceState({ ...history.state, password: undefined }, '');
    effect(() => {
      this.messageCount();
      const el = this.scroller()?.nativeElement;
      if (el) queueMicrotask(() => (el.scrollTop = el.scrollHeight));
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
    });
    this.session.set(session);
    this.backend.setLobbyLocation(room.id);
    await session.start();
    if (!this.destroyed) this.phase.set('ready');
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
