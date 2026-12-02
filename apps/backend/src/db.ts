import mongoose from "mongoose";
import { logger } from "./logger.js";

export async function connectDb(uri: string): Promise<typeof mongoose> {
  mongoose.set("strictQuery", true);
  const conn = await mongoose.connect(uri, { serverSelectionTimeoutMS: 5_000 });
  logger.info({ db: conn.connection.name }, "connected to MongoDB");
  return conn;
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
}
