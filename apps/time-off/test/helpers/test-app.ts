import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { AppModule } from '../../src/app.module.js';
import { DatabaseService } from '../../src/database/database.service.js';
import { MockHcmServer } from './mock-hcm-server.js';

export interface TestContext {
  app: INestApplication;
  db: DatabaseService;
  mockHcm: MockHcmServer;
}

export async function createTestApp(): Promise<TestContext> {
  const mockHcm = new MockHcmServer();
  const port = await mockHcm.start();

  process.env.HCM_BASE_URL = `http://localhost:${port}`;

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(DatabaseService)
    .useFactory({
      factory: () => {
        const dbService = new DatabaseService(':memory:');
        dbService.onModuleInit();
        return dbService;
      },
    })
    .compile();

  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();

  const db = moduleRef.get(DatabaseService);

  return { app, db, mockHcm };
}

export async function destroyTestApp(ctx: TestContext): Promise<void> {
  await ctx.app.close();
  await ctx.mockHcm.stop();
}

export function seedBalance(
  db: DatabaseService,
  empId: string,
  locationId: string,
  total: number,
  reserved = 0,
  deducted = 0,
): void {
  db.db
    .prepare(
      `INSERT OR REPLACE INTO balances (emp_id, location_id, total, reserved, deducted, synced_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`,
    )
    .run(empId, locationId, total, reserved, deducted);
}
