import { Component, inject } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { Backend } from './core/backend/backend';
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
        <span class="topbar-user">{{ user.name }}</span>
        <button class="btn btn-ghost" (click)="signOut()">Sign out</button>
      </header>
    }
    <main class="page">
      <router-outlet />
    </main>
  `,
})
export class App {
  protected readonly backend = inject(Backend);
  private readonly router = inject(Router);

  async signOut() {
    await this.backend.signOut();
    await this.router.navigateByUrl('/login');
  }
}
