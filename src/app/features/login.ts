import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Backend } from '../core/backend/backend';
import { Brand } from '../shared/brand';

@Component({
  selector: 'sq-login',
  host: { class: 'route-fill' },
  imports: [FormsModule, Brand],
  template: `
    <section class="auth">
      <div class="auth-hero">
        <img src="squawk-mascot.png" alt="Squawk the cockatoo" />
        <h1>Chat that flies<br />peer to peer.</h1>
        <p>Messages and files go straight between browsers. No servers reading over your shoulder.</p>
      </div>
      <form class="card auth-card" (ngSubmit)="submit()">
        <sq-brand [size]="44" />
        <div class="tabs" role="tablist">
          <button type="button" role="tab" [class.active]="mode() === 'in'" (click)="mode.set('in')">Sign in</button>
          <button type="button" role="tab" [class.active]="mode() === 'up'" (click)="mode.set('up')">Sign up</button>
        </div>
        @if (mode() === 'up') {
          <label>Display name
            <input name="name" [(ngModel)]="name" required maxlength="40" autocomplete="nickname" />
          </label>
        }
        <label>Email
          <input name="email" type="email" [(ngModel)]="email" required autocomplete="email" />
        </label>
        <label>Password
          <input name="password" type="password" [(ngModel)]="password" required minlength="6"
                 [autocomplete]="mode() === 'up' ? 'new-password' : 'current-password'" />
        </label>
        @if (error()) { <p class="form-error" role="alert">{{ error() }}</p> }
        @if (info()) { <p class="form-info" role="status">{{ info() }}</p> }
        <button class="btn btn-primary" type="submit" [disabled]="busy()">
          {{ mode() === 'in' ? 'Sign in' : 'Create account' }}
        </button>
        @if (backend.mode === 'local') {
          <p class="hint">Demo mode: accounts are stored in this browser. Open more tabs to chat between them.</p>
        }
      </form>
    </section>
  `,
})
export class LoginPage {
  protected readonly backend = inject(Backend);
  private readonly router = inject(Router);
  protected readonly mode = signal<'in' | 'up'>('in');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly info = signal('');
  protected name = '';
  protected email = '';
  protected password = '';

  async submit() {
    this.error.set('');
    this.info.set('');
    if (!this.email || this.password.length < 6 || (this.mode() === 'up' && !this.name.trim())) {
      this.error.set('Please fill in every field (passwords need at least 6 characters).');
      return;
    }
    this.busy.set(true);
    try {
      if (this.mode() === 'up') {
        const { needsConfirmation } = await this.backend.signUp(this.email, this.password, this.name.trim());
        if (needsConfirmation) {
          this.info.set('Check your email to confirm your account, then sign in.');
          this.mode.set('in');
          return;
        }
      } else {
        await this.backend.signIn(this.email, this.password);
      }
      await this.router.navigateByUrl('/');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      this.busy.set(false);
    }
  }
}
