// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ColdChainTypes } from "./ColdChainTypes.sol";

/// @title ShipmentMonitor (origin chain: Base Sepolia)
/// @notice Registers cold-chain shipments and records concise, validated risk alerts submitted by
///         the ColdChain AI backend. Each alert emits `ShipmentRiskDetected`, which the Reactive
///         Network contract `ColdChainReactive` subscribes to.
/// @dev Only short, fixed-size risk data lives on-chain. The full AI explanation stays off-chain and
///      is linked by `eventId` and committed to by `assessmentHash` (keccak256 of the off-chain JSON).
///      This contract is a demonstration record, NOT a certified medical or regulatory safety system.
contract ShipmentMonitor {
    struct Shipment {
        bool registered;
        bool active;
        int32 minTempC100; // inclusive lower bound, centi-°C
        int32 maxTempC100; // inclusive upper bound, centi-°C
        uint64 registeredAt;
        uint32 alertCount;
        bytes32 lastEventId;
    }

    struct RiskAlert {
        bytes32 shipmentId;
        ColdChainTypes.RiskLevel riskLevel;
        int32 temperatureC100;
        uint8 riskScore;
        uint64 timestamp;
        bytes32 assessmentHash;
    }

    /// @notice Emitted for every accepted risk alert. Three indexed fields => LOG4 on the wire.
    /// @param shipmentId     Off-chain shipment identifier (bytes32).
    /// @param eventId        Unique alert identifier; links on-chain record to the off-chain assessment.
    /// @param riskLevel      ColdChainTypes.RiskLevel as uint8 (1 = WARNING, 2 = CRITICAL).
    /// @param temperatureC100 Temperature at alert time in centi-°C.
    /// @param riskScore      0-100 risk score.
    /// @param timestamp      Block timestamp at which the alert was recorded.
    /// @param assessmentHash keccak256 of the off-chain assessment document.
    event ShipmentRiskDetected(
        bytes32 indexed shipmentId,
        bytes32 indexed eventId,
        uint8 indexed riskLevel,
        int32 temperatureC100,
        uint8 riskScore,
        uint64 timestamp,
        bytes32 assessmentHash
    );

    event ShipmentRegistered(bytes32 indexed shipmentId, int32 minTempC100, int32 maxTempC100);
    event ShipmentActiveChanged(bytes32 indexed shipmentId, bool active);
    event ReporterUpdated(address indexed reporter, bool allowed);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotReporter();
    error ZeroAddress();
    error ShipmentAlreadyRegistered(bytes32 shipmentId);
    error ShipmentNotRegistered(bytes32 shipmentId);
    error ShipmentInactive(bytes32 shipmentId);
    error InvalidTemperatureRange(int32 minTempC100, int32 maxTempC100);
    error InvalidTemperature(int32 temperatureC100);
    error InvalidShipmentId();
    error InvalidEventId();
    error EventAlreadyProcessed(bytes32 eventId);
    error InvalidRiskLevel();
    error InvalidRiskScore(uint8 riskScore);

    /// @dev Physically plausible bounds for a cold-chain sensor (-100 °C .. +100 °C). Rejects
    ///      obviously corrupted inputs; it is not a product-safety limit.
    int32 public constant MIN_PLAUSIBLE_TEMP_C100 = -10_000;
    int32 public constant MAX_PLAUSIBLE_TEMP_C100 = 10_000;

    address public owner;
    mapping(address => bool) public reporters;

    mapping(bytes32 => Shipment) private _shipments;
    bytes32[] private _shipmentIds;

    mapping(bytes32 => bool) public processedEvents;
    mapping(bytes32 => RiskAlert) private _alerts;
    uint256 public totalAlerts;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyReporter() {
        if (!reporters[msg.sender]) revert NotReporter();
        _;
    }

    constructor(address initialReporter) {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
        reporters[msg.sender] = true;
        emit ReporterUpdated(msg.sender, true);
        if (initialReporter != address(0) && initialReporter != msg.sender) {
            reporters[initialReporter] = true;
            emit ReporterUpdated(initialReporter, true);
        }
    }

    // ---------------------------------------------------------------- admin

    function setReporter(address reporter, bool allowed) external onlyOwner {
        if (reporter == address(0)) revert ZeroAddress();
        reporters[reporter] = allowed;
        emit ReporterUpdated(reporter, allowed);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    // ---------------------------------------------------------------- shipments

    function registerShipment(bytes32 shipmentId, int32 minTempC100, int32 maxTempC100) external onlyReporter {
        if (shipmentId == bytes32(0)) revert InvalidShipmentId();
        if (_shipments[shipmentId].registered) revert ShipmentAlreadyRegistered(shipmentId);
        _validateRange(minTempC100, maxTempC100);

        _shipments[shipmentId] = Shipment({
            registered: true,
            active: true,
            minTempC100: minTempC100,
            maxTempC100: maxTempC100,
            registeredAt: uint64(block.timestamp),
            alertCount: 0,
            lastEventId: bytes32(0)
        });
        _shipmentIds.push(shipmentId);
        emit ShipmentRegistered(shipmentId, minTempC100, maxTempC100);
    }

    function setShipmentActive(bytes32 shipmentId, bool active) external onlyReporter {
        Shipment storage s = _requireRegistered(shipmentId);
        s.active = active;
        emit ShipmentActiveChanged(shipmentId, active);
    }

    // ---------------------------------------------------------------- alerts

    /// @notice Records a validated risk alert and emits `ShipmentRiskDetected`.
    /// @dev NORMAL assessments are never reported on-chain. `eventId` must be globally unique;
    ///      re-submitting the same id reverts, which gives idempotent retries for the backend.
    function reportShipmentRisk(
        bytes32 shipmentId,
        bytes32 eventId,
        ColdChainTypes.RiskLevel riskLevel,
        int32 temperatureC100,
        uint8 riskScore,
        bytes32 assessmentHash
    ) external onlyReporter {
        Shipment storage s = _requireRegistered(shipmentId);
        if (!s.active) revert ShipmentInactive(shipmentId);
        if (eventId == bytes32(0)) revert InvalidEventId();
        if (processedEvents[eventId]) revert EventAlreadyProcessed(eventId);
        if (riskLevel == ColdChainTypes.RiskLevel.NORMAL) revert InvalidRiskLevel();
        if (riskScore > ColdChainTypes.MAX_RISK_SCORE) revert InvalidRiskScore(riskScore);
        if (temperatureC100 < MIN_PLAUSIBLE_TEMP_C100 || temperatureC100 > MAX_PLAUSIBLE_TEMP_C100) {
            revert InvalidTemperature(temperatureC100);
        }

        processedEvents[eventId] = true;
        uint64 ts = uint64(block.timestamp);
        _alerts[eventId] = RiskAlert({
            shipmentId: shipmentId,
            riskLevel: riskLevel,
            temperatureC100: temperatureC100,
            riskScore: riskScore,
            timestamp: ts,
            assessmentHash: assessmentHash
        });
        unchecked {
            s.alertCount += 1;
            totalAlerts += 1;
        }
        s.lastEventId = eventId;

        emit ShipmentRiskDetected(
            shipmentId, eventId, uint8(riskLevel), temperatureC100, riskScore, ts, assessmentHash
        );
    }

    // ---------------------------------------------------------------- views

    function getShipment(bytes32 shipmentId) external view returns (Shipment memory) {
        return _shipments[shipmentId];
    }

    function getAlert(bytes32 eventId) external view returns (RiskAlert memory) {
        return _alerts[eventId];
    }

    function shipmentCount() external view returns (uint256) {
        return _shipmentIds.length;
    }

    function shipmentIdAt(uint256 index) external view returns (bytes32) {
        return _shipmentIds[index];
    }

    // ---------------------------------------------------------------- internal

    function _requireRegistered(bytes32 shipmentId) internal view returns (Shipment storage s) {
        s = _shipments[shipmentId];
        if (!s.registered) revert ShipmentNotRegistered(shipmentId);
    }

    function _validateRange(int32 minTempC100, int32 maxTempC100) internal pure {
        if (
            minTempC100 >= maxTempC100 || minTempC100 < MIN_PLAUSIBLE_TEMP_C100
                || maxTempC100 > MAX_PLAUSIBLE_TEMP_C100
        ) revert InvalidTemperatureRange(minTempC100, maxTempC100);
    }
}
