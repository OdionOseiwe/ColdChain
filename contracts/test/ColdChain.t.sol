// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test, Vm } from "forge-std/Test.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { AbstractPayer } from "@reactive/src/base/AbstractPayer.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";

import { ColdChainTypes } from "../src/ColdChainTypes.sol";
import { ShipmentMonitor } from "../src/ShipmentMonitor.sol";
import { ColdChainReactive } from "../src/ColdChainReactive.sol";
import { ShipmentRegistry } from "../src/ShipmentRegistry.sol";
import { MockSystemContract, MockCallbackProxy } from "./mocks/ReactiveMocks.sol";

/// @notice Unit + local pipeline tests. The Reactive system contract and callback proxy are TEST
///         MOCKS; the real cross-chain flow is exercised on testnets (see docs/DEPLOYMENT.md).
contract ColdChainTest is Test {
    address constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 constant REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint256 constant BASE_SEPOLIA = 84532;
    uint256 constant UNICHAIN_SEPOLIA = 1301;

    bytes32 constant SHIPMENT = keccak256("Vaccine Shipment 001");
    bytes32 constant EVENT_1 = keccak256("assessment-1");
    bytes32 constant EVENT_2 = keccak256("assessment-2");
    bytes32 constant ASSESSMENT_HASH = keccak256("{\"riskLevel\":\"CRITICAL\"}");

    address reporter = makeAddr("reporter");
    address stranger = makeAddr("stranger");

    ShipmentMonitor monitor;
    ColdChainReactive reactive;
    ShipmentRegistry registry;
    MockSystemContract sys;
    MockCallbackProxy proxy;

    event ShipmentRiskDetected(
        bytes32 indexed shipmentId,
        bytes32 indexed eventId,
        uint8 indexed riskLevel,
        int32 temperatureC100,
        uint8 riskScore,
        uint64 timestamp,
        bytes32 assessmentHash
    );
    event ShipmentStatusUpdated(
        bytes32 indexed shipmentId,
        bytes32 indexed eventId,
        uint8 indexed riskLevel,
        uint8 riskScore,
        int32 temperatureC100,
        bool interventionRequired,
        uint256 originTxHash,
        uint64 updatedAt
    );

    function setUp() public {
        vm.warp(1_760_000_000);
        // Put the mock system contract at the canonical address used by AbstractReactive.SYSTEM.
        MockSystemContract impl = new MockSystemContract();
        vm.etch(SYSTEM_ADDR, address(impl).code);
        sys = MockSystemContract(payable(SYSTEM_ADDR));
        proxy = new MockCallbackProxy();

        monitor = new ShipmentMonitor(reporter);
        // Documented order: reactive -> registry(proxy, reactive) -> setRecipient.
        reactive = new ColdChainReactive(BASE_SEPOLIA, address(monitor), UNICHAIN_SEPOLIA);
        registry = new ShipmentRegistry(IPayable(payable(address(proxy))), address(reactive));
        reactive.setRecipient(address(registry));

        vm.prank(reporter);
        monitor.registerShipment(SHIPMENT, 200, 800); // 2.00 °C .. 8.00 °C
    }

    // ================================================================ helpers

    function _report(bytes32 eventId, ColdChainTypes.RiskLevel level, int32 temp, uint8 score)
        internal
        returns (IReactive.LogRecord memory rec)
    {
        vm.recordLogs();
        vm.prank(reporter);
        monitor.reportShipmentRisk(SHIPMENT, eventId, level, temp, score, ASSESSMENT_HASH);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1, "one origin log");
        rec = _toRecord(logs[0], BASE_SEPOLIA);
    }

    function _toRecord(Vm.Log memory l, uint256 chainId) internal view returns (IReactive.LogRecord memory r) {
        r.chainId = chainId;
        r.contractAddress = l.emitter;
        r.topic0 = uint256(l.topics[0]);
        r.topic1 = l.topics.length > 1 ? uint256(l.topics[1]) : 0;
        r.topic2 = l.topics.length > 2 ? uint256(l.topics[2]) : 0;
        r.topic3 = l.topics.length > 3 ? uint256(l.topics[3]) : 0;
        r.data = l.data;
        r.blockNumber = block.number;
        r.opCode = l.topics.length;
        r.blockHash = uint256(blockhash(block.number));
        r.txHash = uint256(keccak256(abi.encode(l.topics[2], "tx")));
        r.logIndex = 0;
    }

    function _react(IReactive.LogRecord memory rec) internal {
        vm.prank(SYSTEM_ADDR);
        reactive.react(rec);
    }

    function _deliverLast() internal returns (bool ok) {
        MockSystemContract.CallbackRequest memory cb = sys.callbackAt(sys.callbackCount() - 1);
        (ok,) = proxy.deliver(cb.recipient, cb.sender, cb.payload);
    }

    // ================================================================ ShipmentMonitor

    function test_monitor_registerStoresConfig() public view {
        ShipmentMonitor.Shipment memory s = monitor.getShipment(SHIPMENT);
        assertTrue(s.registered);
        assertTrue(s.active);
        assertEq(s.minTempC100, 200);
        assertEq(s.maxTempC100, 800);
        assertEq(monitor.shipmentCount(), 1);
        assertEq(monitor.shipmentIdAt(0), SHIPMENT);
    }

    function test_monitor_registerRejectsDuplicateAndBadRange() public {
        vm.startPrank(reporter);
        vm.expectRevert(abi.encodeWithSelector(ShipmentMonitor.ShipmentAlreadyRegistered.selector, SHIPMENT));
        monitor.registerShipment(SHIPMENT, 200, 800);
        vm.expectRevert(abi.encodeWithSelector(ShipmentMonitor.InvalidTemperatureRange.selector, int32(800), int32(200)));
        monitor.registerShipment(keccak256("x"), 800, 200);
        vm.expectRevert(ShipmentMonitor.InvalidShipmentId.selector);
        monitor.registerShipment(bytes32(0), 200, 800);
        vm.stopPrank();
    }

    function test_monitor_onlyReporter() public {
        vm.startPrank(stranger);
        vm.expectRevert(ShipmentMonitor.NotReporter.selector);
        monitor.registerShipment(keccak256("y"), 200, 800);
        vm.expectRevert(ShipmentMonitor.NotReporter.selector);
        monitor.reportShipmentRisk(SHIPMENT, EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 90, ASSESSMENT_HASH);
        vm.stopPrank();
    }

    function test_monitor_emitsShipmentRiskDetected() public {
        vm.expectEmit(true, true, true, true, address(monitor));
        emit ShipmentRiskDetected(SHIPMENT, EVENT_1, 2, 920, 92, uint64(block.timestamp), ASSESSMENT_HASH);
        vm.prank(reporter);
        monitor.reportShipmentRisk(SHIPMENT, EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92, ASSESSMENT_HASH);

        assertTrue(monitor.processedEvents(EVENT_1));
        ShipmentMonitor.RiskAlert memory a = monitor.getAlert(EVENT_1);
        assertEq(a.temperatureC100, 920);
        assertEq(a.riskScore, 92);
        assertEq(monitor.getShipment(SHIPMENT).alertCount, 1);
        assertEq(monitor.getShipment(SHIPMENT).lastEventId, EVENT_1);
    }

    function test_monitor_topic0MatchesReactiveConstant() public {
        IReactive.LogRecord memory rec = _report(EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92);
        assertEq(rec.topic0, reactive.SHIPMENT_RISK_DETECTED_TOPIC0());
        assertEq(rec.opCode, 4);
        assertEq(rec.data.length, 128);
    }

    function test_monitor_rejectsDuplicateEvent() public {
        vm.startPrank(reporter);
        monitor.reportShipmentRisk(SHIPMENT, EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92, ASSESSMENT_HASH);
        vm.expectRevert(abi.encodeWithSelector(ShipmentMonitor.EventAlreadyProcessed.selector, EVENT_1));
        monitor.reportShipmentRisk(SHIPMENT, EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92, ASSESSMENT_HASH);
        vm.stopPrank();
    }

    function test_monitor_validatesInputs() public {
        vm.startPrank(reporter);
        vm.expectRevert(ShipmentMonitor.InvalidRiskLevel.selector);
        monitor.reportShipmentRisk(SHIPMENT, EVENT_1, ColdChainTypes.RiskLevel.NORMAL, 500, 10, ASSESSMENT_HASH);
        vm.expectRevert(abi.encodeWithSelector(ShipmentMonitor.InvalidRiskScore.selector, uint8(101)));
        monitor.reportShipmentRisk(SHIPMENT, EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 101, ASSESSMENT_HASH);
        vm.expectRevert(abi.encodeWithSelector(ShipmentMonitor.InvalidTemperature.selector, int32(20_000)));
        monitor.reportShipmentRisk(SHIPMENT, EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 20_000, 90, ASSESSMENT_HASH);
        vm.expectRevert(ShipmentMonitor.InvalidEventId.selector);
        monitor.reportShipmentRisk(SHIPMENT, bytes32(0), ColdChainTypes.RiskLevel.CRITICAL, 920, 90, ASSESSMENT_HASH);
        vm.expectRevert(abi.encodeWithSelector(ShipmentMonitor.ShipmentNotRegistered.selector, keccak256("nope")));
        monitor.reportShipmentRisk(keccak256("nope"), EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 90, ASSESSMENT_HASH);
        monitor.setShipmentActive(SHIPMENT, false);
        vm.expectRevert(abi.encodeWithSelector(ShipmentMonitor.ShipmentInactive.selector, SHIPMENT));
        monitor.reportShipmentRisk(SHIPMENT, EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 90, ASSESSMENT_HASH);
        vm.stopPrank();
    }

    function test_monitor_ownerManagesReporters() public {
        monitor.setReporter(stranger, true);
        assertTrue(monitor.reporters(stranger));
        vm.prank(stranger);
        vm.expectRevert(ShipmentMonitor.NotOwner.selector);
        monitor.setReporter(stranger, false);
    }

    // ================================================================ ColdChainReactive

    function test_reactive_subscribesToOriginEventOnDeploy() public view {
        assertEq(sys.subscriptionCount(), 1);
        (address sub, uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) = sys.subscriptions(0);
        assertEq(sub, address(reactive));
        assertEq(c, BASE_SEPOLIA);
        assertEq(a, address(monitor));
        assertEq(t0, uint256(keccak256("ShipmentRiskDetected(bytes32,bytes32,uint8,int32,uint8,uint64,bytes32)")));
        assertEq(t1, REACTIVE_IGNORE);
        assertEq(t2, REACTIVE_IGNORE);
        assertEq(t3, REACTIVE_IGNORE);
    }

    function test_reactive_reactOnlyCallableBySystem() public {
        IReactive.LogRecord memory rec = _report(EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, SYSTEM_ADDR));
        reactive.react(rec);
    }

    function test_reactive_requestsCallbackWithDecodedPayload() public {
        IReactive.LogRecord memory rec = _report(EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92);
        _react(rec);

        assertEq(sys.callbackCount(), 1);
        MockSystemContract.CallbackRequest memory cb = sys.callbackAt(0);
        assertEq(cb.sender, address(reactive));
        assertEq(cb.chainId, UNICHAIN_SEPOLIA);
        assertEq(cb.recipient, address(registry));
        assertEq(cb.gasLimit, reactive.CALLBACK_GAS_LIMIT());
        assertGe(cb.gasLimit, 100_000, "docs: minimum callback gas");

        bytes memory expected = abi.encodeWithSignature(
            "updateShipmentStatus(address,bytes32,bytes32,uint8,int32,uint8,uint64,uint256,uint256)",
            address(0),
            SHIPMENT,
            EVENT_1,
            uint8(2),
            int32(920),
            uint8(92),
            uint64(block.timestamp),
            rec.txHash,
            rec.blockNumber
        );
        assertEq(cb.payload, expected);
        assertTrue(reactive.forwarded(EVENT_1));
        assertEq(reactive.forwardedCount(), 1);
    }

    function test_reactive_skipsDuplicates() public {
        IReactive.LogRecord memory rec = _report(EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92);
        _react(rec);
        _react(rec); // same log delivered twice
        assertEq(sys.callbackCount(), 1);
    }

    function test_reactive_respectsMinForwardLevel() public {
        reactive.setMinForwardLevel(2);
        IReactive.LogRecord memory rec = _report(EVENT_1, ColdChainTypes.RiskLevel.WARNING, 760, 55);
        _react(rec);
        assertEq(sys.callbackCount(), 0);
        assertFalse(reactive.forwarded(EVENT_1));

        reactive.setMinForwardLevel(1);
        _react(rec);
        assertEq(sys.callbackCount(), 1);
    }

    function test_reactive_ignoresForeignOrMalformedLogs() public {
        IReactive.LogRecord memory rec = _report(EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92);

        IReactive.LogRecord memory wrongChain = rec;
        wrongChain.chainId = 1;
        _react(wrongChain);

        rec.chainId = BASE_SEPOLIA;
        IReactive.LogRecord memory wrongContract = _report(EVENT_2, ColdChainTypes.RiskLevel.CRITICAL, 950, 95);
        wrongContract.contractAddress = stranger;
        _react(wrongContract);

        IReactive.LogRecord memory badLevel = _report(keccak256("e3"), ColdChainTypes.RiskLevel.CRITICAL, 950, 95);
        badLevel.topic3 = 7;
        _react(badLevel);

        assertEq(sys.callbackCount(), 0, "nothing forwarded");
    }

    function test_reactive_skipsWhenNoRecipient() public {
        ColdChainReactive fresh = new ColdChainReactive(BASE_SEPOLIA, address(monitor), UNICHAIN_SEPOLIA);
        IReactive.LogRecord memory rec = _report(EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92);
        vm.prank(SYSTEM_ADDR);
        fresh.react(rec);
        assertEq(sys.callbackCount(), 0);
        assertFalse(fresh.forwarded(EVENT_1), "can be retried after recipient set");
    }

    function test_reactive_adminIsOwnerOnly() public {
        vm.startPrank(stranger);
        vm.expectRevert(ColdChainReactive.NotOwner.selector);
        reactive.setRecipient(stranger);
        vm.expectRevert(ColdChainReactive.NotOwner.selector);
        reactive.setMinForwardLevel(2);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(ColdChainReactive.InvalidLevel.selector, uint8(0)));
        reactive.setMinForwardLevel(0);
    }

    // ================================================================ ShipmentRegistry

    function test_registry_endToEndCriticalUpdatesStatus() public {
        IReactive.LogRecord memory rec = _report(EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92);
        _react(rec);

        vm.expectEmit(true, true, true, true, address(registry));
        emit ShipmentStatusUpdated(SHIPMENT, EVENT_1, 2, 92, 920, true, rec.txHash, uint64(block.timestamp));
        assertTrue(_deliverLast(), "callback delivered");

        ShipmentRegistry.ShipmentStatus memory s = registry.getShipmentStatus(SHIPMENT);
        assertEq(s.shipmentId, SHIPMENT);
        assertEq(s.riskLevel, 2);
        assertEq(s.riskScore, 92);
        assertEq(s.temperatureC100, 920);
        assertEq(s.eventId, EVENT_1);
        assertEq(s.originTxHash, rec.txHash);
        assertTrue(s.interventionRequired);
        assertTrue(registry.isInterventionRequired(SHIPMENT));
        assertTrue(registry.processedEvents(EVENT_1));
        assertEq(registry.shipmentCount(), 1);
        assertEq(registry.authorizedReactiveContract(), address(reactive));
        assertEq(registry.callbackProxy(), address(proxy));
    }

    function test_registry_rejectsDirectCalls() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, address(proxy)));
        registry.updateShipmentStatus(address(reactive), SHIPMENT, EVENT_1, 2, 920, 92, 1, 0, 0);
    }

    function test_registry_rejectsUnauthorizedReactiveSender() public {
        // A different reactive contract driving the legitimate proxy must be refused.
        address impostor = makeAddr("impostorReactive");
        bytes memory payload = abi.encodeWithSignature(
            "updateShipmentStatus(address,bytes32,bytes32,uint8,int32,uint8,uint64,uint256,uint256)",
            address(0), SHIPMENT, EVENT_1, uint8(2), int32(920), uint8(92), uint64(1), uint256(0), uint256(0)
        );
        (bool ok, bytes memory ret) = proxy.deliver(address(registry), impostor, payload);
        assertFalse(ok);
        assertEq(
            ret,
            abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, impostor, address(reactive))
        );
        assertEq(registry.getShipmentStatus(SHIPMENT).shipmentId, bytes32(0));
    }

    function test_registry_ignoresDuplicateCallbacks() public {
        _react(_report(EVENT_1, ColdChainTypes.RiskLevel.CRITICAL, 920, 92));
        assertTrue(_deliverLast());
        assertTrue(_deliverLast()); // redelivery does not revert...
        assertEq(registry.getShipmentStatus(SHIPMENT).updateCount, 1); // ...and does not double-apply
        assertEq(registry.totalUpdates(), 1);
    }

    function test_registry_staleCallbackDoesNotOverwrite() public {
        IReactive.LogRecord memory older = _report(EVENT_1, ColdChainTypes.RiskLevel.WARNING, 780, 60);
        vm.warp(block.timestamp + 60);
        IReactive.LogRecord memory newer = _report(EVENT_2, ColdChainTypes.RiskLevel.CRITICAL, 920, 92);

        _react(newer);
        assertTrue(_deliverLast());
        _react(older); // arrives late
        assertTrue(_deliverLast());

        ShipmentRegistry.ShipmentStatus memory s = registry.getShipmentStatus(SHIPMENT);
        assertEq(s.eventId, EVENT_2);
        assertEq(s.riskLevel, 2);
        assertTrue(registry.processedEvents(EVENT_1), "late event still marked processed");
    }

    function test_registry_warningDoesNotRequireIntervention_thenAcknowledge() public {
        _react(_report(EVENT_1, ColdChainTypes.RiskLevel.WARNING, 760, 55));
        assertTrue(_deliverLast());
        assertFalse(registry.isInterventionRequired(SHIPMENT));

        vm.warp(block.timestamp + 30);
        _react(_report(EVENT_2, ColdChainTypes.RiskLevel.CRITICAL, 920, 92));
        assertTrue(_deliverLast());
        assertTrue(registry.isInterventionRequired(SHIPMENT));

        vm.prank(stranger);
        vm.expectRevert(ShipmentRegistry.NotOwner.selector);
        registry.acknowledgeIntervention(SHIPMENT);

        registry.acknowledgeIntervention(SHIPMENT);
        assertFalse(registry.isInterventionRequired(SHIPMENT));
        assertEq(registry.getShipmentStatus(SHIPMENT).riskLevel, 2, "risk data untouched");
    }

    function test_registry_payOnlyByProxy() public {
        vm.deal(address(registry), 1 ether);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, address(proxy)));
        registry.pay(0.1 ether);

        vm.prank(address(proxy));
        registry.pay(0.1 ether);
        assertEq(address(proxy).balance, 0.1 ether);
    }

    function test_coverDebtSettlesWithServiceProviders() public {
        vm.deal(address(registry), 1 ether);
        proxy.setDebt(address(registry), 0.05 ether);
        registry.coverDebt();
        assertEq(address(proxy).balance, 0.05 ether);

        vm.deal(address(reactive), 1 ether);
        sys.setDebt(address(reactive), 0.2 ether);
        uint256 before = SYSTEM_ADDR.balance;
        reactive.coverDebt();
        assertEq(SYSTEM_ADDR.balance - before, 0.2 ether);
    }

    function testFuzz_monitor_scoreBounds(uint8 score) public {
        vm.prank(reporter);
        if (score > 100) {
            vm.expectRevert(abi.encodeWithSelector(ShipmentMonitor.InvalidRiskScore.selector, score));
        }
        monitor.reportShipmentRisk(SHIPMENT, EVENT_1, ColdChainTypes.RiskLevel.WARNING, 790, score, ASSESSMENT_HASH);
    }
}
