import mongoose from "mongoose";
import { AsyncLocalStorage } from "node:async_hooks";
import ApiError from "./ApiError.js";

// Include reads by existing services (number previews, item lookup and return
// limits) in the same snapshot, including queries without an explicit session.
mongoose.set("transactionAsyncLocalStorage", true);
const transaction = new AsyncLocalStorage();

export async function withTransaction(work) {
  const current = transaction.getStore();
  if (current) return work(current);
  try {
    return await mongoose.connection.transaction(
      session => transaction.run(session, () => work(session)),
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } }
    );
  } catch (error) {
    if (error.code === 20 && /Transaction numbers/.test(error.message)) {
      throw new ApiError(503, "Posting requires a MongoDB replica set or sharded cluster");
    }
    throw error;
  }
}

export const sessionOpts = (session) => (session ? { session } : undefined);
