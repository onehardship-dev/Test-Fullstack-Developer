import { buildApp } from './app.js';

const PORT = Number(process.env.PORT ?? 4000);
const HOST = process.env.HOST ?? '0.0.0.0';

async function main() {
  const { app, services } = await buildApp();
  await app.listen({ port: PORT, host: HOST });
  console.log(
    `GoFind AI Backend listening on http://${HOST}:${PORT} [mode=${services.appDb.storageMode}, db=${services.appDb.dialect}]`
  );
}

main().catch((err) => {
  console.error('Failed to start backend:', err instanceof Error ? err.message : 'Unknown error');
  process.exit(1);
});
