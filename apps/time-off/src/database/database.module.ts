import { Global, Module } from '@nestjs/common';
import { DatabaseService } from './database.service.js';

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: () => {
        const dbPath = process.env.DB_PATH || './timeoff.db';
        return new DatabaseService(dbPath);
      },
    },
  ],
  exports: [DatabaseService],
})
export class DatabaseModule {}
