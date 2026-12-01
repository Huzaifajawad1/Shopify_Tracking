import { randomInt } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { Prisma } from "@prisma/client";
import db from "../db.server";

export async function serializableTransaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>, timeout?: number) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(run, { isolationLevel: "Serializable", timeout });
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError
        && (error.code === "P2034" || error.code === "P2002");
      if (!retryable || attempt >= 5) throw error;
      // Spread attempts so competing serializable transactions can finish.
      const delay = 20 * 2 ** attempt;
      await setTimeout(delay + randomInt(delay));
    }
  }
}
