import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { Backend } from './core/backend/backend';
import { Brand } from './shared/brand';
import { SettingsDialog } from './shared/settings-dialog';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, Brand, SettingsDialog],
  template: `
    @if (backend.user(); as user) {
      <header class="topbar">
        <a routerLink="/" class="topbar-home" aria-label="Squawk lobby"><sq-brand [size]="36" /></a>
        <span class="spacer"></span>
        @if (backend.mode === 'local') {
          <span class="pill pill-warn" title="No Supabase configured: works across tabs of this browser only">Demo mode</span>
        }
        <button class="btn btn-ghost topbar-user" title="Open settings" (click)="settingsOpen.set(true)">
          <span class="avatar" aria-hidden="true">{{ initial(user.name) }}</span>{{ user.name }}
        </button>
        <button class="btn btn-ghost btn-gear" title="Settings: profile, microphone and camera" aria-label="Settings"
                (click)="settingsOpen.set(true)">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>
        </button>
        <button class="btn btn-ghost" (click)="signOut()">Sign out</button>
      </header>
    }
    <main class="page">
      <router-outlet />
    </main>
    @if (settingsOpen()) {
      <sq-settings (closed)="settingsOpen.set(false)" />
    }
  `,
})
export class App {
  protected readonly backend = inject(Backend);
  private readonly router = inject(Router);
  protected readonly settingsOpen = signal(false);

  protected initial(name: string): string {
    return [...name.trim()][0]?.toUpperCase() ?? '?';
  }

  async signOut() {
    this.settingsOpen.set(false);
    await this.backend.signOut();
    await this.router.navigateByUrl('/login');
  }
}
