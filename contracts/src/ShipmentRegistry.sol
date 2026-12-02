// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";

/// @title ShipmentRegistry (destination chain: Unichain Sepolia)
/// @notice Stores the cross-chain risk status of cold-chain shipments. State is written only by
///         authenticated Reactive Network callbacks originating from `ColdChainReactive`.
/// @dev Authentication follows https://dev.reactive.network/callback-contracts:
///        - `onlyServiceProvider`: msg.sender must be the Reactive callback proxy on this chain;
///        - `onlyCallbackSender(reactive_)`: the first argument (injected by the network) must equal
///          the authorised reactive contract, fixed immutably at deployment.
///      Duplicates are ignored rather than reverted, because failed callbacks are still billed.
contract ShipmentRegistry is AbstractCallback {
    uint8 internal constant LEVEL_NORMAL = 0;
    uint8 internal constant LEVEL_CRITICAL = 2;

    struct ShipmentStatus {
        bytes32 shipmentId;
        uint8 riskLevel; // 0 NORMAL, 1 WARNING, 2 CRITICAL
        uint8 riskScore; // 0-100
        int32 temperatureC100; // temperature at alert time, centi-°C
        bytes32 eventId; // latest origin eventId applied
        uint64 originTimestamp; // origin block timestamp of the alert
        uint64 updatedAt; // destination block timestamp of this update
        bool interventionRequired; // sticky until acknowledged by the operator
        uint256 originTxHash; // Base Sepolia tx that emitted ShipmentRiskDetected
        uint256 originBlockNumber;
        uint32 updateCount;
    }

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
    event DuplicateCallbackIgnored(bytes32 indexed shipmentId, bytes32 indexed eventId);
    event StaleCallbackRecorded(bytes32 indexed shipmentId, bytes32 indexed eventId);
    event InterventionAcknowledged(bytes32 indexed shipmentId, address indexed operator);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error ZeroAddress();
    error UnknownShipment(bytes32 shipmentId);

    address public owner;

    mapping(bytes32 => ShipmentStatus) private _status;
    mapping(bytes32 => bool) public processedEvents;
    bytes32[] private _shipmentIds;
    uint256 public totalUpdates;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @param callbackProxy_  Reactive callback proxy on this chain
    ///                        (Unichain Sepolia: 0x775c9B990ADe401060B78D0e98684eEf8d2466C1).
    /// @param reactiveContract_ The ColdChainReactive contract on Reactive Network allowed to drive this.
    constructor(IPayable callbackProxy_, address reactiveContract_)
        payable
        AbstractCallback(callbackProxy_, reactiveContract_)
    {
        if (address(callbackProxy_) == address(0) || reactiveContract_ == address(0)) revert ZeroAddress();
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    /// @notice Reactive callback entry point.
    /// @param reactive_ Injected by Reactive Network: address of the requesting reactive contract.
    function updateShipmentStatus(
        address reactive_,
        bytes32 shipmentId,
        bytes32 eventId,
        uint8 riskLevel,
        int32 temperatureC100,
        uint8 riskScore,
        uint64 originTimestamp,
        uint256 originTxHash,
        uint256 originBlockNumber
    ) external onlyServiceProvider onlyCallbackSender(reactive_) {
        if (processedEvents[eventId]) {
            emit DuplicateCallbackIgnored(shipmentId, eventId);
            return;
        }
        processedEvents[eventId] = true;

        ShipmentStatus storage s = _status[shipmentId];
        if (s.shipmentId == bytes32(0)) {
            s.shipmentId = shipmentId;
            _shipmentIds.push(shipmentId);
        }

        // Cross-chain delivery is asynchronous; never let an older alert overwrite a newer one.
        if (s.updateCount > 0 && originTimestamp < s.originTimestamp) {
            emit StaleCallbackRecorded(shipmentId, eventId);
            return;
        }

        s.riskLevel = riskLevel;
        s.riskScore = riskScore;
        s.temperatureC100 = temperatureC100;
        s.eventId = eventId;
        s.originTimestamp = originTimestamp;
        s.updatedAt = uint64(block.timestamp);
        s.originTxHash = originTxHash;
        s.originBlockNumber = originBlockNumber;
        if (riskLevel >= LEVEL_CRITICAL) s.interventionRequired = true;
        unchecked {
            s.updateCount += 1;
            totalUpdates += 1;
        }

        emit ShipmentStatusUpdated(
            shipmentId,
            eventId,
            riskLevel,
            riskScore,
            temperatureC100,
            s.interventionRequired,
            originTxHash,
            s.updatedAt
        );
    }

    // ---------------------------------------------------------------- operator

    /// @notice Operator confirms that a human intervention has been handled. Does not change the
    ///         recorded risk data; only clears the sticky intervention flag.
    function acknowledgeIntervention(bytes32 shipmentId) external onlyOwner {
        ShipmentStatus storage s = _status[shipmentId];
        if (s.shipmentId == bytes32(0)) revert UnknownShipment(shipmentId);
        s.interventionRequired = false;
        emit InterventionAcknowledged(shipmentId, msg.sender);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    /// @notice Settles outstanding debt to the callback proxy from this contract's own balance.
    function coverDebt() external {
        _coverDebt();
    }

    // ---------------------------------------------------------------- views

    function getShipmentStatus(bytes32 shipmentId) external view returns (ShipmentStatus memory) {
        return _status[shipmentId];
    }

    function isInterventionRequired(bytes32 shipmentId) external view returns (bool) {
        return _status[shipmentId].interventionRequired;
    }

    function shipmentCount() external view returns (uint256) {
        return _shipmentIds.length;
    }

    function shipmentIdAt(uint256 index) external view returns (bytes32) {
        return _shipmentIds[index];
    }

    function authorizedReactiveContract() external view returns (address) {
        return _CALLBACK_SENDER;
    }

    function callbackProxy() external view returns (address) {
        return address(_SERVICE_PROVIDER);
    }
}
