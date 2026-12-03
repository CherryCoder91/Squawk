import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes } from '@angular/router';
import { Backend } from './core/backend/backend';

// inject() must run before any await: the injection context ends at the first suspension.
const signedIn: CanActivateFn = async () => {
  const backend = inject(Backend);
  const router = inject(Router);
  await backend.ready;
  return backend.user() ? true : router.createUrlTree(['/login']);
};

const signedOut: CanActivateFn = async () => {
  const backend = inject(Backend);
  const router = inject(Router);
  await backend.ready;
  return backend.user() ? router.createUrlTree(['/']) : true;
};

export const routes: Routes = [
  { path: 'login', canActivate: [signedOut], loadComponent: () => import('./features/login').then((m) => m.LoginPage) },
  { path: '', canActivate: [signedIn], loadComponent: () => import('./features/lobby').then((m) => m.LobbyPage) },
  { path: 'room/:id', canActivate: [signedIn], loadComponent: () => import('./features/room').then((m) => m.RoomPage) },
  { path: '**', redirectTo: '' },
];
