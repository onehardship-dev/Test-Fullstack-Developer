import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { AppDatabase, type AppStorageMode } from './db/database.js';
import { ConfirmationGate } from './core/confirmationGate.js';
import { DataService } from './services/dataService.js';
import { BriefStateMachine } from './services/briefStateMachine.js';
import { UnifiedLlmGateway } from './services/llmGateway.js';
import { ChatOrchestrator } from './services/orchestrator.js';
import { registerApiRoutes, type AppServices } from './routes/api.js';

export async function buildApp(options?: {
  databaseUrl?: string;
  sqlitePath?: string;
  storageMode?: AppStorageMode;
  sampleDataPath?: string;
}): Promise<{ app: FastifyInstance; services: AppServices }> {
  const app = Fastify({
    logger: false
  });

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS']
  });

  const appDb = new AppDatabase({
    databaseUrl: options?.databaseUrl,
    sqlitePath: options?.sqlitePath,
    storageMode: options?.storageMode,
    sampleDataPath: options?.sampleDataPath
  });

  await appDb.init();
  const autoSeed = process.env.AUTO_SEED !== 'false';
  if (autoSeed) {
    await appDb.seedIfEmpty();
  }
  await appDb.ensureJudgeState();

  const dataService = new DataService(appDb);
  const briefMachine = new BriefStateMachine(appDb);
  const llmGateway = new UnifiedLlmGateway(appDb);
  const confirmationGate = new ConfirmationGate(appDb);
  const orchestrator = new ChatOrchestrator(
    appDb,
    dataService,
    briefMachine,
    llmGateway,
    confirmationGate
  );

  const services: AppServices = {
    appDb,
    dataService,
    briefMachine,
    llmGateway,
    confirmationGate,
    orchestrator
  };

  registerApiRoutes(app, services);

  return { app, services };
}
