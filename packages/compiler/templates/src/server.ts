import { createApp } from './app';
import { readConfig } from './lib/config';
import { prisma } from './lib/prisma';

const config = readConfig(process.env);

const server = createApp(config).listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
});

/** Finish open requests, then close the database connection. */
function shutDown() {
  server.close(() => {
    void prisma.$disconnect().finally(() => process.exit(0));
  });
}
process.on('SIGTERM', shutDown);
process.on('SIGINT', shutDown);
