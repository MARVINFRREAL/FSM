import { defineConfig } from "prisma/config";

export default defineConfig({
  datasource: { url: "file::memory:" },
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
});
