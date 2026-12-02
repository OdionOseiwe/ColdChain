// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice TEST-ONLY stand-in for the Reactive system contract at 0x8888...8888.
/// @dev Mirrors the documented reactive-lib-omni `ISystemContract` surface so unit tests can
///      exercise subscriptions and callback requests. It is never deployed to a network.
contract MockSystemContract {
    struct Subscription {
        address subscriber;
        uint256 chainId;
        address contractAddr;
        uint256 topic0;
        uint256 topic1;
        uint256 topic2;
        uint256 topic3;
    }

    struct CallbackRequest {
        address sender;
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    Subscription[] public subscriptions;
    CallbackRequest[] internal _callbacks;
    mapping(address => uint256) public debt;

    receive() external payable { }

    function subscribe(uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        subscriptions.push(Subscription(msg.sender, c, a, t0, t1, t2, t3));
    }

    function unsubscribe(uint256, address, uint256, uint256, uint256, uint256) external { }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config_) external {
        _callbacks.push(
            CallbackRequest(msg.sender, config_.chainId, config_.recipient, config_.gasLimit, config_.payload)
        );
    }

    function subscriptionCount() external view returns (uint256) {
        return subscriptions.length;
    }

    function callbackCount() external view returns (uint256) {
        return _callbacks.length;
    }

    function callbackAt(uint256 i) external view returns (CallbackRequest memory) {
        return _callbacks[i];
    }

    function setDebt(address who, uint256 amount) external {
        debt[who] = amount;
    }
}

/// @notice TEST-ONLY stand-in for a destination-chain callback proxy.
/// @dev Reproduces the documented behaviour: overwrite the payload's first argument (the first 160
///      bits after the selector, right-aligned in the first ABI word) with the address of the reactive
///      contract that requested the callback, then call the recipient.
contract MockCallbackProxy {
    mapping(address => uint256) public debt;

    receive() external payable { }

    function deliver(address recipient, address reactiveSender, bytes memory payload)
        external
        returns (bool ok, bytes memory ret)
    {
        require(payload.length >= 36, "payload too short");
        // word starting at byte 4 holds the first argument
        assembly {
            mstore(add(add(payload, 0x20), 4), reactiveSender)
        }
        (ok, ret) = recipient.call(payload);
    }

    function setDebt(address who, uint256 amount) external {
        debt[who] = amount;
    }
}
