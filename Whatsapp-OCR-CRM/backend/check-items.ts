import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
async function main() {
  const items = await prisma.enquiryItem.findMany({
    where: { inventoryId: { not: null } },
    take: 5,
    select: { id: true, productName: true, inventoryId: true, enquiryId: true }
  });
  console.log(items);
  await prisma.$disconnect();
}
main().catch(console.error);