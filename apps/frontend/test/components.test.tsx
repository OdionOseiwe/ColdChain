import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Assessment, OnchainStatusResponse } from "../src/api";
import { AiPanel } from "../src/components/AiPanel";
import { ChainPanel } from "../src/components/ChainPanel";
import { CreateShipmentForm } from "../src/components/CreateShipmentForm";
import { RiskBadge, SourceBadge } from "../src/components/ui";
import { explorerTx, shortHash } from "../src/lib/format";

afterEach(() => vi.restoreAllMocks());

const base: Assessment = {
  _id: "a1",
  riskLevel: "CRITICAL",
  riskScore: 91,
  reason: "Temperature rose from 4.5°C to 9.2°C within 15 minutes.",
  recommendedAction: "Escalate to QA.",
  requiresOnChainAlert: true,
  source: "AI",
  engine: "ai-engine",
  provider: "anthropic",
  model: "claude-opus-5-5",
  fallbackReason: null,
  deterministic: { riskLevel: "CRITICAL", riskScore: 76, triggeredRules: ["TEMP_OUT_OF_RANGE: 9.2°C"] },
  aiProposal: { riskLevel: "CRITICAL", riskScore: 91 },
  guardrailsApplied: [],
  groundingWarnings: [],
  features: null,
  temperatureAtAssessment: 9.2,
  readingCount: 8,
  latencyMs: 2100,
  createdAt: new Date().toISOString(),
  onchain: { status: "CONFIRMED", eventId: "0xabc", assessmentHash: "0xdef", attempts: 1, error: null },
};

describe("status presentation", () => {
  it("risk badges carry a text label, not just colour", () => {
    render(<RiskBadge level="CRITICAL" />);
    expect(screen.getByText("Critical")).toBeInTheDocument();
  });
  it("source badge distinguishes AI vs deterministic fallback", () => {
    const { rerender } = render(<SourceBadge source="AI" />);
    expect(screen.getByText(/AI assessment/)).toBeInTheDocument();
    rerender(<SourceBadge source="DETERMINISTIC_FALLBACK" engine="backend-threshold" />);
    expect(screen.getByText(/Threshold fallback \(AI offline\)/)).toBeInTheDocument();
  });
});

describe("AiPanel", () => {
  it("shows level, score, explanation, action, engine and on-chain state", () => {
    render(<AiPanel assessment={base} />);
    expect(screen.getByText("91")).toBeInTheDocument();
    expect(screen.getByText(/rose from 4.5°C/)).toBeInTheDocument();
    expect(screen.getByText("Escalate to QA.")).toBeInTheDocument();
    expect(screen.getByText(/claude-opus-5-5/)).toBeInTheDocument();
    expect(screen.getByText(/confirmed on origin chain/)).toBeInTheDocument();
  });
  it("labels fallback output and shows guardrail overrides", () => {
    render(
      <AiPanel
        assessment={{
          ...base,
          source: "DETERMINISTIC_FALLBACK",
          fallbackReason: "LLM unavailable: timeout",
          aiProposal: { riskLevel: "NORMAL", riskScore: 10 },
          guardrailsApplied: ["SAFETY_FLOOR: AI level NORMAL raised to deterministic CRITICAL"],
        }}
      />,
    );
    expect(screen.getByText(/Deterministic fallback/)).toBeInTheDocument();
    expect(screen.getByText(/Fallback reason: LLM unavailable/)).toBeInTheDocument();
    expect(screen.getByText(/AI proposed NORMAL/)).toBeInTheDocument();
  });
});

const chainInfo = {
  mode: "onchain" as const,
  reporter: "0x1",
  origin: { configured: true, chainId: 84532, name: "Base Sepolia", explorer: "https://sepolia.basescan.org", contract: "0x00000000000000000000000000000000000000a1" as const, isLocal: false },
  reactive: { configured: true, chainId: 5318007, name: "Reactive Lasna", explorer: "https://lasna.reactscan.net", contract: "0x00000000000000000000000000000000000000a2" as const, isLocal: false },
  destination: { configured: false, chainId: 1301, name: "Unichain Sepolia", explorer: "https://sepolia.uniscan.xyz", contract: null, isLocal: false },
};

describe("ChainPanel", () => {
  it("links each observed hop to its explorer and never marks pending hops done", () => {
    const origin = `0x${"1".repeat(64)}`;
    const reactive = `0x${"2".repeat(64)}`;
    const data: OnchainStatusResponse = {
      chain: chainInfo,
      shipmentIdBytes32: `0x${"9".repeat(64)}`,
      registered: true,
      registerTxHash: null,
      destinationStatus: null,
      destinationError: null,
      alerts: [
        {
          assessmentId: "a1",
          createdAt: new Date().toISOString(),
          riskLevel: "CRITICAL",
          riskScore: 91,
          temperature: 9.2,
          source: "AI",
          onchain: {
            ...base.onchain,
            origin: { status: "DONE", txHash: origin, blockNumber: 10, logIndex: 0 },
            reactive: { status: "DONE", txHash: reactive, blockNumber: 20 },
            destination: { status: "NOT_CONFIGURED", txHash: null, blockNumber: null },
          },
        },
      ],
    };
    render(<ChainPanel data={data} error={null} />);
    const links = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(links).toContain(explorerTx("https://sepolia.basescan.org", origin));
    expect(links).toContain(explorerTx("https://lasna.reactscan.net", reactive));
    expect(screen.getAllByText("Observed on-chain")).toHaveLength(2);
    expect(screen.getAllByText("Not configured").length).toBeGreaterThan(0);
    expect(screen.getByText(shortHash(origin, 8))).toBeInTheDocument();
  });

  it("explains off-chain mode", () => {
    render(<ChainPanel data={{ chain: { ...chainInfo, mode: "disabled" }, shipmentIdBytes32: "0x1", registered: false, registerTxHash: null, destinationStatus: null, destinationError: null, alerts: [] }} error={null} />);
    expect(screen.getByText(/Chain integration is disabled/)).toBeInTheDocument();
  });
});

describe("CreateShipmentForm", () => {
  it("submits configured limits and surfaces validation errors", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "validation_failed", details: [{ path: "minTemp", message: "minTemp must be lower than maxTemp" }] }), { status: 400 }),
    );
    const onCreated = vi.fn();
    render(<CreateShipmentForm onCreated={onCreated} />);
    fireEvent.change(screen.getByLabelText("Shipment name"), { target: { value: "Vaccine Shipment 001" } });
    fireEvent.change(screen.getByLabelText("Min temperature (°C)"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: /Create shipment/ }));
    await waitFor(() => expect(screen.getByText(/minTemp must be lower/)).toBeInTheDocument());
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body).toMatchObject({ name: "Vaccine Shipment 001", minTemp: 9, maxTemp: 8, shipmentType: "VACCINE" });
    expect(onCreated).not.toHaveBeenCalled();
  });
});
