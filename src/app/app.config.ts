import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding, withHashLocation } from '@angular/router';
import { environment } from '../environments/environment';
import { routes } from './app.routes';
import { Backend } from './core/backend/backend';
import { LocalBackend } from './core/backend/local-backend';
import { SupabaseBackend } from './core/backend/supabase-backend';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Hash routing works on static hosts such as GitHub Pages without rewrite rules.
    provideRouter(routes, withHashLocation(), withComponentInputBinding()),
    { provide: Backend, useClass: environment.supabaseUrl ? SupabaseBackend : LocalBackend },
  ],
};
