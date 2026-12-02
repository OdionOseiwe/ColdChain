// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title Shared ColdChain AI types.
/// @notice Temperatures are expressed in centi-degrees Celsius (e.g. 9.2 °C == 920) so that
///         fractional readings survive the trip through integer-only EVM storage.
library ColdChainTypes {
    /// @dev Numeric values are part of the cross-chain wire format (they travel as an indexed
    ///      topic and inside the callback payload). Do not reorder.
    enum RiskLevel {
        NORMAL, // 0
        WARNING, // 1
        CRITICAL // 2
    }

    uint8 internal constant MAX_RISK_SCORE = 100;
}
