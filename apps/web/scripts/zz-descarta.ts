import { discardImportedPublication } from "@modules/publications/infrastructure/prisma-catalog-import";
await discardImportedPublication(process.argv[2]!);
console.log("descartada", process.argv[2]);
process.exit(0);
