import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const PROD_BASE = "https://www.kamaikaro.in";

async function main() {
  const localPrefixes = [
    "http://localhost:3000",
    "https://localhost:3000",
    "http://127.0.0.1:3000",
  ];

  let updatedGenerated = 0;

  for (const prefix of localPrefixes) {
    const res = await prisma.$executeRawUnsafe(
      `UPDATE "GeneratedLink"
       SET "shortUrl" = REPLACE("shortUrl", $1, $2)
       WHERE "shortUrl" LIKE $3`,
      prefix,
      PROD_BASE,
      `${prefix}%`
    );
    updatedGenerated += Number(res) || 0;
  }

  console.log(
    JSON.stringify({
      ok: true,
      normalizedBase: PROD_BASE,
      updatedGeneratedLinks: updatedGenerated,
    })
  );
}

main()
  .catch((err) => {
    console.error("Failed to normalize short links:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
