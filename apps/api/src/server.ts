import { app } from './http/app';
import { env } from './config/env';
import { pool } from './db/client';
import { startReservationExpiryWorker } from './reservation/worker';

const port = Number(process.env.PORT || 3000);
const stopWorker = startReservationExpiryWorker();
const server = app.listen(port, () => console.log(`MarketSphere API listening on port ${port} in ${env.NODE_ENV} mode`));

const shutdown = () => {
  stopWorker();
  server.close(() => { void pool.end(); });
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
