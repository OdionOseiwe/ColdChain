// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";

/// @title ColdChainReactive (Reactive Network, Lasna testnet)
/// @notice Subscribes to `ShipmentRiskDetected` on the origin chain (Base Sepolia), validates each log
///         and requests a callback to `ShipmentRegistry` on the destination chain (Unichain Sepolia).
/// @dev Built on reactive-lib-omni, following https://dev.reactive.network/reactive-contracts:
///        - subscription via `SYSTEM.subscribe(...)` in the constructor;
///        - `react()` guarded by `onlySystem`;
///        - callback via `SYSTEM.requestCallbackV_1_0(...)` with an `address(0)` first-argument
///          placeholder that the network overwrites with this contract's address.
///      Non-matching logs fall through without reverting, because a reverting `react()` is still billed.
///      Deployment order (per docs): deploy this -> deploy ShipmentRegistry(proxy, address(this))
///      -> `setRecipient(registry)` -> fund both.
contract ColdChainReactive is AbstractReactive {
    /// @dev keccak256("ShipmentRiskDetected(bytes32,bytes32,uint8,int32,uint8,uint64,bytes32)")
    uint256 public constant SHIPMENT_RISK_DETECTED_TOPIC0 =
        uint256(keccak256("ShipmentRiskDetected(bytes32,bytes32,uint8,int32,uint8,uint64,bytes32)"));

    /// @dev Minimum callback gas is 100,000 per the Reactive economy docs; the proxy also withholds
    ///      its own overhead, so leave generous headroom for the registry's storage writes.
    uint64 public constant CALLBACK_GAS_LIMIT = 600_000;

    uint8 internal constant LEVEL_WARNING = 1;
    uint8 internal constant LEVEL_CRITICAL = 2;
    uint256 internal constant LOG4 = 4;

    uint256 public immutable originChainId;
    address public immutable originContract;
    uint256 public immutable destinationChainId;

    address public owner;
    /// @notice ShipmentRegistry on the destination chain. Settable by the owner (deployment order).
    address public recipient;
    /// @notice Lowest risk level forwarded cross-chain (1 = WARNING, 2 = CRITICAL).
    uint8 public minForwardLevel;

    /// @notice Origin eventIds already forwarded. Prevents duplicate callbacks if the same log is
    ///         delivered more than once.
    mapping(bytes32 => bool) public forwarded;
    uint256 public forwardedCount;

    /// @notice Emitted when an origin alert is forwarded. Lets off-chain services find the Reactive
    ///         transaction hash for a given `eventId` with a plain `eth_getLogs` on Lasna.
    event AlertForwarded(
        bytes32 indexed shipmentId,
        bytes32 indexed eventId,
        uint8 indexed riskLevel,
        int32 temperatureC100,
        uint8 riskScore,
        uint256 originTxHash,
        uint256 originBlockNumber
    );

    /// @notice Emitted when a matching log is intentionally not forwarded.
    event AlertSkipped(bytes32 indexed eventId, uint8 reason);

    event RecipientUpdated(address indexed recipient);
    event MinForwardLevelUpdated(uint8 level);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    uint8 public constant SKIP_DUPLICATE = 1;
    uint8 public constant SKIP_BELOW_THRESHOLD = 2;
    uint8 public constant SKIP_NO_RECIPIENT = 3;
    uint8 public constant SKIP_MALFORMED = 4;

    error NotOwner();
    error ZeroAddress();
    error InvalidLevel(uint8 level);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @param originChainId_      EIP-155 chain id of the origin (84532 for Base Sepolia).
    /// @param originContract_     ShipmentMonitor address on the origin chain.
    /// @param destinationChainId_ EIP-155 chain id of the destination (1301 for Unichain Sepolia).
    constructor(uint256 originChainId_, address originContract_, uint256 destinationChainId_) payable {
        if (originContract_ == address(0)) revert ZeroAddress();
        originChainId = originChainId_;
        originContract = originContract_;
        destinationChainId = destinationChainId_;
        owner = msg.sender;
        minForwardLevel = LEVEL_WARNING;
        emit OwnershipTransferred(address(0), msg.sender);

        SYSTEM.subscribe(
            originChainId_,
            originContract_,
            SHIPMENT_RISK_DETECTED_TOPIC0,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
    }

    /// @inheritdoc IReactive
    function react(LogRecord calldata log_) external onlySystem {
        // Route/validate: only our subscription, from our origin, with the exact event shape.
        if (
            log_.chainId != originChainId || log_.contractAddress != originContract
                || log_.topic0 != SHIPMENT_RISK_DETECTED_TOPIC0 || log_.opCode != LOG4
                || log_.data.length != 128
        ) {
            emit AlertSkipped(bytes32(log_.topic2), SKIP_MALFORMED);
            return;
        }

        bytes32 shipmentId = bytes32(log_.topic1);
        bytes32 eventId = bytes32(log_.topic2);
        uint256 rawLevel = log_.topic3;

        if (rawLevel != LEVEL_WARNING && rawLevel != LEVEL_CRITICAL) {
            emit AlertSkipped(eventId, SKIP_MALFORMED);
            return;
        }
        // forge-lint: disable-next-line(unsafe-typecast) -- rawLevel is 1 or 2, checked above
        uint8 riskLevel = uint8(rawLevel);

        if (forwarded[eventId]) {
            emit AlertSkipped(eventId, SKIP_DUPLICATE);
            return;
        }
        if (riskLevel < minForwardLevel) {
            emit AlertSkipped(eventId, SKIP_BELOW_THRESHOLD);
            return;
        }
        if (recipient == address(0)) {
            emit AlertSkipped(eventId, SKIP_NO_RECIPIENT);
            return;
        }

        (int32 temperatureC100, uint8 riskScore, uint64 timestamp,) =
            abi.decode(log_.data, (int32, uint8, uint64, bytes32));

        forwarded[eventId] = true;
        unchecked {
            forwardedCount += 1;
        }

        bytes memory payload = abi.encodeWithSignature(
            "updateShipmentStatus(address,bytes32,bytes32,uint8,int32,uint8,uint64,uint256,uint256)",
            address(0), // overwritten by Reactive Network with address(this)
            shipmentId,
            eventId,
            riskLevel,
            temperatureC100,
            riskScore,
            timestamp,
            log_.txHash,
            log_.blockNumber
        );

        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: destinationChainId,
                recipient: recipient,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: payload
            })
        );

        emit AlertForwarded(
            shipmentId, eventId, riskLevel, temperatureC100, riskScore, log_.txHash, log_.blockNumber
        );
    }

    // ---------------------------------------------------------------- admin

    function setRecipient(address recipient_) external onlyOwner {
        if (recipient_ == address(0)) revert ZeroAddress();
        recipient = recipient_;
        emit RecipientUpdated(recipient_);
    }

    function setMinForwardLevel(uint8 level_) external onlyOwner {
        if (level_ != LEVEL_WARNING && level_ != LEVEL_CRITICAL) revert InvalidLevel(level_);
        minForwardLevel = level_;
        emit MinForwardLevelUpdated(level_);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    /// @notice Settles outstanding debt to the system contract from this contract's own balance.
    function coverDebt() external {
        _coverDebt();
    }
}
