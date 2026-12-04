import { env } from '../config/env';
import { releaseExpiredReservations } from './service';

export function startReservationExpiryWorker() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await releaseExpiredReservations(); } catch (error) { console.error('Reservation expiry worker failed:', error instanceof Error ? error.message : 'unknown error'); }
    finally { running = false; }
  };
  const timer = setInterval(run, env.RESERVATION_WORKER_INTERVAL_MS);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}
