// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test-only stand-in for USDG on Robinhood Chain Testnet and in tests. Worthless, 6 decimals like USDG.
/// Anyone can take 1,000 tUSDG per call from the faucet. Never deployed on mainnet.
contract TestUSDG is ERC20 {
    uint256 public constant FAUCET_AMOUNT = 1_000 * 1e6;

    constructor() ERC20("RETRA Test USDG", "tUSDG") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function faucet() external {
        _mint(msg.sender, FAUCET_AMOUNT);
    }
}
