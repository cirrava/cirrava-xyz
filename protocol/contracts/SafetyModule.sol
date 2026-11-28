// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title SafetyModule
/// @notice $CIRRAVA staking as a first-loss layer for the Earn vault.
///
/// Stakers deposit CIRRAVA and receive non-transferable shares (stkCIRRAVA). If the Earn vault takes a loss (bad debt
/// written off by a market), the owner can slash up to `maxSlashBps` of the staked CIRRAVA per call and send it to a
/// recovery address, to be used to make lenders whole. A slash lowers the value of every share pro rata.
///
/// Rewards are paid in CIRRAVA itself. The rewards distributor streams an amount over a period with
/// `notifyRewardAmount`; it vests linearly into the staked balance, so each share is worth more CIRRAVA over time
/// (no claiming) and vested rewards are part of the first-loss layer like the rest of the stake. Rewards that have
/// not vested yet are not counted as stake: they can't be withdrawn or slashed until they vest.
///
/// Leaving takes a cooldown: call `startCooldown()`, wait `cooldownPeriod`, then withdraw within `unstakeWindow`.
/// Staked tokens stay slashable during the cooldown, so stakers cannot run ahead of a known loss.
///
/// Intended setup: owner = the Cirrava timelock (so every slash and parameter change is public for 48 hours before it
/// runs), rewards distributor = the Cirrava Safe (it only adds tokens).
contract SafetyModule is ERC4626, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_SLASH_LIMIT_BPS = 5_000; // never more than 50% per slash
    uint256 public constant MAX_COOLDOWN = 30 days;
    uint256 public constant MIN_WINDOW = 1 days;
    uint256 public constant MAX_WINDOW = 30 days;
    uint256 public constant MIN_REWARD_DURATION = 1 days;
    uint256 public constant MAX_REWARD_DURATION = 365 days;
    uint256 private constant RATE_SCALE = 1e18; // rewardRate is stored scaled, so a stream leaves no rounding dust

    uint256 public cooldownPeriod;
    uint256 public unstakeWindow;
    uint256 public maxSlashBps;
    mapping(address => uint256) public cooldownStart;

    address public rewardsDistributor;
    uint256 public rewardRate; // CIRRAVA per second vesting into the stake, scaled by 1e18
    uint256 public periodFinish;

    event CooldownStarted(address indexed user, uint256 at);
    event Slashed(uint256 assets, address indexed recipient, string reason);
    event ParamsSet(uint256 cooldownPeriod, uint256 unstakeWindow, uint256 maxSlashBps);
    event RewardsDistributorSet(address indexed distributor);
    event RewardAdded(uint256 reward, uint256 duration, uint256 rate, uint256 periodFinish);

    constructor(
        IERC20 stakeToken,
        address owner_,
        address distributor_,
        uint256 cooldown_,
        uint256 window_,
        uint256 maxSlashBps_
    ) ERC20("Staked CIRRAVA", "stkCIRRAVA") ERC4626(stakeToken) Ownable(owner_) {
        _setDistributor(distributor_);
        _setParams(cooldown_, window_, maxSlashBps_);
    }

    // ---------------------------------------------------------------- accounting

    /// @notice Rewards notified but not vested yet. They are held by the contract but are not stake.
    function unvestedRewards() public view returns (uint256) {
        if (block.timestamp >= periodFinish) return 0;
        return (periodFinish - block.timestamp) * rewardRate / RATE_SCALE;
    }

    /// @notice Staked CIRRAVA backing the shares: everything held minus rewards that have not vested.
    function totalAssets() public view override returns (uint256) {
        uint256 bal = IERC20(asset()).balanceOf(address(this));
        uint256 unvested = unvestedRewards();
        return bal > unvested ? bal - unvested : 0;
    }

    // ---------------------------------------------------------------- staking

    /// @dev Only for yourself: a deposit resets the receiver's cooldown, so depositing for someone else could grief them.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override nonReentrant {
        require(receiver == caller, "self only");
        if (cooldownStart[receiver] != 0) cooldownStart[receiver] = 0;
        super._deposit(caller, receiver, assets, shares);
    }

    function startCooldown() external {
        require(balanceOf(msg.sender) > 0, "nothing staked");
        cooldownStart[msg.sender] = block.timestamp;
        emit CooldownStarted(msg.sender, block.timestamp);
    }

    function canUnstake(address user) public view returns (bool) {
        uint256 s = cooldownStart[user];
        if (s == 0) return false;
        uint256 open = s + cooldownPeriod;
        return block.timestamp >= open && block.timestamp <= open + unstakeWindow;
    }

    function maxWithdraw(address owner_) public view override returns (uint256) {
        return canUnstake(owner_) ? super.maxWithdraw(owner_) : 0;
    }

    function maxRedeem(address owner_) public view override returns (uint256) {
        return canUnstake(owner_) ? super.maxRedeem(owner_) : 0;
    }

    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        require(canUnstake(owner_), "cooldown");
        super._withdraw(caller, receiver, owner_, assets, shares);
        if (balanceOf(owner_) == 0) cooldownStart[owner_] = 0;
    }

    /// @dev Shares only mint and burn: a transfer would let a stake skip its cooldown.
    function _update(address from, address to, uint256 value) internal override {
        require(from == address(0) || to == address(0), "non-transferable");
        super._update(from, to, value);
    }

    /// @dev Virtual shares against first-depositor inflation (CIRRAVA has 18 decimals).
    function _decimalsOffset() internal pure override returns (uint8) {
        return 3;
    }

    // ---------------------------------------------------------------- slashing

    /// @notice Send up to `maxSlashBps` of the staked CIRRAVA to `recipient` to cover a vault loss.
    function slash(uint256 assets, address recipient, string calldata reason) external onlyOwner nonReentrant {
        require(recipient != address(0), "zero recipient");
        uint256 cap = Math.mulDiv(totalAssets(), maxSlashBps, 10_000);
        require(assets > 0 && assets <= cap, "exceeds slash cap");
        IERC20(asset()).safeTransfer(recipient, assets);
        emit Slashed(assets, recipient, reason);
    }

    function setParams(uint256 cooldown_, uint256 window_, uint256 maxSlashBps_) external onlyOwner {
        _setParams(cooldown_, window_, maxSlashBps_);
    }

    function _setParams(uint256 cooldown_, uint256 window_, uint256 maxSlashBps_) internal {
        require(cooldown_ <= MAX_COOLDOWN, "cooldown");
        require(window_ >= MIN_WINDOW && window_ <= MAX_WINDOW, "window");
        require(maxSlashBps_ <= MAX_SLASH_LIMIT_BPS, "slash cap");
        cooldownPeriod = cooldown_;
        unstakeWindow = window_;
        maxSlashBps = maxSlashBps_;
        emit ParamsSet(cooldown_, window_, maxSlashBps_);
    }

    // ---------------------------------------------------------------- rewards

    function setRewardsDistributor(address distributor_) external onlyOwner {
        _setDistributor(distributor_);
    }

    function _setDistributor(address distributor_) internal {
        require(distributor_ != address(0), "zero distributor");
        rewardsDistributor = distributor_;
        emit RewardsDistributorSet(distributor_);
    }

    /// @notice Pull `reward` CIRRAVA from the caller and vest it into the stake over `duration` seconds.
    ///         Any part of an earlier stream that has not vested is carried into the new one.
    function notifyRewardAmount(uint256 reward, uint256 duration) external nonReentrant {
        require(msg.sender == rewardsDistributor, "not distributor");
        require(duration >= MIN_REWARD_DURATION && duration <= MAX_REWARD_DURATION, "duration");
        require(reward > 0, "zero reward");
        require(totalSupply() > 0, "no stakers");
        uint256 carried = unvestedRewards();
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), reward);
        rewardRate = (reward + carried) * RATE_SCALE / duration;
        require(rewardRate > 0, "rate 0");
        periodFinish = block.timestamp + duration;
        emit RewardAdded(reward, duration, rewardRate, periodFinish);
    }
}
