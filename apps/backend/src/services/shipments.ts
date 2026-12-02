import { randomBytes } from "node:crypto";
import type { Hex } from "viem";
import { logger } from "../logger.js";
import { Shipment, type ShipmentDoc } from "../models/index.js";
import type { CreateShipmentInput } from "../routes/schemas.js";
import { describeChainError, shipmentIdFor, type ChainService } from "./chain.js";

function makeCode(name: string): string {
  const slug = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24);
  return `${slug || "SHIPMENT"}-${Date.now().toString(36).toUpperCase()}${randomBytes(2).toString("hex").toUpperCase()}`;
}

export async function createShipment(input: CreateShipmentInput, chain: ChainService): Promise<ShipmentDoc> {
  const code = makeCode(input.name);
  const shipment = (await Shipment.create({
    ...input,
    code,
    onchain: { shipmentIdBytes32: shipmentIdFor(code), registered: false },
  })) as ShipmentDoc;

  if (chain.enabled) {
    // Register on the origin chain in the background; alerts also register lazily if this fails.
    void chain
      .ensureRegistered(shipment.onchain!.shipmentIdBytes32 as Hex, shipment.minTemp, shipment.maxTemp)
      .then((r) =>
        Shipment.updateOne(
          { _id: shipment._id },
          { "onchain.registered": true, ...(r.txHash ? { "onchain.registerTxHash": r.txHash } : {}) },
        ),
      )
      .catch((err) => logger.warn({ code, err: describeChainError(err) }, "origin registration deferred"));
  }
  return shipment;
}
