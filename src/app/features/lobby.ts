import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { SQUAWK_CONFIG } from '../config';
import { Backend, RoomInfo } from '../core/backend/backend';

@Component({
  selector: 'sq-lobby',
  host: { class: 'route-fill' },
  imports: [FormsModule],
  template: `
    <section class="lobby">
      <div class="lobby-head">
        <div>
          <h1>Rooms</h1>
          <p class="muted">{{ onlineCount() }} {{ onlineCount() === 1 ? 'person' : 'people' }} online</p>
        </div>
        <button class="btn btn-primary" (click)="openCreate()">+ New room</button>
      </div>

      @if (error()) { <p class="form-error" role="alert">{{ error() }}</p> }

      @if (rooms().length === 0 && !loading()) {
        <div class="empty">
          <img src="squawk-mascot.png" alt="" />
          <h2>It's quiet in here</h2>
          <p class="muted">Create the first room and get everyone squawking.</p>
        </div>
      }

      <ul class="room-grid">
        @for (room of rooms(); track room.id) {
          <li class="card room-card">
            <div class="room-card-top">
              <h3>
                @if (room.isPrivate) { <span class="lock" title="Password protected" aria-label="Password protected">🔒</span> }
                {{ room.name }}
              </h3>
              @if (room.ownerId === backend.user()?.id) {
                <button class="btn btn-icon" title="Delete room" aria-label="Delete room" (click)="remove(room)">✕</button>
              }
            </div>
            <div class="room-card-meta">
              <span class="occupancy" [class.full]="occupancy(room.id) >= room.maxPeers">
                <span class="dot" [class.live]="occupancy(room.id) > 0"></span>
                {{ occupancy(room.id) }}/{{ room.maxPeers }} here
              </span>
              <button class="btn btn-secondary" [disabled]="occupancy(room.id) >= room.maxPeers" (click)="join(room)">
                {{ occupancy(room.id) >= room.maxPeers ? 'Full' : 'Join' }}
              </button>
            </div>
          </li>
        }
      </ul>
    </section>

    @if (creating()) {
      <div class="dialog-backdrop" (click)="creating.set(false)">
        <form class="card dialog" (click)="$event.stopPropagation()" (ngSubmit)="create()">
          <h2>New room</h2>
          <label>Name <input name="name" [(ngModel)]="newName" required maxlength="60" autofocus /></label>
          <label class="check"><input type="checkbox" name="private" [(ngModel)]="newPrivate" /> Password protected</label>
          @if (newPrivate) {
            <label>Password
              <input name="password" type="password" [(ngModel)]="newPassword" minlength="4" autocomplete="new-password" />
            </label>
            <p class="hint">Messages and files in this room are end-to-end encrypted with a key derived from this password.</p>
          }
          <label>Max people
            <input name="max" type="number" [(ngModel)]="newMax" [min]="2" [max]="maxPeers" />
          </label>
          @if (createError()) { <p class="form-error">{{ createError() }}</p> }
          <div class="dialog-actions">
            <button type="button" class="btn btn-ghost" (click)="creating.set(false)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy()">Create</button>
          </div>
        </form>
      </div>
    }
  `,
})
export class LobbyPage {
  protected readonly backend = inject(Backend);
  private readonly router = inject(Router);
  protected readonly maxPeers = SQUAWK_CONFIG.maxPeers;
  protected readonly rooms = signal<RoomInfo[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal('');
  protected readonly creating = signal(false);
  protected readonly createError = signal('');
  protected readonly busy = signal(false);
  protected newName = '';
  protected newPrivate = false;
  protected newPassword = '';
  protected newMax: number = SQUAWK_CONFIG.maxPeers;

  private readonly counts = computed(() => {
    const counts = new Map<string, number>();
    for (const m of this.backend.lobby()) if (m.roomId) counts.set(m.roomId, (counts.get(m.roomId) ?? 0) + 1);
    return counts;
  });
  protected readonly onlineCount = computed(() => new Set(this.backend.lobby().map((m) => m.userId)).size);

  constructor() {
    this.backend.setLobbyLocation(null);
    effect(() => {
      this.backend.roomsVersion();
      void this.load();
    });
  }

  protected occupancy(roomId: string): number {
    return this.counts().get(roomId) ?? 0;
  }

  private async load() {
    try {
      this.rooms.set(await this.backend.listRooms());
      this.error.set('');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not load rooms');
    } finally {
      this.loading.set(false);
    }
  }

  protected openCreate() {
    this.newName = '';
    this.newPrivate = false;
    this.newPassword = '';
    this.newMax = SQUAWK_CONFIG.maxPeers;
    this.createError.set('');
    this.creating.set(true);
  }

  protected async create() {
    const name = this.newName.trim();
    if (!name) return this.createError.set('Give the room a name.');
    if (this.newPrivate && this.newPassword.length < 4) return this.createError.set('Use a password of at least 4 characters.');
    const max = Math.min(Math.max(Math.round(this.newMax) || 2, 2), SQUAWK_CONFIG.maxPeers);
    this.busy.set(true);
    try {
      const room = await this.backend.createRoom(name, this.newPrivate ? this.newPassword : null, max);
      this.creating.set(false);
      await this.router.navigate(['/room', room.id], {
        state: this.newPrivate ? { password: this.newPassword } : {},
      });
    } catch (e) {
      this.createError.set(e instanceof Error ? e.message : 'Could not create room');
    } finally {
      this.busy.set(false);
    }
  }

  protected join(room: RoomInfo) {
    void this.router.navigate(['/room', room.id]);
  }

  protected async remove(room: RoomInfo) {
    if (!confirm(`Delete "${room.name}"? Message history only lives on members' devices.`)) return;
    try {
      await this.backend.deleteRoom(room.id);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not delete room');
    }
  }
}
