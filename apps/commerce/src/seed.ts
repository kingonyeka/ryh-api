import { loadCommerceConfig } from './config';
import { createContainer } from './container';
import { seedSampleProducts } from './modules/products/sample-products';

/** pnpm --filter @ryh/commerce seed: adds the sample products (safe to run again). */
async function main() {
  const { logger, database } = createContainer(loadCommerceConfig());
  try {
    const added = await seedSampleProducts(database.db);
    logger.info({ added }, added ? 'Sample products added' : 'Sample products already there');
  } finally {
    await database.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`Seeding failed: ${String(err)}\n`);
  process.exit(1);
});
