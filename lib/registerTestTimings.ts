import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createTestTimings, testTimings } from './testTimings';

const routes = new Set([
  '/', '/api/auth/csrf', '/api/auth/session', '/api/auth/signout', '/api/auth/callback/credentials',
  '/api/auth/forgot-password', '/api/auth/verify-reset-otp', '/api/auth/reset-password',
  '/api/register', '/api/headline', '/api/upload', '/api/read-pdf', '/api/supervisors', '/api/portal-status',
  '/api/registration-policy', '/api/dashboard/student', '/api/dashboard/supervisor',
  '/api/dashboard/supervisor/viva', '/api/voice/upload', '/api/dashboard/supervisor/broadcast', '/api/dashboard/student/message',
  '/api/admin/summary', '/api/admin/project-reviews', '/api/admin/viva',
]);

export function registerTestTimings() {
  subscribe('http.server.request.start', data => {
    const { request, response } = data as { request: IncomingMessage; response: ServerResponse };
    const route = request.url?.split('?', 1)[0] || '';
    if (!routes.has(route)) return;
    const started = performance.now();
    const timings = createTestTimings();
    testTimings.enterWith(timings);
    let emitted = false;
    const emit = (outcome: 'finished' | 'aborted') => {
      if (emitted) return;
      emitted = true;
      console.info('fyp_test_timing ' + JSON.stringify({
        timestamp: new Date().toISOString(), method: request.method, route, outcome, status: outcome === 'finished' || response.headersSent ? response.statusCode : null,
        ms: performance.now() - started, ...timings,
      }));
    };
    response.once('finish', () => emit('finished'));
    response.once('close', () => emit(response.writableFinished ? 'finished' : 'aborted'));
  });
}
