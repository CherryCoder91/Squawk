import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { Backend, MAX_DISPLAY_NAME } from './core/backend/backend';
import { Brand } from './shared/brand';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, Brand],
  template: `
    @if (backend.user(); as user) {
      <header class="topbar">
        <a routerLink="/" class="topbar-home" aria-label="Squawk lobby"><sq-brand [size]="36" /></a>
        <span class="spacer"></span>
        @if (backend.mode === 'local') {
          <span class="pill pill-warn" title="No Supabase configured: works across tabs of this browser only">Demo mode</span>
        }
        <button class="btn btn-ghost topbar-user" title="Change your display name" (click)="openProfile()">
          <span class="avatar" aria-hidden="true">{{ initial(user.name) }}</span>{{ user.name }}
        </button>
        <button class="btn btn-ghost" (click)="signOut()">Sign out</button>
      </header>
    }
    <main class="page">
      <router-outlet />
    </main>
    @if (editing()) {
      <div class="dialog-backdrop" (click)="editing.set(false)">
        <form class="card dialog" (click)="$event.stopPropagation()" (submit)="$event.preventDefault(); saveName()">
          <h2>Your profile</h2>
          <label>Display name
            <input name="displayName" [value]="draft()" (input)="draft.set($any($event.target).value)"
                   [attr.maxlength]="maxName" autocomplete="nickname" autofocus />
          </label>
          <p class="hint">This is the name other people see in rooms. It updates for everyone who's online straight away.</p>
          @if (error()) { <p class="form-error" role="alert">{{ error() }}</p> }
          <div class="dialog-actions">
            <button type="button" class="btn btn-ghost" (click)="editing.set(false)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy() || !draft().trim()">Save</button>
          </div>
        </form>
      </div>
    }
  `,
})
export class App {
  protected readonly backend = inject(Backend);
  private readonly router = inject(Router);
  protected readonly maxName = MAX_DISPLAY_NAME;
  protected readonly editing = signal(false);
  protected readonly draft = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected initial(name: string): string {
    return [...name.trim()][0]?.toUpperCase() ?? '?';
  }

  protected openProfile() {
    this.draft.set(this.backend.user()?.name ?? '');
    this.error.set('');
    this.editing.set(true);
  }

  protected async saveName() {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.backend.updateDisplayName(this.draft());
      this.editing.set(false);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not update your name');
    } finally {
      this.busy.set(false);
    }
  }

  async signOut() {
    await this.backend.signOut();
    await this.router.navigateByUrl('/login');
  }
}
