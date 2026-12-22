/** Production entry point. */
import { buildApp } from './app';
import { loadConfig } from './config';
import { createPgDb, createPgliteDb } from './db';
import { MemoryBus } from './bus/memory';
import { RedisBus } from './bus/redis';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = config.databaseUrl ? createPgDb(config.databaseUrl) : await createPgliteDb(config.pgliteDir ?? undefined);
  const bus = config.redisUrl ? new RedisBus(config.redisUrl) : new MemoryBus();
  const built = await buildApp(config, db, bus, { logger: true });
  const { app } = built;

  await app.listen({ host: '0.0.0.0', port: config.port });
  built.startSimulators();
  app.log.info({ instance: config.instanceId, db: db.kind, bus: bus.kind }, 'krikbuzz server ready');

  // Graceful shutdown: hand over the simulator lock, tell sockets to reconnect
  // (they land on the other replica and replay with ?since=), then exit.
  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(0), 10_000);
    force.unref();
    try {
      await built.shutdown();
      await bus.close();
      await db.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('fatal startup error', err);
  process.exit(1);
});
